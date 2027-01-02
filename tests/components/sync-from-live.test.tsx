import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

// @ts-expect-error - test-only global flag not in the ambient types
global.IS_REACT_ACT_ENVIRONMENT = true;

const apiFetch = vi.fn();
vi.mock('@/utils/api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import SyncFromLiveView from '../../src/components/SyncFromLiveView';

const json = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const CONFIG = {
  export: { enabled: false },
  source: { baseUrl: 'http://100.64.0.10:4317', tokenSet: true },
  link: { remoteProfileId: 'live-1', remoteProfileName: 'Outland DI6', excludes: ['mission/init.c'] },
  skipReasons: {},
  lastSync: null,
};

const PLAN = {
  id: 'plan-1',
  createdAt: 1,
  source: { baseUrl: 'http://100.64.0.10:4317', profile: { id: 'live-1', name: 'Outland DI6', missionName: 'empty.deerisle' } },
  includePersistence: false,
  serverRunning: false,
  blocked: null,
  warnings: [{ code: 'webhooks', message: '1 incoming file(s) contain a Discord webhook.', paths: ['profiles/Zenarchist/ZenRaidAlarmConfig.json'] }],
  summary: { add: 1, change: 1, delete: 1, unchanged: 300, downloadBytes: 4096, deleteBytes: 10, excluded: 2, held: 0, byCategory: {} },
  entries: [
    { action: 'delete', root: 'mission', path: 'delete_groups.py', category: 'mission', localSize: 10 },
    { action: 'change', root: 'mission', path: 'db/types.xml', category: 'mission', size: 2048, localSize: 1024 },
    { action: 'add', root: 'profiles', path: 'Zenarchist/ZenRaidAlarmConfig.json', category: 'settings', size: 2048 },
  ],
};

const REPORT = {
  id: 'r1', at: 2, editorId: 'tester', source: PLAN.source, includePersistence: false,
  added: 1, changed: 1, deleted: 1, backedUp: 2, failed: [], driftedCount: 0,
  backupDir: 'C:\\server\\.lootmaster-sync\\backups\\r1',
};

/** Route the mocked apiFetch by path; `routes` may return a Response or a function of the request. */
function serve(routes: Record<string, any>) {
  apiFetch.mockImplementation(async (path: string, opts: any = {}) => {
    const key = `${opts.method || 'GET'} ${path}`;
    const hit = routes[key];
    if (!hit) throw new Error(`unexpected request: ${key}`);
    return typeof hit === 'function' ? hit(opts) : hit;
  });
}

const baseRoutes = (over: Record<string, any> = {}) => ({
  'GET /api/sync/config': json(200, CONFIG),
  'GET /api/sync/remote-profiles': json(200, { ok: true, profiles: [{ id: 'live-1', name: 'Outland DI6', missionName: 'empty.deerisle' }] }),
  'GET /api/sync/status': json(200, { job: null, lastSync: null }),
  ...over,
});

async function settle() {
  // The load is a chain of several awaited requests. Waiting a macrotask inside one
  // act() lets the whole chain resolve with every state update still in scope.
  for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

async function mount(onApplied = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<SyncFromLiveView onClose={() => {}} selectedProfileId="p1" profileName="DI6_4_Dev" onApplied={onApplied} isPanel />);
  });
  await settle();
  return { container, onApplied, cleanup: () => { act(() => root.unmount()); document.body.removeChild(container); } };
}

const button = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement | undefined;

const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
};

const calls = (method: string, path: string) =>
  apiFetch.mock.calls.filter(([p, o]) => p === path && (o?.method || 'GET') === method);

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SyncFromLiveView', () => {
  it('loads the saved connection and link for the selected profile', async () => {
    serve(baseRoutes());
    const { container, cleanup } = await mount();

    expect(apiFetch).toHaveBeenCalledWith('/api/sync/config', { profileId: 'p1' });
    expect((container.querySelector('input[placeholder^="http://"]') as HTMLInputElement).value).toBe('http://100.64.0.10:4317');
    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('live-1');
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('mission/init.c');
    expect(container.textContent).toContain('Connected. 1 profile on the source server.');
    // The saved token is never sent back to the browser, so the field stays empty.
    expect((container.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    expect(button(container, 'Preview')!.disabled).toBe(false);
    cleanup();
  });

  it('will not preview until a source profile is linked', async () => {
    serve(baseRoutes({ 'GET /api/sync/config': json(200, { ...CONFIG, source: null, link: null }) }));
    const { container, cleanup } = await mount();
    expect(button(container, 'Preview')!.disabled).toBe(true);
    expect(container.textContent).toContain('choose the profile to mirror first');
    cleanup();
  });

  it('shows what a sync would do, with its warnings, before anything is applied', async () => {
    serve(baseRoutes({ 'POST /api/sync/preview': json(200, PLAN) }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Preview'));

    expect(JSON.parse(calls('POST', '/api/sync/preview')[0][1].body)).toEqual({ includePersistence: false });
    const rows = Array.from(container.querySelectorAll('tbody tr')).map((r) => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Delete');
    expect(rows[0]).toContain('mission/delete_groups.py');
    expect(rows[1]).toContain('Replace');
    expect(container.textContent).toContain('Discord webhook');
    expect(container.textContent).toContain('profiles/Zenarchist/ZenRaidAlarmConfig.json');
    expect(container.textContent).toContain('300 unchanged');
    expect(container.textContent).toContain('2 excluded');
    expect(calls('POST', '/api/sync/apply')).toHaveLength(0);

    // The filter narrows the list without changing the counts.
    await click(button(container, 'Delete 1'));
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    cleanup();
  });

  it('asks for persistence only when the box is ticked', async () => {
    serve(baseRoutes({ 'POST /api/sync/preview': json(200, { ...PLAN, includePersistence: true }) }));
    const { container, cleanup } = await mount();
    await click(container.querySelector('input[type="checkbox"]'));
    await click(button(container, 'Preview'));
    expect(JSON.parse(calls('POST', '/api/sync/preview')[0][1].body)).toEqual({ includePersistence: true });
    cleanup();
  });

  it('will not apply a blocked plan', async () => {
    serve(baseRoutes({
      'POST /api/sync/preview': json(200, { ...PLAN, blocked: { code: 'server_running', message: 'The game server here is running.' } }),
    }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Preview'));
    expect(container.textContent).toContain('This sync cannot be applied');
    expect(button(container, 'Apply sync')!.disabled).toBe(true);
    cleanup();
  });

  it('needs the operator\'s tick when the server state is unknown', async () => {
    serve(baseRoutes({
      'POST /api/sync/preview': json(200, {
        ...PLAN, includePersistence: true, serverRunning: null,
        warnings: [{ code: 'server_state_unknown', needsConfirm: true, message: 'Could not tell whether the game server here is running.' }],
      }),
      'POST /api/sync/apply': json(202, { job: { id: 'j1', state: 'running', progress: { phase: 'starting', filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0 } } }),
    }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Preview'));
    expect(button(container, 'Apply sync')!.disabled).toBe(true);

    const tick = Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.includes('The game server here is stopped'))!.querySelector('input');
    await click(tick);
    expect(button(container, 'Apply sync')!.disabled).toBe(false);
    await click(button(container, 'Apply sync'));
    expect(JSON.parse(calls('POST', '/api/sync/apply')[0][1].body)).toEqual({ planId: 'plan-1', confirmStopped: true });
    cleanup();
  });

  it('applies the previewed plan, follows it to the end, and reloads the editors', async () => {
    let polls = 0;
    let applied = false;
    serve(baseRoutes({
      'POST /api/sync/preview': json(200, PLAN),
      'POST /api/sync/apply': () => {
        applied = true;
        return json(202, { job: { id: 'j1', state: 'running', progress: { phase: 'downloading', filesDone: 0, filesTotal: 2, bytesDone: 0, bytesTotal: 4096 } } });
      },
      'GET /api/sync/status': () => {
        if (!applied) return json(200, { job: null, lastSync: null });
        polls++;
        return json(200, polls < 3
          ? { job: { id: 'j1', state: 'running', progress: { phase: 'downloading', filesDone: 1, filesTotal: 2, bytesDone: 2048, bytesTotal: 4096 } } }
          : { job: { id: 'j1', state: 'done', progress: { phase: 'done', filesDone: 3, filesTotal: 3, bytesDone: 4096, bytesTotal: 4096 }, report: REPORT, error: null } });
      },
    }));
    const { container, onApplied, cleanup } = await mount();
    await click(button(container, 'Preview'));
    // Only the poll interval is faked; React and the mocked requests run on real microtasks.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await click(button(container, 'Apply sync'));

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(JSON.parse(calls('POST', '/api/sync/apply')[0][1].body)).toEqual({ planId: 'plan-1', confirmStopped: false });
    expect(container.textContent).toContain('Downloading from the source');
    expect(onApplied).not.toHaveBeenCalled();

    for (let i = 0; i < 3; i++) {
      await act(async () => { vi.advanceTimersByTime(1000); });
      await settle();
    }
    expect(container.textContent).toContain('Synced: 1 added, 1 replaced, 1 deleted.');
    expect(container.textContent).toContain(REPORT.backupDir);
    expect(onApplied).toHaveBeenCalledTimes(1);
    // The plan is spent: it is gone from the screen and cannot be applied twice.
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0);
    cleanup();
  });

  it('does nothing if the operator declines the confirmation', async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    serve(baseRoutes({ 'POST /api/sync/preview': json(200, PLAN) }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Preview'));
    await click(button(container, 'Apply sync'));
    expect(calls('POST', '/api/sync/apply')).toHaveLength(0);
    cleanup();
  });

  it('shows why a preview failed', async () => {
    serve(baseRoutes({
      'POST /api/sync/preview': json(502, { error: 'Could not reach the source server at http://100.64.0.10:4317 (ECONNREFUSED).', reason: 'unreachable' }),
    }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Preview'));
    expect(container.textContent).toContain('Could not reach the source server');
    expect(button(container, 'Apply sync')).toBeUndefined();
    cleanup();
  });

  it('shows a freshly generated export token once', async () => {
    serve(baseRoutes({
      'POST /api/sync/export-token': json(200, { token: 'tok-abc-123' }),
    }));
    const { container, cleanup } = await mount();
    await click(button(container, 'Generate token'));
    expect(container.textContent).toContain('tok-abc-123');
    expect(container.textContent).toContain('It is not shown again');
    cleanup();
  });
});
