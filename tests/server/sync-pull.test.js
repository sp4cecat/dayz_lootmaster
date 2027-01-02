import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as syncConfig from '../../server/sync-config.js';
import { handleExportRoute } from '../../server/sync-export.js';
import { _resetCache } from '../../server/sync-scan.js';
import {
  SYNC_DIR, SyncError, applyPlan, buildPreview, createHttpRemote, createSyncManager, readLastSync,
} from '../../server/sync-pull.js';

// Two throwaway server trees and a real HTTP hop between them: the source is
// served by the same handler the app mounts, the destination pulls over fetch.

const MISSION = 'empty.deerisle';
const WEBHOOK = '{"url":"https://discord.com/api/webhooks/123/abc"}';

const pathsFor = (serverPath) => ({
  serverPath,
  missionName: MISSION,
  missionPath: join(serverPath, 'mpmissions', MISSION),
  profilesPath: join(serverPath, 'profiles'),
});

async function tree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(base, ...rel.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
}

const read = (base, rel) => readFile(join(base, ...rel.split('/')), 'utf8');
const has = async (base, rel) => {
  try { await stat(join(base, ...rel.split('/'))); return true; } catch { return false; }
};

const M = `mpmissions/${MISSION}`;

const LIVE = {
  [`${M}/init.c`]: 'void main() { /* live */ }',
  [`${M}/cfggameplay.json`]: '{"version":130}',
  [`${M}/db/types.xml`]: '<types><type name="Apple"/></types>',
  [`${M}/db/events.xml`]: '<events/>',
  [`${M}/expansion/traders/Fish.map`]: 'ExpansionTraderMirek.Fish|1 2 3|0 0 0|',
  [`${M}/storage_1/data/dynamic_000.bin`]: 'LIVE-WORLD',
  [`${M}/storage_1.zip`]: 'zip',
  [`${M}/.git/config`]: 'live git',
  'profiles/gamelabs.cfg': 'serverId=LIVE apiKey=LIVE-SECRET',
  'profiles/BattlEye/BEServer_x64.cfg': 'RConPassword live',
  'profiles/DayZServer_x64_2027-01-02.RPT': 'live log',
  'profiles/ExpansionMod/Settings/AirdropSettings.json': '{"Height":450}',
  'profiles/ExpansionMod/Settings/MarketSettings.json': '{"live":true}',
  'profiles/ExpansionMod/ATM/player1.json': '{"MoneyDeposited":5000}',
  'profiles/ExpansionMod/Logs/ExpLog.log': 'log',
  'profiles/CommunityOnlineTools/Weather.json': '{"live":1}',
  'profiles/Zenarchist/ZenRaidAlarmConfig.json': WEBHOOK,
  'profiles/spacecat/carrier_loot/carrier_loot.json': '{"rooms":[]}',
};

const STAGING = {
  [`${M}/init.c`]: 'void main() { /* staging test harness */ }',
  [`${M}/cfggameplay.json`]: '{"version":130}',
  [`${M}/db/types.xml`]: '<types><type name="Pear"/></types>',
  [`${M}/delete_groups.py`]: 'print("staging only")',
  [`${M}/CETool/old/only.xml`]: '<staging/>',
  [`${M}/storage_1/data/dynamic_000.bin`]: 'STAGING-WORLD',
  [`${M}/.git/config`]: 'staging git',
  [`${M}/.lootmaster/loadouts.json`]: '[]',
  'profiles/gamelabs.cfg': 'serverId=STAGING apiKey=STAGING-SECRET',
  'profiles/BattlEye/BEServer_x64.cfg': 'RConPassword staging',
  'profiles/ExpansionMod/Settings/AirdropSettings.json': '{"Height":450}',
  'profiles/ExpansionMod/Settings/Retired.json': '{"gone":true}',
  'profiles/ExpansionMod/ATM/tester.json': '{"MoneyDeposited":1}',
  'profiles/CommunityOnlineTools/Weather.json': '{"staging":1}',
};

let tmp, live, staging, server, baseUrl, token, remote;
let served; // every export path requested, for asserting what did and did not go over the wire

beforeEach(async () => {
  tmp = await mkdtemp(join(os.tmpdir(), 'lm-sync-'));
  live = join(tmp, 'live');
  staging = join(tmp, 'staging');
  await tree(live, LIVE);
  await tree(staging, STAGING);
  _resetCache();
  syncConfig._resetState();
  token = await syncConfig.generateExportToken();
  served = [];
  const profiles = [{ id: 'LIVE-1', name: 'Outland DI6', serverPath: live, missionName: MISSION }];
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    served.push(url.pathname + url.search);
    const took = await handleExportRoute(url, req, res, { getProfiles: () => profiles, getPaths: (p) => pathsFor(p.serverPath) });
    if (!took) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  remote = createHttpRemote({ baseUrl, token });
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  await rm(tmp, { recursive: true, force: true });
});

const stopped = async () => false;
const preview = (extra = {}) => buildPreview({
  remote, remoteProfileId: 'LIVE-1', paths: pathsFor(staging), isServerRunning: stopped, ...extra,
});
const apply = (plan, extra = {}) => applyPlan({
  plan, remote, paths: pathsFor(staging), isServerRunning: stopped, editorId: 'tester', ...extra,
});
const lines = (plan) => plan.entries.map((e) => `${e.action} ${e.root}/${e.path}`);

describe('export routes', () => {
  it('lists profiles to a caller with the token', async () => {
    expect(await remote.profiles()).toEqual([{ id: 'LIVE-1', name: 'Outland DI6', missionName: MISSION }]);
  });

  it('refuses a wrong token, and serves nothing once the export is turned off', async () => {
    await expect(createHttpRemote({ baseUrl, token: 'nope' }).profiles()).rejects.toMatchObject({ reason: 'bad_token' });
    await syncConfig.clearExportToken();
    await expect(remote.profiles()).rejects.toMatchObject({ reason: 'export_disabled' });
  });

  it('reports an unreachable source as such', async () => {
    const dead = createHttpRemote({ baseUrl: 'http://127.0.0.1:9', token });
    await expect(dead.profiles()).rejects.toMatchObject({ reason: 'unreachable' });
  });

  it('never lists or serves identity files, logs or anything outside the roots', async () => {
    const manifest = await remote.manifest('LIVE-1', true);
    const listed = manifest.files.map((x) => `${x.root}/${x.path}`);
    expect(listed).not.toContain('profiles/gamelabs.cfg');
    expect(listed.some((p) => /BattlEye|\.RPT|\.log|\.git|storage_1\.zip|CommunityOnlineTools/.test(p))).toBe(false);
    for (const [root, path] of [
      ['profiles', 'gamelabs.cfg'], ['profiles', 'BattlEye/BEServer_x64.cfg'],
      ['mission', '.git/config'], ['mission', '../../profiles/gamelabs.cfg'], ['mission', 'nope.xml'],
    ]) {
      await expect(remote.download('LIVE-1', root, path)).rejects.toMatchObject({ reason: 'no_file' });
    }
    const ok = await remote.download('LIVE-1', 'mission', 'init.c');
    expect(await ok.text()).toBe(LIVE[`${M}/init.c`]);
  });

  it('flags files that carry a Discord webhook', async () => {
    const manifest = await remote.manifest('LIVE-1', false);
    expect(manifest.files.filter((x) => x.webhook).map((x) => x.path)).toEqual(['Zenarchist/ZenRaidAlarmConfig.json']);
  });
});

describe('preview', () => {
  it('lists exactly what a mirror would do, and changes nothing', async () => {
    const plan = await preview();
    expect(lines(plan)).toEqual([
      'delete mission/CETool/old/only.xml',
      'delete mission/delete_groups.py',
      'change mission/db/types.xml',
      'change mission/init.c',
      'add mission/db/events.xml',
      'add mission/expansion/traders/Fish.map',
      'delete profiles/ExpansionMod/Settings/Retired.json',
      'add profiles/ExpansionMod/Settings/MarketSettings.json',
      'add profiles/spacecat/carrier_loot/carrier_loot.json',
      'add profiles/Zenarchist/ZenRaidAlarmConfig.json',
    ]);
    expect(plan.summary).toMatchObject({ add: 5, change: 2, delete: 3, unchanged: 2 });
    expect(plan.blocked).toBeNull();
    expect(plan.source.profile).toMatchObject({ id: 'LIVE-1', name: 'Outland DI6' });
    expect(await read(staging, `${M}/init.c`)).toBe(STAGING[`${M}/init.c`]);
    expect(await has(staging, SYNC_DIR)).toBe(false);
    // A preview downloads no file content - only the listing.
    expect(served.every((p) => p.includes('/manifest'))).toBe(true);
  });

  it('warns about incoming webhooks and a running server', async () => {
    const plan = await preview({ isServerRunning: async () => true });
    const codes = plan.warnings.map((w) => w.code);
    expect(codes).toContain('webhooks');
    expect(codes).toContain('server_running');
    expect(plan.warnings.find((w) => w.code === 'webhooks').paths).toEqual(['profiles/Zenarchist/ZenRaidAlarmConfig.json']);
    expect(plan.blocked).toBeNull(); // settings may be synced under a running server; persistence may not
  });

  it('honours the exclusion list in both directions', async () => {
    const plan = await preview({ excludes: ['mission/init.c', '*.py', 'profiles/Zenarchist/'] });
    const got = lines(plan);
    expect(got).not.toContain('change mission/init.c');
    expect(got).not.toContain('delete mission/delete_groups.py');
    expect(got).not.toContain('add profiles/Zenarchist/ZenRaidAlarmConfig.json');
    expect(plan.warnings.map((w) => w.code)).not.toContain('webhooks');
  });

  it('refuses a source profile whose mission folder is missing rather than deleting everything', async () => {
    await rm(join(live, 'mpmissions'), { recursive: true, force: true });
    await expect(preview()).rejects.toMatchObject({ reason: 'remote_root_missing' });
  });

  it('refuses a source on different sync rules', async () => {
    const viaHttp = createHttpRemote({
      baseUrl, token,
      fetchImpl: async (u, o) => {
        const res = await fetch(u, o);
        if (!String(u).includes('/manifest')) return res;
        return new Response(JSON.stringify({ ...(await res.json()), rulesVersion: 999 }), { status: 200 });
      },
    });
    await expect(buildPreview({ remote: viaHttp, remoteProfileId: 'LIVE-1', paths: pathsFor(staging), isServerRunning: stopped }))
      .rejects.toMatchObject({ reason: 'rules_mismatch' });
  });

  it('holds a file the source could not read instead of deleting the copy here', async () => {
    const flaky = {
      ...remote,
      manifest: async (...a) => {
        const m = await remote.manifest(...a);
        return {
          ...m,
          files: m.files.filter((x) => x.path !== 'cfggameplay.json' && !x.path.startsWith('db/')),
          unreadable: [{ root: 'mission', path: 'cfggameplay.json', reason: 'EBUSY' }, { root: 'mission', path: 'db', isDir: true, reason: 'EPERM' }],
        };
      },
    };
    const plan = await preview({ remote: flaky });
    const got = lines(plan);
    expect(got.some((l) => l.includes('cfggameplay.json') || l.includes('mission/db/'))).toBe(false);
    expect(plan.summary.held).toBe(2); // staging's cfggameplay.json and db/types.xml
    expect(plan.warnings.map((w) => w.code)).toContain('unreadable');
  });
});

describe('apply', () => {
  it('makes the destination match, and keeps everything it displaced', async () => {
    const plan = await preview();
    const progress = [];
    const report = await apply(plan, { onProgress: (p) => progress.push(p.phase) });

    // Mirrored.
    expect(await read(staging, `${M}/init.c`)).toBe(LIVE[`${M}/init.c`]);
    expect(await read(staging, `${M}/db/types.xml`)).toBe(LIVE[`${M}/db/types.xml`]);
    expect(await read(staging, `${M}/db/events.xml`)).toBe('<events/>');
    expect(await read(staging, 'profiles/ExpansionMod/Settings/MarketSettings.json')).toBe('{"live":true}');
    expect(await has(staging, `${M}/delete_groups.py`)).toBe(false);
    expect(await has(staging, 'profiles/ExpansionMod/Settings/Retired.json')).toBe(false);
    // The folders the deletion emptied are gone too.
    expect(await has(staging, `${M}/CETool`)).toBe(false);

    // Untouched: identity, admin permissions, VCS, Lootmaster's own folder, the world.
    expect(await read(staging, 'profiles/gamelabs.cfg')).toBe(STAGING['profiles/gamelabs.cfg']);
    expect(await read(staging, 'profiles/BattlEye/BEServer_x64.cfg')).toBe('RConPassword staging');
    expect(await read(staging, 'profiles/CommunityOnlineTools/Weather.json')).toBe('{"staging":1}');
    expect(await read(staging, `${M}/.git/config`)).toBe('staging git');
    expect(await read(staging, `${M}/.lootmaster/loadouts.json`)).toBe('[]');
    expect(await read(staging, `${M}/storage_1/data/dynamic_000.bin`)).toBe('STAGING-WORLD');
    expect(await read(staging, 'profiles/ExpansionMod/ATM/tester.json')).toBe('{"MoneyDeposited":1}');
    expect(await has(staging, 'profiles/ExpansionMod/ATM/player1.json')).toBe(false);

    // Backed up, in the shape of the tree they came from.
    expect(report).toMatchObject({ added: 5, changed: 2, deleted: 3, backedUp: 5, failed: [], editorId: 'tester' });
    const backup = report.backupDir;
    expect(await readFile(join(backup, 'mission', 'init.c'), 'utf8')).toBe(STAGING[`${M}/init.c`]);
    expect(await readFile(join(backup, 'mission', 'delete_groups.py'), 'utf8')).toBe('print("staging only")');
    expect(await readFile(join(backup, 'profiles', 'ExpansionMod', 'Settings', 'Retired.json'), 'utf8')).toBe('{"gone":true}');
    const saved = JSON.parse(await readFile(join(backup, 'report.json'), 'utf8'));
    expect(saved.entries).toHaveLength(10);
    expect(await readLastSync(pathsFor(staging))).toMatchObject({ id: report.id, added: 5 });

    // No scratch left behind, and the secret never crossed the wire.
    expect(await has(staging, `${SYNC_DIR}/incoming`)).toBe(false);
    expect(served.some((p) => /gamelabs|BattlEye/i.test(p))).toBe(false);
    expect(progress).toContain('downloading');
    expect(progress[progress.length - 1]).toBe('done');

    // A second preview finds nothing left to do.
    const again = await preview();
    expect(again.entries).toEqual([]);
  });

  it('stops before changing anything if the source moved on since the preview', async () => {
    const plan = await preview();
    await writeFile(join(live, 'mpmissions', MISSION, 'init.c'), 'void main() { /* edited after preview */ }');
    await expect(apply(plan)).rejects.toMatchObject({ reason: 'source_changed', paths: ['mission/init.c'] });
    expect(await read(staging, `${M}/init.c`)).toBe(STAGING[`${M}/init.c`]);
    expect(await read(staging, `${M}/db/types.xml`)).toBe(STAGING[`${M}/db/types.xml`]);
    expect(await has(staging, `${M}/delete_groups.py`)).toBe(true);
    expect(await has(staging, `${M}/db/events.xml`)).toBe(false);
    expect(await has(staging, `${SYNC_DIR}/backups`)).toBe(false);
    expect(await has(staging, `${SYNC_DIR}/incoming`)).toBe(false);
  });

  it('stops before changing anything if a download fails', async () => {
    const plan = await preview();
    await rm(join(live, 'profiles', 'spacecat'), { recursive: true, force: true });
    await expect(apply(plan)).rejects.toBeInstanceOf(SyncError);
    expect(await read(staging, `${M}/init.c`)).toBe(STAGING[`${M}/init.c`]);
    expect(await has(staging, `${M}/delete_groups.py`)).toBe(true);
  });

  it('keeps only the newest backups', async () => {
    const made = [];
    for (let i = 0; i < 4; i++) {
      await writeFile(join(live, 'mpmissions', MISSION, 'init.c'), `void main() { /* rev ${i} */ }`);
      _resetCache();
      const plan = await preview();
      const at = Date.UTC(2027, 0, 2, 3, i, 0);
      made.push((await apply(plan, { now: () => at, keepBackups: 2 })).id);
    }
    const kept = await readdir(join(staging, SYNC_DIR, 'backups'));
    expect(kept.sort()).toEqual(made.slice(2));
    expect(made[3]).toBe('2027-01-02T03-03-00-000Z');
  });
});

describe('world persistence', () => {
  it('is only part of a sync when asked for', async () => {
    const without = lines(await preview());
    expect(without.some((l) => /storage_1|ATM/.test(l))).toBe(false);

    const plan = await preview({ includePersistence: true });
    expect(lines(plan)).toEqual(expect.arrayContaining([
      'change mission/storage_1/data/dynamic_000.bin',
      'add profiles/ExpansionMod/ATM/player1.json',
      'delete profiles/ExpansionMod/ATM/tester.json',
    ]));
    expect(plan.warnings.map((w) => w.code)).toContain('persistence_live');

    await apply(plan);
    expect(await read(staging, `${M}/storage_1/data/dynamic_000.bin`)).toBe('LIVE-WORLD');
    expect(await read(staging, 'profiles/ExpansionMod/ATM/player1.json')).toBe('{"MoneyDeposited":5000}');
    expect(await has(staging, 'profiles/ExpansionMod/ATM/tester.json')).toBe(false);
  });

  it('is refused while the game server here is running', async () => {
    const plan = await preview({ includePersistence: true, isServerRunning: async () => true });
    expect(plan.blocked).toMatchObject({ code: 'server_running' });
    await expect(apply(plan)).rejects.toMatchObject({ reason: 'server_running' });
    expect(await read(staging, `${M}/storage_1/data/dynamic_000.bin`)).toBe('STAGING-WORLD');
  });

  it('is refused if the server came up between preview and apply', async () => {
    const plan = await preview({ includePersistence: true });
    await expect(apply(plan, { isServerRunning: async () => true })).rejects.toMatchObject({ reason: 'server_running' });
  });

  it('needs the operator\'s word when the server state cannot be read', async () => {
    const unknown = async () => null;
    const plan = await preview({ includePersistence: true, isServerRunning: unknown });
    expect(plan.blocked).toBeNull();
    expect(plan.warnings.find((w) => w.code === 'server_state_unknown')).toMatchObject({ needsConfirm: true });
    await expect(apply(plan, { isServerRunning: unknown })).rejects.toMatchObject({ reason: 'confirm_stopped' });
    const report = await apply(plan, { isServerRunning: unknown, confirmStopped: true });
    expect(report.failed).toEqual([]);
  });

  it('accepts a world file that changed during the copy, and says so', async () => {
    const plan = await preview({ includePersistence: true });
    await writeFile(join(live, 'mpmissions', MISSION, 'storage_1', 'data', 'dynamic_000.bin'), 'LIVE-WORLD-LATER');
    const report = await apply(plan);
    expect(report.driftedCount).toBe(1);
    expect(await read(staging, `${M}/storage_1/data/dynamic_000.bin`)).toBe('LIVE-WORLD-LATER');
  });
});

describe('sync manager', () => {
  it('holds one plan per profile and expires them', () => {
    let t = 1000;
    const mgr = createSyncManager({ now: () => t });
    mgr.remember('p1', { id: 'a', createdAt: t });
    mgr.remember('p1', { id: 'b', createdAt: t });
    expect(mgr.take('a')).toBeNull();
    expect(mgr.take('b')).toMatchObject({ profileId: 'p1' });
    t += 31 * 60 * 1000;
    expect(mgr.take('b')).toBeNull();
  });

  it('runs one apply at a time and reports how it ended', async () => {
    const mgr = createSyncManager();
    let release;
    const gate = new Promise((r) => { release = r; });
    const job = mgr.start('p1', 'plan', async (onProgress) => {
      onProgress({ phase: 'downloading', filesDone: 1, filesTotal: 2 });
      await gate;
      return { added: 2 };
    });
    expect(job.state).toBe('running');
    expect(() => mgr.start('p1', 'other', async () => ({}))).toThrow(SyncError);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(mgr.status('p1')).toMatchObject({ state: 'done', report: { added: 2 } });
    expect(mgr.status('p2')).toBeNull();

    mgr.start('p1', 'plan2', async () => { throw new SyncError('source_changed', 'moved on', { paths: ['mission/init.c'] }); });
    await new Promise((r) => setTimeout(r, 10));
    expect(mgr.status('p1')).toMatchObject({ state: 'failed', error: { reason: 'source_changed', paths: ['mission/init.c'] } });
  });
});
