/**
 * Server-to-server sync: the destination side.
 *
 * Pulls another Lootmaster's mission and settings files down onto this server
 * so that it matches (a mirror). Always two steps:
 *
 *   preview  ask the source what it has, look at what is here, and work out
 *            every file that would be added, replaced or deleted. Changes
 *            nothing.
 *   apply    carry out one previewed plan, exactly as it was shown.
 *
 * Apply is built so that a failure part-way leaves the server as it was:
 *
 *   1. Everything is downloaded first, into a scratch folder beside the data,
 *      and each file is checked against the hash the preview promised. If the
 *      source changed in the meantime the apply stops here, with nothing
 *      touched, and asks for a fresh preview.
 *   2. Only then are files swapped in, and every file that is replaced or
 *      deleted is MOVED into a dated backup folder first - never overwritten
 *      or unlinked. Scratch, backup and target are on one volume, so each step
 *      is a rename.
 *
 * Working folder: <serverPath>/.lootmaster-sync/
 *   incoming/<stamp>/   downloads in flight (removed when the apply ends)
 *   backups/<stamp>/    what the apply displaced, plus report.json
 *   last-sync.json      summary of the most recent apply
 *
 * World persistence is opt-in per sync, and is refused while the local game
 * server is running: it owns those files and would write its own state back.
 */

import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import crypto from 'node:crypto';
import { RULES_VERSION, ROOTS, buildPlan, compileExcludes, entryKey, isSafeRelPath } from './sync-rules.js';
import { rootDirs, scanProfile } from './sync-scan.js';

export const SYNC_DIR = '.lootmaster-sync';
const PLAN_TTL_MS = 30 * 60 * 1000;
const KEEP_BACKUPS = 10;
const DOWNLOAD_CONCURRENCY = 4;

/** A failure with a machine-readable reason the UI can act on. */
export class SyncError extends Error {
    constructor(reason, message, extra) {
        super(message);
        this.name = 'SyncError';
        this.reason = reason;
        if (extra) Object.assign(this, extra);
    }
}

// ---- talking to the source ----

/**
 * HTTP client for another Lootmaster's export routes (sync-export.js).
 * `fetchImpl` is injectable for tests; Node's global fetch is the default.
 */
export function createHttpRemote({ baseUrl, token, fetchImpl = fetch }) {
    const call = async (path, timeoutMs) => {
        let res;
        try {
            res = await fetchImpl(`${baseUrl}/api/sync/export/${path}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (err) {
            const why = err && err.name === 'TimeoutError' ? 'timed out' : ((err && err.cause && err.cause.code) || (err && err.message) || 'no response');
            throw new SyncError('unreachable', `Could not reach the source server at ${baseUrl} (${why}).`);
        }
        if (res.ok) return res;
        let body = null;
        try { body = await res.json(); } catch { /* not JSON */ }
        const reason = (body && body.reason) || '';
        if (res.status === 401) throw new SyncError('bad_token', 'The source server rejected the export token.');
        if (res.status === 403 && reason === 'export_disabled') {
            throw new SyncError('export_disabled', 'The source server has no export token yet. Generate one there first.');
        }
        if (res.status === 404 && reason === 'no_profile') throw new SyncError('no_profile', 'The linked profile no longer exists on the source server.');
        if (res.status === 404 && reason === 'no_file') throw new SyncError('no_file', 'The source server no longer has that file.');
        if (res.status === 404) {
            throw new SyncError('no_export', `${baseUrl} answered, but has no sync export. Is Lootmaster there up to date?`);
        }
        throw new SyncError('bad_response', `The source server answered ${res.status}${body && body.error ? `: ${body.error}` : ''}.`);
    };
    const checkRules = (body) => {
        if (!body || body.rulesVersion !== RULES_VERSION) {
            throw new SyncError('rules_mismatch',
                'The source server runs a different version of Lootmaster\'s sync rules. Update both servers to the same version before syncing.');
        }
        return body;
    };
    return {
        baseUrl,
        async profiles() {
            const body = checkRules(await (await call('profiles', 15000)).json());
            return Array.isArray(body.profiles) ? body.profiles : [];
        },
        /** The first manifest of a large tree hashes every file, so this one is patient. */
        async manifest(profileId, includePersistence) {
            const q = `manifest?profile=${encodeURIComponent(profileId)}${includePersistence ? '&persistence=1' : ''}`;
            return checkRules(await (await call(q, 5 * 60 * 1000)).json());
        },
        /** @returns {Promise<Response>} body not yet read */
        download(profileId, root, rel) {
            return call(`file?profile=${encodeURIComponent(profileId)}&root=${root}&path=${encodeURIComponent(rel)}`, 30 * 60 * 1000);
        },
    };
}

// ---- is the local game server up? ----

/**
 * Whether a DayZ server is running out of `serverPath` on this machine.
 * true / false when it can be told, null when it cannot (not Windows, the query
 * failed, or a server process exists whose path this user may not read).
 */
export function detectServerRunning(serverPath) {
    // eslint-disable-next-line no-undef
    if (process.platform !== 'win32') return Promise.resolve(null);
    // "exit 0": with no such process Get-Process fails (quietly), and PowerShell
    // would otherwise turn that into exit code 1 - "not running" read as an error.
    const script = 'Get-Process -Name DayZServer_x64 -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Path) { $_.Path } else { \'?\' } }; exit 0';
    return new Promise((done) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { timeout: 10000, windowsHide: true }, (err, stdout) => {
                if (err) { done(null); return; }
                const here = resolve(serverPath).toLowerCase();
                let unknown = false;
                for (const line of String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
                    if (line === '?') { unknown = true; continue; }
                    if (resolve(dirname(line)).toLowerCase() === here) { done(true); return; }
                }
                done(unknown ? null : false);
            });
    });
}

// ---- preview ----

const sample = (list, n = 8) => list.slice(0, n);

/**
 * Work out what a sync would do. Reads both servers; writes nothing.
 *
 * @param {object} o
 * @param {object} o.remote            createHttpRemote() or a stand-in
 * @param {string} o.remoteProfileId   the source profile to mirror
 * @param {object} o.paths             getPaths() of the local profile
 * @param {boolean} [o.includePersistence]
 * @param {string[]} [o.excludes]      operator patterns, see compileExcludes()
 * @param {(serverPath: string) => Promise<boolean|null>} [o.isServerRunning]
 */
export async function buildPreview({
    remote, remoteProfileId, paths, includePersistence = false, excludes = [],
    isServerRunning = detectServerRunning, now = Date.now,
}) {
    const [manifest, local, serverRunning] = await Promise.all([
        remote.manifest(remoteProfileId, includePersistence),
        scanProfile(paths, { includePersistence }),
        isServerRunning(paths.serverPath),
    ]);

    // A source with no mission folder would read as "delete every mission file
    // here". That is a misconfigured profile, not an instruction.
    for (const root of ROOTS) {
        if (!manifest.roots || !manifest.roots[root] || !manifest.roots[root].exists) {
            throw new SyncError('remote_root_missing',
                `The source profile has no ${root === 'mission' ? 'mission' : 'profiles'} folder. Check the profile's server path and mission on the source server.`);
        }
    }

    const remoteFiles = Array.isArray(manifest.files) ? manifest.files : [];
    const unreadable = [
        ...(Array.isArray(manifest.unreadable) ? manifest.unreadable : []).map((u) => ({ ...u, side: 'source' })),
        ...local.unreadable.map((u) => ({ ...u, side: 'here' })),
    ].filter((u) => u && ROOTS.includes(u.root) && typeof u.path === 'string');
    const heldFiles = new Set();
    const heldDirs = [];
    for (const u of unreadable) {
        if (u.isDir) heldDirs.push(`${entryKey(u.root, u.path)}/`);
        else heldFiles.add(entryKey(u.root, u.path));
    }
    const isHeld = (root, rel) => {
        const key = entryKey(root, rel);
        return heldFiles.has(key) || heldDirs.some((d) => key.startsWith(d));
    };

    const { entries, summary } = buildPlan({
        remote: remoteFiles, local: local.files, includePersistence,
        isExcluded: compileExcludes(excludes), isHeld,
    });

    const warnings = [];
    let blocked = null;

    if (includePersistence && serverRunning === true) {
        blocked = {
            code: 'server_running',
            message: 'The game server here is running. Stop it before syncing world persistence - it owns those files and would write its own state back over them.',
        };
    } else if (includePersistence && serverRunning === null) {
        warnings.push({
            code: 'server_state_unknown', needsConfirm: true,
            message: 'Could not tell whether the game server here is running. World persistence must only be synced while it is stopped.',
        });
    } else if (serverRunning === true && (summary.add || summary.change || summary.delete)) {
        warnings.push({
            code: 'server_running',
            message: 'The game server here is running. It reads these files when it starts, so restart it to pick the changes up. Some mods rewrite their own settings when the server stops, which can undo part of a sync - syncing while it is stopped avoids that.',
        });
    }
    if (includePersistence) {
        warnings.push({
            code: 'persistence_live',
            message: 'World persistence is copied while the source server may be running, so the copy can be a few minutes stale or caught mid-save. Take it just after a source restart for the cleanest result.',
        });
    }
    if (unreadable.length) {
        warnings.push({
            code: 'unreadable',
            message: `${unreadable.length} file(s) or folder(s) could not be read and are left untouched.`,
            paths: sample(unreadable.map((u) => `${u.root}/${u.path} (${u.side}: ${u.reason || 'unreadable'})`)),
        });
    }
    const incoming = new Set(entries.filter((e) => e.action !== 'delete').map((e) => entryKey(e.root, e.remotePath || e.path)));
    const webhooks = remoteFiles.filter((f) => f.webhook && incoming.has(entryKey(f.root, f.path)));
    if (webhooks.length) {
        warnings.push({
            code: 'webhooks',
            message: `${webhooks.length} incoming file(s) contain a Discord webhook. Once copied, this server posts to the same channels as the source. Add them to the exclusions to keep this server's own copies.`,
            paths: sample(webhooks.map((f) => `${f.root}/${f.path}`)),
        });
    }
    const localInScope = summary.change + summary.delete + summary.unchanged;
    if (summary.delete >= 20 && summary.delete > localInScope / 4) {
        warnings.push({
            code: 'many_deletes',
            message: `This would delete ${summary.delete} of the ${localInScope} files here. Check the linked source profile is the right one.`,
        });
    }
    if (manifest.profile && manifest.profile.missionName && paths.missionName
        && String(manifest.profile.missionName).toLowerCase() !== String(paths.missionName).toLowerCase()) {
        warnings.push({
            code: 'mission_differs',
            message: `The source profile's mission is "${manifest.profile.missionName}" and this one's is "${paths.missionName}". The files are copied across as-is.`,
        });
    }

    return {
        id: crypto.randomUUID(),
        createdAt: now(),
        remoteGeneratedAt: manifest.generatedAt || null,
        source: { baseUrl: remote.baseUrl || null, profile: manifest.profile || { id: remoteProfileId } },
        remoteProfileId,
        includePersistence,
        serverRunning,
        blocked,
        warnings,
        summary,
        entries,
    };
}

// ---- apply ----

const toNative = (rel) => rel.split('/');
const stampOf = (ms) => new Date(ms).toISOString().replace(/[:.]/g, '-');

async function exists(p) {
    try { await lstat(p); return true; } catch { return false; }
}

/** Remove the folders a deletion emptied, walking up but never past the root. */
async function pruneEmptyDirs(rootDir, relDirs) {
    const tried = new Set();
    // Deepest first, so a parent is only attempted after its children.
    for (const start of [...relDirs].sort((a, b) => b.length - a.length)) {
        let rel = start;
        while (rel && !tried.has(rel)) {
            tried.add(rel);
            try { await rmdir(join(rootDir, ...toNative(rel))); } catch { break; } // not empty, or in use
            rel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        }
    }
}

async function pruneOldBackups(backupsDir, keep) {
    let names;
    try { names = (await readdir(backupsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
    names.sort(); // ISO stamps sort chronologically
    for (const name of names.slice(0, Math.max(0, names.length - keep))) {
        try { await rm(join(backupsDir, name), { recursive: true, force: true }); } catch { /* best effort */ }
    }
}

/**
 * Carry out a previewed plan. Resolves with the report; rejects with a
 * SyncError, in which case nothing on this server was changed unless the error
 * says otherwise (`reason: 'partial'` is reported in the resolved report, not
 * thrown - see `failed`).
 *
 * @param {object} o
 * @param {object} o.plan        from buildPreview()
 * @param {object} o.remote
 * @param {object} o.paths       getPaths() of the local profile
 * @param {boolean} [o.confirmStopped]  operator's word that the game server is stopped
 * @param {(p: object) => void} [o.onProgress]
 */
export async function applyPlan({
    plan, remote, paths, confirmStopped = false, editorId = 'unknown', onProgress = () => {},
    isServerRunning = detectServerRunning, now = Date.now, keepBackups = KEEP_BACKUPS,
}) {
    if (plan.blocked) throw new SyncError(plan.blocked.code, plan.blocked.message);
    if (plan.includePersistence) {
        const running = await isServerRunning(paths.serverPath);
        if (running === true) {
            throw new SyncError('server_running', 'The game server here is running. Stop it before syncing world persistence.');
        }
        if (running === null && !confirmStopped) {
            throw new SyncError('confirm_stopped', 'Confirm that the game server here is stopped before syncing world persistence.');
        }
    }
    for (const e of plan.entries) {
        if (!ROOTS.includes(e.root) || !isSafeRelPath(e.path) || (e.remotePath && !isSafeRelPath(e.remotePath))) {
            throw new SyncError('bad_plan', 'The plan contains a path that cannot be applied.');
        }
    }

    const dirs = rootDirs(paths);
    const base = join(paths.serverPath, SYNC_DIR);
    const stamp = stampOf(now());
    const incomingDir = join(base, 'incoming', stamp);
    const backupDir = join(base, 'backups', stamp);
    const incomingPath = (e) => join(incomingDir, e.root, ...toNative(e.path));

    const downloads = plan.entries.filter((e) => e.action === 'add' || e.action === 'change');
    const progress = {
        phase: 'downloading',
        filesDone: 0, filesTotal: downloads.length,
        bytesDone: 0, bytesTotal: downloads.reduce((n, e) => n + (e.size || 0), 0),
    };
    onProgress({ ...progress });

    const drifted = [];
    try {
        // --- 1. fetch everything before touching anything ---
        const changedOnSource = [];
        let next = 0;
        let firstError = null;
        const worker = async () => {
            while (next < downloads.length && !firstError) {
                const e = downloads[next++];
                try {
                    const res = await remote.download(plan.remoteProfileId, e.root, e.remotePath || e.path);
                    const dest = incomingPath(e);
                    await mkdir(dirname(dest), { recursive: true });
                    const hash = crypto.createHash('sha256');
                    const meter = new Transform({
                        transform(chunk, _enc, cb) {
                            hash.update(chunk);
                            progress.bytesDone += chunk.length;
                            cb(null, chunk);
                        },
                    });
                    if (res.body) await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(dest));
                    else await writeFile(dest, '');
                    if (hash.digest('hex') !== e.sha256) {
                        // The world never holds still; a mission file should.
                        if (e.category === 'persistence') drifted.push(`${e.root}/${e.path}`);
                        else changedOnSource.push(`${e.root}/${e.path}`);
                    }
                    progress.filesDone++;
                    onProgress({ ...progress });
                } catch (err) {
                    firstError = err;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, downloads.length || 1) }, worker));
        if (firstError) {
            if (firstError instanceof SyncError) throw firstError;
            throw new SyncError('download_failed', `A download failed (${firstError.message || firstError}). Nothing was changed.`);
        }
        if (changedOnSource.length) {
            throw new SyncError('source_changed',
                `${changedOnSource.length} file(s) changed on the source after the preview. Nothing was changed here - preview again.`,
                { paths: sample(changedOnSource) });
        }

        // --- 2. swap in, moving whatever is displaced into the backup ---
        progress.phase = 'installing';
        progress.filesDone = 0;
        progress.filesTotal = plan.entries.length;
        onProgress({ ...progress });

        const done = { add: 0, change: 0, delete: 0 };
        const failed = [];
        const emptied = { mission: new Set(), profiles: new Set() };
        let backedUp = 0;

        for (const e of plan.entries) {
            const target = join(dirs[e.root], ...toNative(e.path));
            const backup = join(backupDir, e.root, ...toNative(e.path));
            let moved = false;
            try {
                if (await exists(target)) {
                    await mkdir(dirname(backup), { recursive: true });
                    await rename(target, backup);
                    moved = true;
                    backedUp++;
                }
                if (e.action !== 'delete') {
                    await mkdir(dirname(target), { recursive: true });
                    await rename(incomingPath(e), target);
                    if (e.mtimeMs) { try { await utimes(target, new Date(), new Date(e.mtimeMs)); } catch { /* cosmetic */ } }
                } else if (e.path.includes('/')) {
                    emptied[e.root].add(e.path.slice(0, e.path.lastIndexOf('/')));
                }
                done[e.action]++;
            } catch (err) {
                // Put the original back if it was already moved aside: a file must
                // never end up missing because its replacement could not land.
                if (moved) { try { await rename(backup, target); backedUp--; } catch { /* leave it in the backup */ } }
                failed.push({ action: e.action, root: e.root, path: e.path, error: err.code || err.message || 'failed' });
            }
            progress.filesDone++;
            if (progress.filesDone % 25 === 0) onProgress({ ...progress });
        }
        for (const root of ROOTS) await pruneEmptyDirs(dirs[root], emptied[root]);

        // --- 3. record what happened ---
        const report = {
            id: stamp,
            at: now(),
            editorId,
            source: plan.source,
            includePersistence: plan.includePersistence,
            added: done.add, changed: done.change, deleted: done.delete,
            backedUp,
            failed,
            drifted: sample(drifted, 50),
            driftedCount: drifted.length,
            backupDir,
        };
        await mkdir(backupDir, { recursive: true });
        const failedKeys = new Set(failed.map((f) => entryKey(f.root, f.path)));
        await writeFile(join(backupDir, 'report.json'), JSON.stringify({
            ...report,
            entries: plan.entries.map((e) => ({
                action: e.action, root: e.root, path: e.path,
                outcome: failedKeys.has(entryKey(e.root, e.path)) ? 'failed' : 'done',
            })),
        }, null, 2), 'utf8');
        await writeFile(join(base, 'last-sync.json'), JSON.stringify(report, null, 2), 'utf8');
        await pruneOldBackups(join(base, 'backups'), keepBackups);

        progress.phase = 'done';
        onProgress({ ...progress });
        return report;
    } finally {
        try { await rm(incomingDir, { recursive: true, force: true }); } catch { /* best effort */ }
        // The shared parent too, if this was the only apply in flight.
        try { await rmdir(join(base, 'incoming')); } catch { /* not empty or absent */ }
    }
}

/** The summary of the most recent apply for a profile's server, or null. */
export async function readLastSync(paths) {
    try {
        return JSON.parse(await readFile(join(paths.serverPath, SYNC_DIR, 'last-sync.json'), 'utf8'));
    } catch {
        return null;
    }
}

// ---- plans and the running job ----

/**
 * Holds previewed plans until they are applied, and the one apply that may run
 * at a time. In memory on purpose: a plan is a promise about the state of two
 * servers at one moment, and should not outlive a restart.
 */
export function createSyncManager({ now = Date.now } = {}) {
    const plans = new Map(); // id -> { plan, profileId }
    let job = null;

    const sweep = () => {
        for (const [id, p] of plans) {
            if (now() - p.plan.createdAt > PLAN_TTL_MS) plans.delete(id);
        }
    };

    return {
        /** Remember a plan. One per profile: a newer preview replaces the older. */
        remember(profileId, plan) {
            sweep();
            for (const [id, p] of plans) if (p.profileId === profileId) plans.delete(id);
            plans.set(plan.id, { plan, profileId });
            return plan;
        },
        take(planId) {
            sweep();
            return plans.get(planId) || null;
        },
        isBusy() {
            return !!job && job.state === 'running';
        },
        /**
         * Start an apply in the background. `run(onProgress)` does the work.
         * Returns the job at once; poll status() for the outcome.
         */
        start(profileId, planId, run) {
            if (this.isBusy()) throw new SyncError('busy', 'A sync is already running.');
            plans.delete(planId); // a plan is applied once
            const mine = {
                id: crypto.randomUUID(), profileId, planId, state: 'running',
                startedAt: now(), finishedAt: null,
                progress: { phase: 'starting', filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0 },
                report: null, error: null,
            };
            job = mine;
            Promise.resolve()
                .then(() => run((p) => { mine.progress = p; }))
                .then((report) => {
                    mine.report = report;
                    mine.state = 'done';
                })
                .catch((err) => {
                    mine.state = 'failed';
                    mine.error = {
                        reason: (err && err.reason) || 'failed',
                        message: (err && err.message) || 'The sync failed.',
                        paths: (err && err.paths) || undefined,
                    };
                    if (!(err instanceof SyncError)) console.error('Sync apply failed:', err);
                })
                .finally(() => { mine.finishedAt = now(); });
            return mine;
        },
        /** The current or most recent job, if it belongs to this profile. */
        status(profileId) {
            return job && job.profileId === profileId ? job : null;
        },
    };
}
