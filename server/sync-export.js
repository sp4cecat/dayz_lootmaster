/**
 * Server-to-server sync: the source side. Read-only.
 *
 * Serves this install's mission and settings files to another Lootmaster, which
 * pulls them (see sync-pull.js). Three GET routes under /api/sync/export:
 *
 *   /profiles                           the profiles that can be pulled from
 *   /manifest?profile=<id>[&persistence=1]   every in-scope file with its hash
 *   /file?profile=<id>&root=<root>&path=<p>  one file's bytes
 *
 * Unlike the rest of this API, these are authenticated: `Authorization: Bearer
 * <export token>`. The export is off until a token has been generated
 * (sync-config.js), so an install that is never a source serves nothing. What
 * is served is decided by sync-rules.js and nothing else - the file route
 * re-checks every path against the same rules the manifest was built with, so a
 * token is not a licence to read arbitrary files.
 *
 * Nothing here writes, and nothing here is reachable from a browser on another
 * origin: the responses carry no CORS headers on purpose.
 */

import { createReadStream } from 'node:fs';
import * as syncConfig from './sync-config.js';
import { RULES_VERSION, ROOTS } from './sync-rules.js';
import { scanProfile, resolveSyncFile } from './sync-scan.js';

export const EXPORT_PREFIX = '/api/sync/export';

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

function bearerToken(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    return m ? m[1].trim() : '';
}

/**
 * Handle a /api/sync/export/* request. Returns false if the path is not ours.
 *
 * @param {URL} url
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{getProfiles: () => object[], getPaths: (profile: object) => object}} ctx
 */
export async function handleExportRoute(url, req, res, { getProfiles, getPaths }) {
    const { pathname } = url;
    if (pathname !== EXPORT_PREFIX && !pathname.startsWith(`${EXPORT_PREFIX}/`)) return false;
    const route = pathname.slice(EXPORT_PREFIX.length).replace(/^\/+|\/+$/g, '');

    if (req.method !== 'GET') { sendJson(res, 405, { error: 'Method not allowed' }); return true; }
    if (!syncConfig.getExportToken()) {
        sendJson(res, 403, { error: 'This server is not set up as a sync source.', reason: 'export_disabled' });
        return true;
    }
    if (!syncConfig.exportTokenMatches(bearerToken(req))) {
        sendJson(res, 401, { error: 'Missing or wrong export token.', reason: 'bad_token' });
        return true;
    }

    const profiles = getProfiles();

    if (route === 'profiles') {
        sendJson(res, 200, {
            rulesVersion: RULES_VERSION,
            profiles: profiles.map((p) => ({ id: p.id, name: p.name, missionName: p.missionName })),
        });
        return true;
    }

    const wanted = String(url.searchParams.get('profile') || '').toLowerCase();
    const profile = profiles.find((p) => String(p.id).toLowerCase() === wanted);
    if (!profile) { sendJson(res, 404, { error: 'No such profile on the source server.', reason: 'no_profile' }); return true; }
    const paths = getPaths(profile);

    if (route === 'manifest') {
        const includePersistence = url.searchParams.get('persistence') === '1';
        const scan = await scanProfile(paths, { includePersistence });
        sendJson(res, 200, {
            rulesVersion: RULES_VERSION,
            generatedAt: Date.now(),
            profile: { id: profile.id, name: profile.name, missionName: profile.missionName },
            includePersistence,
            roots: scan.roots,
            files: scan.files,
            unreadable: scan.unreadable,
        });
        return true;
    }

    if (route === 'file') {
        const root = String(url.searchParams.get('root') || '');
        const rel = String(url.searchParams.get('path') || '');
        if (!ROOTS.includes(root)) { sendJson(res, 400, { error: 'Unknown root.' }); return true; }
        const file = await resolveSyncFile(paths, root, rel);
        if (!file) { sendJson(res, 404, { error: 'Not a file this server shares.', reason: 'no_file' }); return true; }
        res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(file.size),
            'Cache-Control': 'no-store',
            'X-Sync-Mtime': String(file.mtimeMs),
        });
        if (file.size === 0) { res.end(); return true; }
        // Capped at the size just promised: a file that is being appended to must
        // not overrun its own Content-Length.
        const stream = createReadStream(file.abs, { start: 0, end: file.size - 1 });
        // Headers are gone by the time a read can fail, so the only honest signal
        // left is to cut the connection: the puller sees a short body and fails.
        stream.on('error', () => res.destroy());
        stream.pipe(res);
        return true;
    }

    sendJson(res, 404, { error: 'Not found' });
    return true;
}
