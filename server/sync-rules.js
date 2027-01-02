/**
 * Server-to-server sync: what is in scope, and what a sync would change.
 *
 * PURE (no IO). Both ends of a sync run this module: the source uses classify()
 * to decide what it will serve, the destination uses it again on what it was
 * told and on its own files, and buildPlan() turns the two listings into the
 * list of adds, changes and deletions the operator is shown.
 *
 * Two roots are synced, each relative to a profile's server directory:
 *   mission   -> mpmissions/<missionName>
 *   profiles  -> profiles
 *
 * Every file under them lands in exactly one bucket:
 *   mission      mission files (CE xml, db/, init.c, expansion/, env/ ...)
 *   settings     mod configuration under profiles/
 *   persistence  world and player state (storage_*, bank balances, groups,
 *                quest progress ...). Only synced when asked for.
 *   (skipped)    never synced: logs, archives, editor and VCS folders, and
 *                anything that carries a server's identity. See SKIP_REASONS.
 *
 * A mirror deletes what the source does not have, so the two ends MUST agree on
 * these rules: a file one side skips and the other does not would be deleted.
 * RULES_VERSION is sent with every manifest and the destination refuses a
 * source whose version differs. Bump it with ANY change to classify().
 */

export const RULES_VERSION = 1;

export const ROOTS = ['mission', 'profiles'];

export const CATEGORIES = ['mission', 'settings', 'persistence'];

/** Why a file is never synced. Shown in the UI next to the counts. */
export const SKIP_REASONS = {
    tooling: 'Editor, version-control and Lootmaster working folders',
    archive: 'Archives',
    backup: 'Backup and temporary files',
    log: 'Logs and crash dumps',
    identity: 'Server identity and credentials (GameLabs, BattlEye)',
    admin: 'Admin permissions (Community Online Tools, Permissions Framework)',
    'server-state': 'Files the game server keeps for itself',
    other: 'Not a configuration file',
};

// Directory names that are skipped wherever they appear.
const TOOLING_DIRS = new Set(['.git', '.idea', '.vscode', '.svn', '.lootmaster', '.lootmaster-backups', '.lootmaster-sync']);
const TOOLING_FILES = new Set(['.gitignore', '.gitattributes', '.gitkeep', 'desktop.ini', 'thumbs.db', '.ds_store']);

const ARCHIVE_EXT = new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz']);
const BACKUP_EXT = new Set(['.bak', '.tmp', '.old', '.orig', '.swp']);
const LOG_EXT = new Set(['.log', '.rpt', '.adm', '.mdmp', '.bidmp', '.dmp']);

// File types a loose file directly under profiles/ has to be to count as
// configuration. Mods keep their settings in folders; what sits at the top level
// is mostly the game's own logs and the odd marker file.
const PROFILE_TOP_LEVEL_EXT = new Set(['.json', '.xml', '.cfg', '.txt', '.csv', '.map', '.c']);

// profiles/<first segment>: folders that are never synced, and why.
const PROFILE_DIR_SKIPS = new Map([
    ['battleye', 'identity'],          // BEServer_x64.cfg holds the RCon password and port
    ['@gamelabsstorage', 'identity'],  // GameLabs / CF Cloud binding
    ['communityonlinetools', 'admin'],
    ['permissionsframework', 'admin'],
    ['users', 'server-state'],         // the game's own per-user profile (Users/Server ...)
    ['datacache', 'server-state'],
]);

// profiles/<file>: loose files that carry a server's identity.
const PROFILE_FILE_SKIPS = new Map([
    ['gamelabs.cfg', 'identity'],           // CF Cloud server id + API key
    ['gamelabs_metrics.json', 'identity'],
]);

// World and player state kept under profiles/. Lower-case, '/'-separated; an
// entry ending in '/' is a folder, anything else is one file.
//
// Unknown mods default to "settings": treating a mod's data file as a setting
// only means staging receives it, while treating a setting as data would leave
// it silently out of every ordinary sync.
const PROFILE_PERSISTENCE = [
    'expansionmod/atm/',
    'expansionmod/groups/',
    'expansionmod/hardline/',
    'expansionmod/garage/',
    'expansionmod/p2pmarket/',
    'expansionmod/personalstorage/',
    'expansionmod/quests/playerdata/',
    'expansionmod/quests/groupdata/',
    'expansionmod/quests/persistentserverdata.json',
    'deerisle/halloffame.json',
    'deerisle/kmucfloodstate.json',
    'spacecat/guid_ledger.json',
    'spacecat/altguard/ledger.json',
    'spacecat/altguard/detections.json',
    'spacecat/phoenix/scans/',
    'spacecat/phoenix/regen/',
    'zenarchist/servergui/zenpollrecordsdb.json',
];

function extOf(name) {
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i).toLowerCase() : '';
}

// "Logs", "@Logging", "EventManagerLog", "WebApiLog" - but not "Catalog" or
// "Dialog": a trailing "Log" only counts at a word boundary.
function isLogDir(segment) {
    if (/^@?logging$/i.test(segment) || /^logs?$/i.test(segment)) return true;
    return /[a-z0-9_@-]Logs?$/.test(segment);
}

/**
 * A manifest path is only ever '/'-separated segments with no traversal. The
 * destination joins these onto real directories, so a source is not trusted to
 * have produced them honestly.
 */
export function isSafeRelPath(rel) {
    if (typeof rel !== 'string' || !rel || rel.length > 1024) return false;
    if (rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) return false;
    for (const seg of rel.split('/')) {
        if (!seg || seg === '.' || seg === '..') return false;
        if (/[:*?"<>|]/.test(seg)) return false;   // drive letters, streams, wildcards
        if (/[. ]$/.test(seg)) return false;       // Windows silently strips these
    }
    return true;
}

/**
 * Which bucket a file belongs to.
 *
 * @param {'mission'|'profiles'} root
 * @param {string} rel  path under the root, '/'-separated
 * @returns {{category: string} | {skip: string}}
 */
export function classify(root, rel) {
    const segs = rel.split('/');
    const name = segs[segs.length - 1];
    const lowerName = name.toLowerCase();
    const dirs = segs.slice(0, -1);
    const ext = extOf(name);

    // --- never synced, whichever root ---
    for (const d of dirs) {
        if (TOOLING_DIRS.has(d.toLowerCase())) return { skip: 'tooling' };
    }
    if (TOOLING_FILES.has(lowerName)) return { skip: 'tooling' };
    if (ARCHIVE_EXT.has(ext)) return { skip: 'archive' };
    // ".tmp-<pid>-<uuid>" is what this server's own atomic writes leave mid-flight.
    if (BACKUP_EXT.has(ext) || lowerName.includes('.tmp-')) return { skip: 'backup' };
    if (LOG_EXT.has(ext) || /\.log\.\d+$/i.test(name)) return { skip: 'log' };

    if (root === 'mission') {
        // storage_1, storage_0 ... - the world. Only the folder: storage_1.zip is an
        // archive and was skipped above.
        if (dirs.length && /^storage_[^/]*$/i.test(dirs[0])) return { category: 'persistence' };
        return { category: 'mission' };
    }

    if (root === 'profiles') {
        if (!dirs.length) {
            const why = PROFILE_FILE_SKIPS.get(lowerName);
            if (why) return { skip: why };
            if (!PROFILE_TOP_LEVEL_EXT.has(ext)) return { skip: 'other' };
            return { category: 'settings' };
        }
        const why = PROFILE_DIR_SKIPS.get(dirs[0].toLowerCase());
        if (why) return { skip: why };
        for (const d of dirs) {
            if (isLogDir(d)) return { skip: 'log' };
        }
        const lowerRel = rel.toLowerCase();
        for (const p of PROFILE_PERSISTENCE) {
            if (p.endsWith('/') ? lowerRel.startsWith(p) : lowerRel === p) return { category: 'persistence' };
        }
        return { category: 'settings' };
    }

    return { skip: 'other' };
}

/**
 * Whether a whole folder can be skipped without looking inside it.
 *
 * True when a plain config file placed in the folder would not be synced, which
 * is only the case when a FOLDER rule is responsible. Saves walking .git, the
 * 2000-file bank folder and the world storage when they are not wanted.
 */
export function canPruneDir(root, relDir, { includePersistence = false } = {}) {
    const verdict = classify(root, `${relDir}/probe.json`);
    if (verdict.skip) return true;
    return verdict.category === 'persistence' && !includePersistence;
}

// ---- operator-supplied exclusions ----

/**
 * Compile the destination's "leave these alone" list.
 *
 * Patterns are matched, case-insensitively, against `<root>/<path>`:
 *   mission/init.c                 one file
 *   profiles/Zenarchist/           a folder and everything under it
 *   mission/custom_spawns/**       the same, spelled as a glob
 *   *.py                           no '/': a file name, wherever it is
 *   profiles/Zenarchist/Zen?aid*   '*' and '?' stay inside one name; a double star crosses folders
 *
 * Blank lines and lines starting with '#' are ignored. An excluded file is
 * neither written nor deleted - it is invisible to the sync.
 */
export function compileExcludes(patterns) {
    const regexes = [];
    for (const raw of patterns || []) {
        let p = String(raw || '').trim().replace(/\\/g, '/');
        if (!p || p.startsWith('#')) continue;
        p = p.replace(/^\/+/, '');
        const anywhere = !p.includes('/');
        if (p.endsWith('/')) p += '**';
        let re = '';
        for (let i = 0; i < p.length; i++) {
            const c = p[i];
            if (c === '*') {
                if (p[i + 1] === '*') {
                    i++;
                    // "**/" also matches no folder at all: a/**/b matches a/b.
                    if (p[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
                } else re += '[^/]*';
            } else if (c === '?') re += '[^/]';
            else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
        regexes.push(new RegExp(anywhere ? `^(?:.*/)?${re}$` : `^${re}$`, 'i'));
    }
    return (root, rel) => {
        const full = `${root}/${rel}`;
        return regexes.some((r) => r.test(full));
    };
}

/** Clean an operator's pattern list for storage: trimmed, de-duplicated, bounded. */
export function normalizeExcludes(patterns) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(patterns) ? patterns : []) {
        const p = String(raw || '').trim();
        if (!p || p.length > 300 || seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        out.push(p);
        if (out.length >= 200) break;
    }
    return out;
}

// ---- the plan ----

/** Identity of a file across the two servers. Windows paths are case-insensitive. */
export const entryKey = (root, rel) => `${root}/${rel}`.toLowerCase();

/**
 * Turn the source's listing and the destination's into what a mirror would do.
 *
 * Both listings are arrays of `{root, path, size, sha256, mtimeMs, category}`.
 * `isHeld(root, path)` says a file must not be touched because one side could
 * not read it: an unreadable file is "unknown", and the one thing a mirror must
 * never do with an unknown is delete the other side's copy.
 *
 * @returns {{entries: object[], summary: object}}
 */
export function buildPlan({ remote, local, includePersistence = false, isExcluded = () => false, isHeld = () => false }) {
    const inScope = (f) => {
        if (!f || !ROOTS.includes(f.root) || !isSafeRelPath(f.path)) return false;
        // Re-derive the bucket here rather than trusting the listing's own label.
        const verdict = classify(f.root, f.path);
        if (verdict.skip) return false;
        if (verdict.category === 'persistence' && !includePersistence) return false;
        return true;
    };

    let excluded = 0;
    let held = 0;
    const index = (list) => {
        const map = new Map();
        for (const f of list || []) {
            if (!inScope(f)) continue;
            if (isExcluded(f.root, f.path)) { excluded++; continue; }
            if (isHeld(f.root, f.path)) { held++; continue; }
            map.set(entryKey(f.root, f.path), f);
        }
        return map;
    };
    const remoteMap = index(remote);
    const localMap = index(local);

    const entries = [];
    const summary = {
        add: 0, change: 0, delete: 0, unchanged: 0,
        downloadBytes: 0, deleteBytes: 0,
        excluded, held,
        byCategory: {},
    };
    const tally = (category, action) => {
        const c = summary.byCategory[category] || (summary.byCategory[category] = { add: 0, change: 0, delete: 0, unchanged: 0 });
        c[action]++;
        summary[action]++;
    };

    for (const [key, r] of remoteMap) {
        const category = classify(r.root, r.path).category;
        const l = localMap.get(key);
        if (!l) {
            entries.push({ action: 'add', root: r.root, path: r.path, category, size: r.size, sha256: r.sha256, mtimeMs: r.mtimeMs });
            summary.downloadBytes += r.size;
            tally(category, 'add');
        } else if (l.sha256 !== r.sha256) {
            // Written to the destination's existing spelling of the path, so a
            // difference in case alone never leaves two names for one file.
            entries.push({
                action: 'change', root: r.root, path: l.path, remotePath: r.path, category,
                size: r.size, localSize: l.size, sha256: r.sha256, mtimeMs: r.mtimeMs, localMtimeMs: l.mtimeMs,
            });
            summary.downloadBytes += r.size;
            tally(category, 'change');
        } else {
            tally(category, 'unchanged');
        }
    }
    for (const [key, l] of localMap) {
        if (remoteMap.has(key)) continue;
        const category = classify(l.root, l.path).category;
        entries.push({ action: 'delete', root: l.root, path: l.path, category, localSize: l.size, localMtimeMs: l.mtimeMs });
        summary.deleteBytes += l.size;
        tally(category, 'delete');
    }

    const order = { delete: 0, change: 1, add: 2 };
    entries.sort((a, b) => a.root.localeCompare(b.root)
        || order[a.action] - order[b.action]
        || a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
    return { entries, summary };
}
