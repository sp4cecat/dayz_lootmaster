import { describe, it, expect } from 'vitest';
import {
  buildPlan, canPruneDir, classify, compileExcludes, isSafeRelPath, normalizeExcludes,
} from '../../server/sync-rules.js';

describe('classify: mission root', () => {
  it('takes ordinary mission files', () => {
    for (const p of ['init.c', 'cfggameplay.json', 'db/types.xml', 'expansion/traders/Fish.map', 'env/zombie_territories.xml', 'areaflags.map']) {
      expect(classify('mission', p)).toEqual({ category: 'mission' });
    }
  });

  it('treats the storage folder as persistence, but its archive as an archive', () => {
    expect(classify('mission', 'storage_1/data/dynamic_000.bin')).toEqual({ category: 'persistence' });
    expect(classify('mission', 'storage_0/players.db')).toEqual({ category: 'persistence' });
    expect(classify('mission', 'storage_1.zip')).toEqual({ skip: 'archive' });
  });

  it('skips version control, editors and Lootmaster working folders', () => {
    expect(classify('mission', '.git/config')).toEqual({ skip: 'tooling' });
    expect(classify('mission', '.gitignore')).toEqual({ skip: 'tooling' });
    expect(classify('mission', '.idea/workspace.xml')).toEqual({ skip: 'tooling' });
    expect(classify('mission', '.lootmaster/loadouts.json')).toEqual({ skip: 'tooling' });
    expect(classify('mission', 'db/types/mymod/.lootmaster-backups/types.xml.2026.bak')).toEqual({ skip: 'tooling' });
  });

  it('skips backups, archives and the atomic-write temp files', () => {
    expect(classify('mission', 'empty.deerisle.rar')).toEqual({ skip: 'archive' });
    expect(classify('mission', 'cfgspawnabletypes.xml.bak')).toEqual({ skip: 'backup' });
    expect(classify('mission', 'db/.types.xml.tmp-4242-0f0e')).toEqual({ skip: 'backup' });
  });
});

describe('classify: profiles root', () => {
  it('takes mod settings', () => {
    for (const p of [
      'ExpansionMod/Settings/AirdropSettings.json', 'ExpansionMod/Market/Ammo.json',
      'ExpansionMod/Quests/Quests/Quest_1.json', 'ExpansionMod/AI/FSM/Master.c',
      'Deerisle/SecurityDoorConfig.json', 'spacecat/carrier_loot/carrier_loot.json',
      'Zenarchist/Utilities/ZenUtilitiesConfig.json', 'DZR/dzr_rags_by_hand/CfgActionTime.txt',
    ]) {
      expect(classify('profiles', p)).toEqual({ category: 'settings' });
    }
  });

  it('never takes a server\'s identity', () => {
    expect(classify('profiles', 'gamelabs.cfg')).toEqual({ skip: 'identity' });
    expect(classify('profiles', 'gamelabs_metrics.json')).toEqual({ skip: 'identity' });
    expect(classify('profiles', 'BattlEye/BEServer_x64.cfg')).toEqual({ skip: 'identity' });
    expect(classify('profiles', 'battleye/bans.txt')).toEqual({ skip: 'identity' });
    expect(classify('profiles', '@GameLabsStorage/presets/example.json')).toEqual({ skip: 'identity' });
  });

  it('leaves admin permissions and the game\'s own state alone', () => {
    expect(classify('profiles', 'PermissionsFramework/Roles/admin.txt')).toEqual({ skip: 'admin' });
    expect(classify('profiles', 'CommunityOnlineTools/Weather.json')).toEqual({ skip: 'admin' });
    expect(classify('profiles', 'Users/Server/Server.core.xml')).toEqual({ skip: 'server-state' });
    expect(classify('profiles', 'DataCache/cache_lock')).toEqual({ skip: 'server-state' });
  });

  it('skips logs by extension and by folder', () => {
    expect(classify('profiles', 'DayZServer_x64_2027-01-02_02-52-47.RPT')).toEqual({ skip: 'log' });
    expect(classify('profiles', 'DayZServer_x64_2027-01-02_02-52-47.ADM')).toEqual({ skip: 'log' });
    expect(classify('profiles', 'script_2027-01-02.log')).toEqual({ skip: 'log' });
    expect(classify('profiles', '@Logging/GameLabsCore.log.10')).toEqual({ skip: 'log' });
    expect(classify('profiles', 'ExpansionMod/Logs/ExpLog_1.json')).toEqual({ skip: 'log' });
    expect(classify('profiles', 'EventManagerLog/today.json')).toEqual({ skip: 'log' });
    expect(classify('profiles', 'Deerisle/AreaTriggerEvents.log')).toEqual({ skip: 'log' });
  });

  it('does not mistake a folder that merely ends in "log" for a log folder', () => {
    expect(classify('profiles', 'SomeMod/Catalog/items.json')).toEqual({ category: 'settings' });
    expect(classify('profiles', 'Dialog/lines.json')).toEqual({ category: 'settings' });
  });

  it('only takes loose top-level files that look like configuration', () => {
    expect(classify('profiles', 'cf_findfile_dz130_test')).toEqual({ skip: 'other' });
    expect(classify('profiles', 'ServerSettings.json')).toEqual({ category: 'settings' });
  });

  it('separates player and world state from settings', () => {
    for (const p of [
      'ExpansionMod/ATM/abc=.json', 'ExpansionMod/Groups/0.bin', 'ExpansionMod/Hardline/PlayerData/abc=.bin',
      'ExpansionMod/Quests/PlayerData/abc=.bin', 'ExpansionMod/Quests/PersistentServerData.json',
      'spacecat/altguard/ledger.json', 'spacecat/phoenix/scans/phoenix_2026-12-27_19-37.json',
      'Deerisle/halloffame.json', 'Zenarchist/ServerGUI/ZenPollRecordsDB.json',
    ]) {
      expect(classify('profiles', p)).toEqual({ category: 'persistence' });
    }
    // The config beside the data stays a setting.
    expect(classify('profiles', 'spacecat/altguard/altguard.json')).toEqual({ category: 'settings' });
    expect(classify('profiles', 'spacecat/phoenix/phoenix.json')).toEqual({ category: 'settings' });
  });
});

describe('canPruneDir', () => {
  it('prunes folders nothing in scope can come from', () => {
    expect(canPruneDir('mission', '.git')).toBe(true);
    expect(canPruneDir('profiles', 'BattlEye')).toBe(true);
    expect(canPruneDir('profiles', 'ExpansionMod/Logs')).toBe(true);
    expect(canPruneDir('mission', 'db')).toBe(false);
    expect(canPruneDir('profiles', 'ExpansionMod/Quests')).toBe(false);
  });

  it('prunes persistence folders only when persistence is not wanted', () => {
    expect(canPruneDir('mission', 'storage_1')).toBe(true);
    expect(canPruneDir('mission', 'storage_1', { includePersistence: true })).toBe(false);
    expect(canPruneDir('profiles', 'ExpansionMod/ATM')).toBe(true);
    expect(canPruneDir('profiles', 'ExpansionMod/ATM', { includePersistence: true })).toBe(false);
  });
});

describe('isSafeRelPath', () => {
  it('accepts plain relative paths', () => {
    expect(isSafeRelPath('db/types.xml')).toBe(true);
    expect(isSafeRelPath('ExpansionMod/ATM/__kw1ZSL6vs6=.json')).toBe(true);
    expect(isSafeRelPath('mapgrouppos - Backup.xml')).toBe(true);
  });

  it('refuses traversal, absolute paths and Windows trickery', () => {
    for (const p of ['', '../x', 'a/../../x', '/etc/passwd', 'a//b', 'a\\b', 'C:/x', 'a/b:stream', 'a/./b', 'trailing./x', 'x ', 'a/b?.json']) {
      expect(isSafeRelPath(p)).toBe(false);
    }
    expect(isSafeRelPath(null)).toBe(false);
  });
});

describe('compileExcludes', () => {
  it('matches a single file, case-insensitively', () => {
    const ex = compileExcludes(['mission/init.c']);
    expect(ex('mission', 'init.c')).toBe(true);
    expect(ex('mission', 'Init.C')).toBe(true);
    expect(ex('mission', 'db/init.c')).toBe(false);
    expect(ex('profiles', 'init.c')).toBe(false);
  });

  it('matches a folder given with a trailing slash or a double star', () => {
    for (const pattern of ['profiles/Zenarchist/', 'profiles/Zenarchist/**']) {
      const ex = compileExcludes([pattern]);
      expect(ex('profiles', 'Zenarchist/ZenRaidAlarmConfig.json')).toBe(true);
      expect(ex('profiles', 'Zenarchist/Core/ZenCoreConfig.json')).toBe(true);
      expect(ex('profiles', 'ZenarchistX/a.json')).toBe(false);
    }
  });

  it('matches a bare name anywhere, and keeps a single star inside one folder', () => {
    const ex = compileExcludes(['*.py', 'mission/custom_spawns/*.json']);
    expect(ex('mission', 'generate_cetool.py')).toBe(true);
    expect(ex('mission', 'tools/deep/x.py')).toBe(true);
    expect(ex('mission', 'custom_spawns/a.json')).toBe(true);
    expect(ex('mission', 'custom_spawns/sub/a.json')).toBe(false);
  });

  it('lets a double star stand for no folder at all', () => {
    const ex = compileExcludes(['profiles/**/Discord*.json']);
    expect(ex('profiles', 'DiscordHooks.json')).toBe(true);
    expect(ex('profiles', 'a/b/DiscordHooks.json')).toBe(true);
  });

  it('ignores blanks and comments, and treats regex characters literally', () => {
    const ex = compileExcludes(['', '   ', '# a note', 'mission/a+b (1).xml']);
    expect(ex('mission', 'a+b (1).xml')).toBe(true);
    expect(ex('mission', 'aab (1).xml')).toBe(false);
    expect(compileExcludes([])('mission', 'init.c')).toBe(false);
  });

  it('normalizes a stored list', () => {
    expect(normalizeExcludes([' mission/init.c ', 'MISSION/INIT.C', '', null, 'x'.repeat(400)])).toEqual(['mission/init.c']);
    expect(normalizeExcludes('nope')).toEqual([]);
  });
});

const f = (root, path, sha256, size = 10) => ({ root, path, sha256, size, mtimeMs: 1 });

describe('buildPlan', () => {
  it('adds, changes and deletes to make the destination match', () => {
    const { entries, summary } = buildPlan({
      remote: [f('mission', 'init.c', 'A'), f('mission', 'db/types.xml', 'B'), f('profiles', 'Mod/new.json', 'C', 30)],
      local: [f('mission', 'init.c', 'X'), f('mission', 'db/types.xml', 'B'), f('mission', 'old.py', 'D', 7)],
    });
    expect(entries.map((e) => `${e.action} ${e.root}/${e.path}`)).toEqual([
      'delete mission/old.py', 'change mission/init.c', 'add profiles/Mod/new.json',
    ]);
    expect(summary).toMatchObject({ add: 1, change: 1, delete: 1, unchanged: 1, downloadBytes: 40, deleteBytes: 7 });
    expect(summary.byCategory.mission).toEqual({ add: 0, change: 1, delete: 1, unchanged: 1 });
    expect(summary.byCategory.settings).toEqual({ add: 1, change: 0, delete: 0, unchanged: 0 });
  });

  it('matches paths case-insensitively and keeps the destination\'s spelling', () => {
    const { entries, summary } = buildPlan({
      remote: [f('mission', 'DB/Types.xml', 'A'), f('mission', 'Init.c', 'SAME')],
      local: [f('mission', 'db/types.xml', 'B'), f('mission', 'init.c', 'SAME')],
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'change', path: 'db/types.xml', remotePath: 'DB/Types.xml' });
    expect(summary.unchanged).toBe(1);
  });

  it('leaves persistence out unless asked, on both sides', () => {
    const remote = [f('mission', 'storage_1/data/a.bin', 'A'), f('profiles', 'ExpansionMod/ATM/p.json', 'B')];
    const local = [f('mission', 'storage_1/data/z.bin', 'Z')];
    expect(buildPlan({ remote, local }).entries).toEqual([]);
    const withIt = buildPlan({ remote, local, includePersistence: true });
    expect(withIt.entries.map((e) => `${e.action} ${e.path}`).sort()).toEqual([
      'add ExpansionMod/ATM/p.json', 'add storage_1/data/a.bin', 'delete storage_1/data/z.bin',
    ]);
    expect(withIt.entries.every((e) => e.category === 'persistence')).toBe(true);
  });

  it('drops anything a source should never have listed', () => {
    const { entries } = buildPlan({
      remote: [
        f('profiles', 'gamelabs.cfg', 'A'), f('profiles', 'BattlEye/BEServer_x64.cfg', 'B'),
        f('mission', '../../evil.c', 'C'), f('elsewhere', 'x.json', 'D'), f('mission', 'ok.xml', 'E'),
      ],
      local: [],
    });
    expect(entries.map((e) => e.path)).toEqual(['ok.xml']);
  });

  it('never deletes or overwrites an excluded file', () => {
    const { entries, summary } = buildPlan({
      remote: [f('mission', 'init.c', 'LIVE')],
      local: [f('mission', 'init.c', 'STAGING'), f('mission', 'test_harness.c', 'T')],
      isExcluded: compileExcludes(['mission/init.c', 'mission/test_harness.c']),
    });
    expect(entries).toEqual([]);
    expect(summary.excluded).toBe(3);
  });

  it('leaves held files alone rather than treating them as absent', () => {
    const { entries, summary } = buildPlan({
      remote: [],
      local: [f('mission', 'locked.xml', 'L'), f('mission', 'gone.xml', 'G')],
      isHeld: (root, path) => path === 'locked.xml',
    });
    expect(entries.map((e) => `${e.action} ${e.path}`)).toEqual(['delete gone.xml']);
    expect(summary.held).toBe(1);
  });
});
