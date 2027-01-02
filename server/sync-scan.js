/**
 * Server-to-server sync: list and fingerprint the files that are in scope.
 *
 * The IO half of sync-rules.js. scanProfile() walks a profile's mission and
 * profiles folders and returns one row per in-scope file with its size, mtime
 * and SHA-256. Both ends of a sync call it: the source to build the manifest it
 * serves, the destination to describe what it has now.
 *
 * Content is always hashed rather than compared by size and date. The two
 * servers are different machines with different clocks and different histories,
 * and the preview the operator approves has to be exactly what gets applied.
 * A (path, size, mtime) cache makes the second scan of an unchanged tree cheap.
 */

import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import crypto from 'node:crypto';
import { ROOTS, canPruneDir, classify, isSafeRelPath } from './sync-rules.js';

// A file this small is read whole, which lets the same read feed the hash and
// the webhook check below. Anything larger is streamed and not inspected.
const INSPECT_MAX_BYTES = 1024 * 1024;
const INSPECT_EXT = /\.(json|cfg|txt|xml|c|map|csv)$/i;

// A config that posts to a Discord webhook keeps doing so on whichever server
// it is copied to. Worth saying before staging starts announcing itself in the
// live community's channels.
const WEBHOOK_RE = /discord(?:app)?\.com\/api\/webhooks\//i;

const HASH_CONCURRENCY = 8;
const CACHE_MAX = 50000;
const fingerprintCache = new Map(); // `${abs}|${size}|${mtimeMs}` -> { sha256, webhook }

/** Where a profile's two synced roots are on disk. */
export function rootDirs(paths) {
    return { mission: paths.missionPath, profiles: paths.profilesPath };
}

function hashStream(abs) {
    return new Promise((resolveHash, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = createReadStream(abs);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolveHash(hash.digest('hex')));
    });
}

async function fingerprint(abs, size, mtimeMs) {
    const key = `${abs}|${size}|${mtimeMs}`;
    const hit = fingerprintCache.get(key);
    if (hit) return hit;
    let result;
    if (size <= INSPECT_MAX_BYTES) {
        const buf = await readFile(abs);
        result = {
            sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            webhook: INSPECT_EXT.test(abs) && WEBHOOK_RE.test(buf.toString('latin1')),
        };
    } else {
        result = { sha256: await hashStream(abs), webhook: false };
    }
    if (fingerprintCache.size >= CACHE_MAX) fingerprintCache.clear();
    fingerprintCache.set(key, result);
    return result;
}

async function walk(root, rootDir, includePersistence, found, unreadable) {
    const stack = [''];
    while (stack.length) {
        const relDir = stack.pop();
        let dirents;
        try {
            dirents = await readdir(relDir ? join(rootDir, relDir) : rootDir, { withFileTypes: true });
        } catch (err) {
            // The root itself missing is reported by the caller; a folder that
            // vanished or refused us mid-walk is an unknown, not an absence.
            if (relDir) unreadable.push({ root, path: relDir, isDir: true, reason: err.code || 'unreadable' });
            continue;
        }
        for (const d of dirents) {
            const rel = relDir ? `${relDir}/${d.name}` : d.name;
            // Junctions and symlinks are never followed: they lead out of the
            // tree, and a mirror has no business deleting through one.
            if (d.isSymbolicLink()) continue;
            if (d.isDirectory()) {
                if (!canPruneDir(root, rel, { includePersistence })) stack.push(rel);
                continue;
            }
            if (!d.isFile()) continue;
            if (!isSafeRelPath(rel)) continue;
            const verdict = classify(root, rel);
            if (verdict.skip) continue;
            if (verdict.category === 'persistence' && !includePersistence) continue;
            found.push({ root, path: rel, category: verdict.category });
        }
    }
}

/**
 * List every in-scope file of a profile.
 *
 * @param {object} paths  getPaths(profile): needs missionPath and profilesPath
 * @param {{includePersistence?: boolean}} [opts]
 * @returns {Promise<{files: object[], unreadable: object[], roots: object}>}
 *   files      `{root, path, category, size, mtimeMs, sha256, webhook?}`
 *   unreadable files and folders that exist but could not be read. The caller
 *              must treat these as unknown, never as absent.
 *   roots      `{mission: {exists, files}, profiles: {exists, files}}`
 */
export async function scanProfile(paths, { includePersistence = false } = {}) {
    const dirs = rootDirs(paths);
    const found = [];
    const unreadable = [];
    const roots = {};

    for (const root of ROOTS) {
        let exists = false;
        try { exists = (await lstat(dirs[root])).isDirectory(); } catch { /* missing */ }
        roots[root] = { exists, files: 0 };
        if (exists) await walk(root, dirs[root], includePersistence, found, unreadable);
    }

    const files = [];
    let next = 0;
    const worker = async () => {
        while (next < found.length) {
            const f = found[next++];
            const abs = join(dirs[f.root], f.path);
            try {
                const st = await lstat(abs);
                if (!st.isFile()) continue;
                const fp = await fingerprint(abs, st.size, st.mtimeMs);
                const row = { root: f.root, path: f.path, category: f.category, size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: fp.sha256 };
                if (fp.webhook) row.webhook = true;
                files.push(row);
            } catch (err) {
                if (err.code === 'ENOENT') continue; // deleted since the walk: genuinely absent
                unreadable.push({ root: f.root, path: f.path, reason: err.code || 'unreadable' });
            }
        }
    };
    await Promise.all(Array.from({ length: HASH_CONCURRENCY }, worker));

    files.sort((a, b) => a.root.localeCompare(b.root) || a.path.localeCompare(b.path));
    for (const f of files) roots[f.root].files++;
    return { files, unreadable, roots };
}

/**
 * Resolve a manifest path to a real file, or null if it is not one we serve.
 *
 * The path comes off the wire. It has to be well-formed, in scope by the same
 * rules the manifest was built with, a regular file, and - after resolving any
 * junction along the way - still inside the root it claims to be under.
 */
export async function resolveSyncFile(paths, root, rel) {
    if (!ROOTS.includes(root) || !isSafeRelPath(rel)) return null;
    if (classify(root, rel).skip) return null;
    const rootDir = rootDirs(paths)[root];
    const abs = resolve(join(rootDir, rel));
    try {
        const st = await lstat(abs);
        if (!st.isFile()) return null;
        const realRoot = await realpath(rootDir);
        const real = await realpath(abs);
        if (!real.toLowerCase().startsWith(realRoot.toLowerCase() + sep)) return null;
        return { abs, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
    } catch {
        return null;
    }
}

/** Test seam: forget cached fingerprints. */
export function _resetCache() {
    fingerprintCache.clear();
}
