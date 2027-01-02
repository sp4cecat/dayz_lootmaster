#!/usr/bin/env node
/**
 * Sync from live, from a console or a scheduled task.
 *
 * Talks to the Lootmaster backend running on THIS machine (the destination) and
 * does what the "Sync from live" screen does: preview what a sync from the
 * linked source server would change, and optionally apply it. The source
 * address, token, linked profile and exclusions are the ones saved in the app.
 *
 *   node tools/sync-from-live.mjs                      preview only
 *   node tools/sync-from-live.mjs --apply              preview, then apply it
 *   node tools/sync-from-live.mjs --persistence --apply --server-stopped
 *
 * Options
 *   --profile <name|id>   which local profile to sync (needed if there are several)
 *   --persistence         include world persistence (storage + player data)
 *   --apply               apply the previewed plan (without it nothing changes)
 *   --server-stopped      your word that the game server here is stopped, for when
 *                         Lootmaster cannot tell and persistence is included
 *   --all                 list every file, not just the first 60
 *   --api <url>           the local backend (default http://localhost:4317)
 *
 * Exit code: 0 done or nothing to do, 1 failed, 2 refused (blocked, or needs
 * --server-stopped), 3 applied with some files left unchanged.
 */

import http from 'node:http';
import https from 'node:https';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};

const USAGE = 'Usage: node tools/sync-from-live.mjs [--profile <name|id>] [--persistence] [--apply] [--server-stopped] [--all] [--api <url>]';

const API = (value('--api') || 'http://localhost:4317').replace(/\/+$/, '');
const LIST_MAX = 60;

// Ends the run with an exit code. Thrown rather than process.exit()ed so the
// process winds down on its own: exiting under a live socket trips a libuv
// assertion on Windows and replaces the exit code a scheduled task would read.
class Exit extends Error {
    constructor(code, message) {
        super(message || '');
        this.code = code;
    }
}
const fail = (message, code = 1) => { throw new Exit(code, message); };

// One request, one connection (no keep-alive), so nothing holds the process
// open once the answer is in.
function call(path, { method = 'GET', body, profileId } = {}) {
    const url = new URL(`${API}${path}`);
    const payload = body ? JSON.stringify(body) : null;
    return new Promise((resolve, reject) => {
        const req = (url.protocol === 'https:' ? https : http).request(url, {
            method,
            agent: false,
            headers: {
                'Content-Type': 'application/json',
                'X-Editor-ID': 'sync-cli',
                ...(profileId ? { 'X-Profile-ID': profileId } : {}),
                ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
            },
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
                resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json });
            });
        });
        req.on('error', (err) => reject(new Exit(1,
            `Could not reach Lootmaster at ${API} (${err.code || err.message}). Is it running on this machine?`)));
        if (payload) req.write(payload);
        req.end();
    });
}

const bytes = (n) => {
    if (!n) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};

async function main() {
    if (flag('--help') || flag('-h')) { console.log(USAGE); return 0; }

    // --- which profile ---
    const profilesRes = await call('/api/profiles');
    if (!profilesRes.ok) fail(`Could not list profiles (${profilesRes.status}).`);
    const profiles = profilesRes.json || [];
    const wanted = value('--profile');
    let profile;
    if (wanted) {
        profile = profiles.find((p) => String(p.id).toLowerCase() === wanted.toLowerCase())
            || profiles.find((p) => String(p.name).toLowerCase() === wanted.toLowerCase());
        if (!profile) fail(`No profile named "${wanted}". Profiles here: ${profiles.map((p) => p.name).join(', ') || '(none)'}`);
    } else if (profiles.length === 1) {
        [profile] = profiles;
    } else {
        fail(`Say which profile with --profile. Profiles here: ${profiles.map((p) => p.name).join(', ') || '(none)'}`);
    }

    // --- preview ---
    const persistence = flag('--persistence');
    console.log(`Comparing "${profile.name}" with its source${persistence ? ', including world persistence' : ''}...`);
    const preview = await call('/api/sync/preview', { method: 'POST', profileId: profile.id, body: { includePersistence: persistence } });
    if (!preview.ok) fail(`Preview failed: ${(preview.json && preview.json.error) || preview.status}`);
    const plan = preview.json;
    const s = plan.summary;

    console.log(`Source: ${plan.source.profile.name || plan.source.profile.id} at ${plan.source.baseUrl}`);
    console.log(`  ${s.add} to add, ${s.change} to replace, ${s.delete} to delete, ${s.unchanged} unchanged, ${bytes(s.downloadBytes)} to download`
        + `${s.excluded ? `, ${s.excluded} excluded` : ''}${s.held ? `, ${s.held} unreadable and left alone` : ''}`);

    const label = { add: 'add    ', change: 'replace', delete: 'delete ' };
    const shown = flag('--all') ? plan.entries : plan.entries.slice(0, LIST_MAX);
    for (const e of shown) console.log(`  ${label[e.action]}  ${e.root}/${e.path}`);
    if (shown.length < plan.entries.length) console.log(`  ... and ${plan.entries.length - shown.length} more (--all lists them)`);

    for (const w of plan.warnings || []) {
        console.log(`\nWARNING: ${w.message}`);
        for (const p of w.paths || []) console.log(`  ${p}`);
    }
    if (plan.blocked) fail(`\nBLOCKED: ${plan.blocked.message}`, 2);

    if (!plan.entries.length) {
        console.log('\nNothing to sync: this server already matches the source.');
        return 0;
    }
    if (!flag('--apply')) {
        console.log('\nPreview only. Run again with --apply to make these changes.');
        return 0;
    }
    if ((plan.warnings || []).some((w) => w.needsConfirm) && !flag('--server-stopped')) {
        fail('\nRefusing to apply: stop the game server here, then run again with --server-stopped.', 2);
    }

    // --- apply ---
    const started = await call('/api/sync/apply', {
        method: 'POST', profileId: profile.id,
        body: { planId: plan.id, confirmStopped: flag('--server-stopped') },
    });
    if (!started.ok) fail(`\nCould not start the sync: ${(started.json && started.json.error) || started.status}`, started.status === 409 ? 2 : 1);

    let job = started.json.job;
    let lastLine = '';
    while (job && job.state === 'running') {
        await new Promise((r) => setTimeout(r, 1000));
        const st = await call('/api/sync/status', { profileId: profile.id });
        if (!st.ok || !st.json.job) continue;
        job = st.json.job;
        const p = job.progress;
        const line = p.phase === 'downloading'
            ? `  downloading ${bytes(p.bytesDone)} of ${bytes(p.bytesTotal)}`
            : `  ${p.phase} ${p.filesDone} of ${p.filesTotal} files`;
        if (line !== lastLine) { console.log(line); lastLine = line; }
    }

    if (!job || job.state === 'failed') {
        console.error(`\nSync failed: ${(job && job.error && job.error.message) || 'unknown error'}`);
        for (const p of (job && job.error && job.error.paths) || []) console.error(`  ${p}`);
        return 1;
    }

    const r = job.report;
    console.log(`\nSynced: ${r.added} added, ${r.changed} replaced, ${r.deleted} deleted.`);
    if (r.driftedCount) console.log(`${r.driftedCount} world file(s) changed on the source during the copy; the newer content was kept.`);
    console.log(`Backup of what was replaced or deleted: ${r.backupDir}`);
    if (r.failed.length) {
        console.error(`\n${r.failed.length} file(s) could not be changed and were left as they were:`);
        for (const f of r.failed) console.error(`  ${f.action} ${f.root}/${f.path} (${f.error})`);
        return 3;
    }
    console.log('Restart the game server to load the new files.');
    return 0;
}

try {
    process.exitCode = await main();
} catch (err) {
    if (!(err instanceof Exit)) throw err;
    if (err.message) console.error(err.message);
    process.exitCode = err.code;
}
