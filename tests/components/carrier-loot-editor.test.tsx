import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import example from '../fixtures/carrier-loot.example.json';

// @ts-expect-error - test-only global flag not in the ambient types
global.IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout engine; the room plot only needs these to exist.
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = (globalThis as any).ResizeObserver ?? ResizeObserverStub;
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? (() => {});

const apiFetch = vi.fn();
vi.mock('@/utils/api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

vi.mock('@/contexts/CatalogContext', () => ({
  useCatalog: () => ({
    catalogByName: new Map(),
    connected: false,
    displayNameFor: () => undefined,
    getTypeDetail: async () => null,
  }),
  useCompatibleAttachments: () => null,
  useMagazines: () => null,
  useItemCapabilities: () => ({ acceptsAttachments: null, holdsCargo: null }),
  useAttachmentSlots: () => null,
}));

import { CarrierLootEditor } from '../../src/components/deerisle/CarrierLootEditor';

const json = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

async function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<CarrierLootEditor selectedProfileId="p1" typeOptions={['M4A1', 'AKM']} />);
  });
  // Let the load promise chain settle.
  await act(async () => { await Promise.resolve(); });
  return { container, cleanup: () => { root.unmount(); document.body.removeChild(container); } };
}

const button = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement | undefined;

const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => { (el as HTMLElement).click(); });
};

const puts = () => apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'PUT');

beforeEach(() => {
  apiFetch.mockReset();
  window.location.hash = '';
});

describe('CarrierLootEditor', () => {
  it('loads the config for the selected profile and reports it active', async () => {
    apiFetch.mockResolvedValue(json(200, example));
    const { container, cleanup } = await mount();

    expect(apiFetch).toHaveBeenCalledWith('/api/deerisle/carrier-loot', { profileId: 'p1' });
    expect(container.textContent).toContain('Active');
    expect(container.textContent).toContain('Nothing to report.');
    // Untouched, so there is nothing to save.
    expect(button(container, 'Save')!.disabled).toBe(true);
    cleanup();
  });

  it('saves the file with only the one change that was made', async () => {
    apiFetch.mockImplementation(async (_path: string, opts?: RequestInit) =>
      opts?.method === 'PUT' ? json(200, { ok: true }) : json(200, example));
    const { container, cleanup } = await mount();

    const enabled = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await click(enabled);
    expect(container.textContent).toContain('Switched off');
    expect(button(container, 'Save')!.disabled).toBe(false);
    await click(button(container, 'Save'));

    const [path, opts] = puts()[0];
    expect(path).toBe('/api/deerisle/carrier-loot');
    expect(opts.profileId).toBe('p1');
    expect(JSON.parse(opts.body)).toEqual({ ...example, enabled: false });
    // Saved, so clean again.
    expect(button(container, 'Save')!.disabled).toBe(true);
    cleanup();
  });

  it('offers to create the file when the server has none, starting from the inert default', async () => {
    apiFetch.mockImplementation(async (_path: string, opts?: RequestInit) =>
      opts?.method === 'PUT' ? json(200, { ok: true }) : json(404, { error: 'carrier_loot.json not found' }));
    const { container, cleanup } = await mount();

    expect(container.textContent).toContain('Switched off');
    expect(container.textContent).toContain('There is no');
    await click(button(container, 'Create file'));

    expect(JSON.parse(puts()[0][1].body)).toEqual({
      config_version: 1, enabled: 0, log_verbose: 0, rare_fill_chance: 0.5, common_fill_chance: 0.75,
      gun_spawn_points: [], item_spawn_points: [], guns: [], items: [],
    });
    cleanup();
  });

  // A file that is there but broken must not be mistaken for "no file" and overwritten.
  it('refuses to edit over a file that does not parse until told to', async () => {
    apiFetch.mockResolvedValue(json(422, { error: 'carrier_loot.json does not parse: Unexpected token', corrupt: true }));
    const { container, cleanup } = await mount();

    expect(container.textContent).toContain('is not valid JSON');
    expect(container.textContent).toContain('Unexpected token');
    expect(button(container, 'Save')!.disabled).toBe(true);
    expect(button(container, 'Simulate')!.disabled).toBe(true);

    await click(button(container, 'Start from an empty config'));
    expect(button(container, 'Create file')!.disabled).toBe(false);
    expect(puts()).toHaveLength(0);
    cleanup();
  });

  it('shows a save error from the server and stays dirty', async () => {
    apiFetch.mockImplementation(async (_path: string, opts?: RequestInit) =>
      opts?.method === 'PUT' ? json(400, { error: 'Invalid carrier loot config: guns must be a list' }) : json(200, example));
    const { container, cleanup } = await mount();

    await click(container.querySelector('input[type="checkbox"]'));
    await click(button(container, 'Save'));

    expect(container.textContent).toContain('guns must be a list');
    expect(button(container, 'Save')!.disabled).toBe(false);
    cleanup();
  });

  it('counts problems on the tab they belong to and jumps to the row', async () => {
    const broken = {
      ...example,
      gun_spawn_points: [...example.gun_spawn_points, { position: [1, 15, 1], orientation: [0, 0, 0], tier: 'epic' }],
    };
    apiFetch.mockResolvedValue(json(200, broken));
    const { container, cleanup } = await mount();

    expect(container.querySelector('[data-testid="carrier-tab-issues-guns"]')!.textContent).toBe('1');
    expect(container.querySelector('[data-testid="carrier-tab-issues-items"]')).toBeNull();
    expect(container.textContent).toContain("gun point #10 has unknown tier 'epic'");

    await click(button(container, 'Show'));
    // Now on the Guns tab, with the bad row marked and selected.
    expect(window.location.hash).toContain('tab=guns');
    expect(container.querySelectorAll('[data-testid="carrier-issue-dot"]')).toHaveLength(1);
    expect(container.querySelector('tr.bg-primary-50')!.textContent).toContain('10');
    cleanup();
  });

  it('keeps a pin on its point when an earlier point is deleted', async () => {
    const pinned = {
      ...example,
      guns: [{ type: 'ddu_M249', spawn_index: 3 }, ...example.guns.slice(1)],
    };
    apiFetch.mockImplementation(async (_path: string, opts?: RequestInit) =>
      opts?.method === 'PUT' ? json(200, { ok: true }) : json(200, pinned));
    window.location.hash = '#/addons/deerisle/carrier-loot?tab=guns';
    const { container, cleanup } = await mount();

    // Delete gun point #1; nothing is pinned to it, so there is no confirmation.
    await click(container.querySelector('button[aria-label="Delete point"]'));
    await click(button(container, 'Save'));

    const body = JSON.parse(puts()[0][1].body);
    expect(body.gun_spawn_points).toHaveLength(8);
    expect(body.guns[0]).toEqual({ type: 'ddu_M249', spawn_index: 2 });
    cleanup();
  });
});
