import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

// @ts-expect-error - test-only global flag not in the ambient types
global.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Map Tools → Item finder, driven through the real ItemFinderView: the search bar,
 * the marker layer, the right rail and the confirmation. Only the network and the
 * catalog are stubbed, so what is under test is the selection model and the one
 * thing that must never be wrong — that a destructive action reaches the server
 * only after it was confirmed, with the right targets.
 *
 * The CF Tools hooks are stubbed to THROW: the screen has to work on a server with
 * no CF Tools binding, and the surest way to keep it that way is for any use of
 * them to fail every test here.
 *
 * Same deliberately NON-SQUARE viewport as live-map-context-menu.test.tsx: at
 * 900x600 the map square sits 150px in from the left, which is what catches a
 * marker placed in viewport space instead of overlay space.
 */
const BOX_W = 900;
const BOX_H = 600;
// dayzoffline.chernarusplus in MAP_REGISTRY -> worldSize 15360.
const WORLD = 15360;

const SESSION = 'mission-42';
const ALICE_STEAM = '76500000000000001';
const AT = Date.now();

type Row = Record<string, unknown>;

function found(iid: number, over: Row = {}): Row {
  return {
    id: `${SESSION}:${iid}`,
    iid,
    cls: 'M4A1',
    displayName: 'M4-A1',
    pos: [7680, 10, 7680],
    where: 'ground',
    rootKind: 'self',
    rootCls: null,
    holderId: null,
    holderName: null,
    health01: 0.82,
    healthLevel: 1,
    damageState: 'worn',
    quantity: null,
    quantityMax: null,
    lifetime: 3600,
    lifetimeMax: 14400,
    expiresAt: AT + 3_600_000,
    origin: 'ce',
    bornAt: AT - (2 * 3600 + 4 * 60) * 1000,
    lifetimeRefreshedAgo: null,
    fresh: true,
    ...over,
  };
}

/**
 *  1, 2  two M4A1s in one half-metre cell at the centre of the map — one marker;
 *  3     an M4A1 inside a barrel;
 *  4     an AKM in Alice's inventory, drawn where she stands;
 *  5     a lone M4A1 on the ground, loaded from persistence.
 *
 * None of them carries the attachment / cargo fields, which is what a backend or
 * mod from before those existed sends — so every test over ITEMS is also a test
 * that the screen copes without them.
 */
const ITEMS: Row[] = [
  found(1),
  found(2, { pos: [7680.1, 10, 7680.2] }),
  found(3, { pos: [3840, 0, 3840], where: 'cargo', rootKind: 'container', rootCls: 'Barrel_Green' }),
  found(4, {
    cls: 'AKM', displayName: 'KA-M', pos: [11520, 0, 11520],
    where: 'cargo', rootKind: 'player', rootCls: 'SurvivorM_Mirek',
    holderId: ALICE_STEAM, holderName: 'Alice', lifetime: null, expiresAt: null,
    origin: 'character', fresh: false,
  }),
  found(5, { pos: [1536, 0, 13824], origin: 'storage', lifetimeRefreshedAgo: 5400, fresh: false }),
];

const countOf = (items: Row[], cls: string) => items.filter(i => i.cls === cls).length;

const findBody = (items: Row[] = ITEMS, classes?: Row[]) => ({
  session: SESSION,
  at: AT,
  serverStartedAt: AT - 3 * 3600 * 1000,
  classes: classes ?? ['M4A1', 'AKM'].map(cls => ({
    cls, total: countOf(items, cls), shown: countOf(items, cls), truncated: false,
  })),
  items,
});

/** What the fake backend answers. Read lazily, so a test can swap them mid-flight. */
let findResponse: { status: number; body: unknown } = { status: 200, body: findBody() };
let actionResponse: { status: number; body: unknown } = { status: 200, body: {} };
/** Every request the finder made, in order. */
const calls: { path: string; method: string; body: any; headers: Record<string, string> }[] = [];
/** Every path anything on the screen asked for, the finder's or not. */
const requested: string[] = [];

const finds = () => calls.filter(c => c.path.startsWith('/api/items/find'));
const actions = () => calls.filter(c => c.path === '/api/items/action');

vi.mock('@/utils/api', () => ({
  apiFetch: vi.fn(async (
    path: string,
    options: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ) => {
    const reply = (r: { status: number; body: unknown }) => ({
      ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body,
    });
    requested.push(path);
    if (path.startsWith('/api/items/')) {
      calls.push({
        path,
        method: options.method ?? 'GET',
        body: options.body ? JSON.parse(options.body) : null,
        headers: options.headers ?? {},
      });
      return reply(path.startsWith('/api/items/find') ? findResponse : actionResponse);
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }),
  getApiBase: () => 'http://localhost:4317',
}));

// The finder needs the companion mod and nothing else. Reaching for CF Tools — its
// status, its snapshot or its actions — is a regression, so each hook fails loudly.
// (Hoisted with the mocks: a factory runs at import time, before this file's own
// top-level statements.)
const cfToolsUsed = vi.hoisted(() => (hook: string) => () => {
  throw new Error(`The item finder must not depend on CF Tools, but it called ${hook}.`);
});
vi.mock('@/hooks/useCfToolsStatus', () => ({
  useCfToolsStatus: cfToolsUsed('useCfToolsStatus'),
  default: cfToolsUsed('useCfToolsStatus'),
}));
vi.mock('@/hooks/useCfToolsActions', () => ({
  useCfToolsActions: cfToolsUsed('useCfToolsActions'),
  default: cfToolsUsed('useCfToolsActions'),
}));
vi.mock('@/hooks/useLiveSnapshot', () => ({
  useLiveSnapshot: cfToolsUsed('useLiveSnapshot'),
  default: cfToolsUsed('useLiveSnapshot'),
}));

/** Whether the companion mod is reporting. The finder is useless without it. */
let modConnected = true;
const CATALOG = new Map([
  ['M4A1', { displayName: 'M4-A1' }],
  ['AKM', { displayName: 'KA-M' }],
  ['Nail', { displayName: 'Nails' }],
  ['M4_OEBttstck', { displayName: 'M4-A1 OE Buttstock' }],
  ['ACOGOptic', { displayName: 'ACOG Scope' }],
  ['SeaChest', { displayName: 'Sea Chest' }],
  ['Rag', { displayName: 'Rags' }],
]);

vi.mock('@/contexts/CatalogContext', () => ({
  useCatalog: () => ({
    connected: modConnected,
    catalogByName: CATALOG,
    deployableNames: new Set<string>(),
    displayNameFor: (name?: string) => (name ? CATALOG.get(name)?.displayName : undefined),
  }),
}));

import ItemFinderView from '../../src/components/itemfinder/ItemFinderView';
import { ItemChipGrid } from '../../src/components/expansion/ItemChipGrid';
import { NAV_ITEMS } from '../../src/consts/navigation';
import { useHashRoute } from '../../src/hooks/useHashRoute';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {} unobserve() {} disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => BOX_W });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => BOX_H });
  Element.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: BOX_W, bottom: BOX_H, width: BOX_W, height: BOX_H,
    toJSON: () => ({}),
  });
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  // jsdom has no CSS.escape. react-aria reaches for it to find the item it
  // auto-focuses when a menu is opened by a virtual click (which is what a
  // dispatched click is) — the "Set condition" menu, here. Keys are plain digits.
  if (typeof (globalThis as { CSS?: { escape?: unknown } }).CSS?.escape !== 'function') {
    (globalThis as { CSS?: unknown }).CSS = { escape: (value: string) => value };
  }
});

beforeEach(() => {
  modConnected = true;
  findResponse = { status: 200, body: findBody() };
  actionResponse = { status: 200, body: {} };
  calls.length = 0;
  requested.length = 0;
});

/** Unmounted, not just detached: react-aria's popovers leave document listeners behind. */
const roots: { unmount: () => void }[] = [];

afterEach(() => {
  act(() => { roots.splice(0).forEach(r => r.unmount()); });
  document.body.innerHTML = '';
});

/**
 * `inventories` ticks "Include in Inventories" straight away, which is what nearly
 * every test wants: the fixture's stored and carried items are the interesting ones.
 */
async function render({ inventories = true }: { inventories?: boolean } = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <ItemFinderView
        onClose={() => {}}
        selectedProfileId="p1"
        missionName="dayzoffline.chernarusplus"
        isPanel={true}
      />,
    );
  });
  if (inventories) await click(inventoriesBox(container));
  return container;
}

function inventoriesBox(c: Element) {
  return c.querySelector('[data-testid="item-finder-inventories"] input[type="checkbox"]') as HTMLInputElement;
}

const viewport = (c: Element) => c.querySelector('[data-testid="item-finder-map"]') as HTMLElement;

/** jsdom has no PointerEvent constructor; React 19 listens for the native type name. */
function pointer(el: Element, type: string, clientX: number, clientY: number, shiftKey = false) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, shiftKey });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  Object.defineProperty(e, 'button', { value: 0 });
  el.dispatchEvent(e);
}

/** A press and release with no travel — the gesture that counts as a map click. */
async function clickMap(container: Element, x: number, y: number, shiftKey = false) {
  const el = viewport(container);
  await act(async () => {
    pointer(el, 'pointerdown', x, y, shiftKey);
    pointer(el, 'pointerup', x, y, shiftKey);
  });
}

/**
 * A full click on a marker: the pointer events as well as the click, because a
 * marker that forgot to stop `pointerdown` would arm the map's background gesture
 * and have its own selection cleared by the release.
 */
async function clickMarker(el: Element, shiftKey = false) {
  await act(async () => {
    pointer(el, 'pointerdown', 10, 10, shiftKey);
    pointer(el, 'pointerup', 10, 10, shiftKey);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey }));
  });
}

const buttonNamed = (root: ParentNode, label: string) =>
  [...root.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('Nothing to click.');
  await act(async () => { (el as HTMLElement).click(); });
}

const bar = (c: Element) => c.querySelector('[data-testid="item-finder-bar"]') as HTMLElement;

/** Type into the class picker the way React sees it, then press its + button. */
async function pick(container: Element, cls: string) {
  const input = bar(container).querySelector('input') as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, cls);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(bar(container).querySelector('button[aria-label="Add item"]'));
}

/**
 * Type into a class picker until its suggestion list offers `cls`, and return that
 * option. A keystroke at a time, because react-aria opens the list on the keystroke
 * AFTER the one that first produced suggestions.
 */
async function suggest(input: HTMLInputElement, text: string, cls: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { input.focus(); });
  for (let i = 1; i <= text.length; i += 1) {
    await act(async () => {
      setValue.call(input, text.slice(0, i));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  const option = [...document.querySelectorAll('[role="option"]')].find(el => el.textContent?.includes(cls));
  if (!option) throw new Error(`No suggestion for ${cls}.`);
  return option;
}

/** Pick the classes and run the search. The bar is always there — nothing to open. */
async function search(container: Element, classes = ['M4A1', 'AKM']) {
  for (const cls of classes) await pick(container, cls);
  await click(buttonNamed(container, 'Search'));
}

const markers = (c: Element) => [...c.querySelectorAll('[data-testid="item-marker"]')] as HTMLElement[];

/** The marker at a world position (markers carry no id of their own, by design). */
function markerAt(c: Element, x: number, z: number) {
  const px = (x / WORLD) * BOX_H;
  const py = (1 - z / WORLD) * BOX_H;
  const hit = markers(c).find(m =>
    Math.abs(parseFloat(m.style.left) - px) < 0.5 && Math.abs(parseFloat(m.style.top) - py) < 0.5);
  if (!hit) throw new Error(`No item marker at ${x}, ${z}.`);
  return hit;
}
const pair = (c: Element) => markerAt(c, 7680, 7680);
const barrelled = (c: Element) => markerAt(c, 3840, 3840);
const carried = (c: Element) => markerAt(c, 11520, 11520);
const lone = (c: Element) => markerAt(c, 1536, 13824);

const panel = (c: Element) => c.querySelector('[data-testid="item-finder-panel"]') as HTMLElement | null;
/** The rail while nothing is selected. */
const rail = (c: Element) => c.querySelector('[data-testid="item-finder-rail"]') as HTMLElement | null;
const summary = (c: Element) => c.querySelector('[data-testid="item-finder-summary"]') as HTMLElement | null;
const statCard = (c: Element) => c.querySelector('[data-testid="item-stat-card"]') as HTMLElement | null;
const selectionRows = (c: Element) => c.querySelectorAll('[data-testid="item-selection-row"]').length;
const confirmDialog = () => document.querySelector('[data-testid="item-action-confirm"]') as HTMLElement | null;
const iconOf = (el: Element) => /lucide-([a-z0-9-]+)/.exec(el.querySelector('svg')?.getAttribute('class') ?? '')?.[1];

const OK = (over: Row = {}) => ({
  ok: true, action: 'delete', requested: 2, done: 2, missing: 0, skipped: 0, failed: 0, unreported: 0,
  results: [], ...over,
});

describe('item finder — searching', () => {
  it('has its search bar on screen from the start, and searches nothing by itself', async () => {
    const container = await render();
    // No toggle to find first: the bar is the top of the screen.
    expect(bar(container)).toBeTruthy();
    expect(container.querySelector('[data-testid="item-finder-toggle"]')).toBeNull();
    expect(bar(container).querySelector('input')).toBeTruthy();
    expect(finds()).toHaveLength(0);
  });

  it('says how the screen works while there is nothing to show', async () => {
    const container = await render();
    const howto = container.querySelector('[data-testid="item-finder-howto"]');
    expect(howto?.textContent).toContain('Pick one or two item classes');
    expect(howto?.textContent).toContain('Shift-click');
    expect(markers(container)).toHaveLength(0);
  });

  it('never touches CF Tools', async () => {
    actionResponse = { status: 200, body: OK({ action: 'repair', requested: 1, done: 1 }) };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await click(buttonNamed(panel(container)!, 'Repair'));

    // The CF Tools hooks throw if called (see the mocks), so getting this far is
    // most of the proof; the rest is that nothing was asked of the CF Tools routes.
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.filter(p => !p.startsWith('/api/items/'))).toEqual([]);
  });

  it('asks the backend for the picked classes, with no profile header', async () => {
    const container = await render();
    await search(container);

    expect(finds()).toHaveLength(1);
    expect(finds()[0].path).toBe('/api/items/find?cls=M4A1&cls=AKM');
    expect(finds()[0].headers['X-Profile-ID']).toBeUndefined();
  });

  it('refuses a third class', async () => {
    const container = await render();
    await pick(container, 'M4A1');
    await pick(container, 'AKM');

    expect((bar(container).querySelector('input') as HTMLInputElement).disabled).toBe(true);
    expect(bar(container).textContent).toContain('Limit of 2 reached');
  });

  it('turns a picked suggestion straight into a chip, searchable by display name', async () => {
    const container = await render();
    const input = bar(container).querySelector('input') as HTMLInputElement;

    // Typed by display name, to prove the suggestion came from the catalog.
    await click(await suggest(input, 'M4-', 'M4A1'));

    // One step: the pick is already a chip, and the input is empty for the next one.
    expect(bar(container).querySelector('button[aria-label="Remove M4A1"]')).toBeTruthy();
    expect(input.value).toBe('');

    await click(buttonNamed(container, 'Search'));
    expect(finds()[0].path).toBe('/api/items/find?cls=M4A1');
  });

  it('never sends something that is not a classname', async () => {
    const container = await render();
    // The route answers 400 to anything outside [A-Za-z0-9_].
    await pick(container, 'M4A1; DROP');
    expect(container.querySelector('[data-testid="item-finder-rejected"]')?.textContent).toContain('M4A1; DROP');
    expect(buttonNamed(container, 'Search')?.disabled).toBe(true);

    await pick(container, 'M4A1');
    await click(buttonNamed(container, 'Search'));
    expect(finds()[0].path).toBe('/api/items/find?cls=M4A1');
  });

  it('shows "shown of total" per class and warns when the mod capped the list', async () => {
    findResponse = {
      status: 200,
      body: findBody(ITEMS, [
        { cls: 'M4A1', total: 1340, shown: 4, truncated: true },
        { cls: 'AKM', total: 1, shown: 1, truncated: false },
      ]),
    };
    const container = await render();
    await search(container);

    const rows = [...container.querySelectorAll('[data-testid="item-finder-class"]')];
    expect(rows[0].textContent).toContain('4 of 1340');
    expect(rows[1].textContent).toContain('1 of 1');
    expect(rows[0].querySelector('[data-testid="item-finder-truncated"]')?.textContent).toContain('1336 more');
    expect(rows[1].querySelector('[data-testid="item-finder-truncated"]')).toBeNull();
  });

  it('is disabled with a hint when the companion mod is not connected', async () => {
    modConnected = false;
    const container = await render();

    expect(container.querySelector('[data-testid="item-finder-offline"]')?.textContent).toContain('not connected');
    expect(buttonNamed(container, 'Search')?.disabled).toBe(true);
    expect((bar(container).querySelector('input') as HTMLInputElement).disabled).toBe(true);

    // Not a dead screen: the rail says what is missing, how to fix it, and that CF
    // Tools is not the thing to go looking at. The map is still there to look at.
    const hint = container.querySelector('[data-testid="item-finder-mod-offline"]');
    expect(hint?.textContent).toContain('Companion mod not connected');
    expect(hint?.textContent).toContain('spacecat_dayz_server_api');
    expect(hint?.textContent).toContain('CF Tools is not needed');
    expect(container.querySelector('[data-testid="item-finder-howto"]')).toBeNull();
    expect(viewport(container)).toBeTruthy();
  });

  it('sums the search up in the rail while nothing is selected', async () => {
    const container = await render();
    await search(container);

    const text = summary(container)?.textContent ?? '';
    expect(text).toContain('5 items found, drawn as 4 markers on the map.');
    expect(text).toContain('M4A14 of 4');
    expect(text).toContain('AKM1 of 1');
    expect(text).toContain('Ground3');
    expect(text).toContain('Containers & vehicles1');
    expect(text).toContain('Players1');

    // Filtered-out places say they are hidden rather than reading as zero.
    await click([...bar(container).querySelectorAll('button')].find(b => b.textContent?.startsWith('Players')));
    expect(summary(container)?.textContent).toContain('5 items found; the filter shows 4, drawn as 3 markers on the map.');
    expect(summary(container)?.textContent).toContain('Players1 hidden');
  });

  it('says so when the search found nothing', async () => {
    findResponse = {
      status: 200,
      body: findBody([], [{ cls: 'M4A1', total: 0, shown: 0, truncated: false }]),
    };
    const container = await render();
    await search(container, ['M4A1']);
    expect(summary(container)?.textContent).toContain('Nothing found');
    expect(markers(container)).toHaveLength(0);
  });

  it('explains a mod too old to have an item index', async () => {
    findResponse = { status: 409, body: { error: 'unsupported', reason: 'unsupported' } };
    const container = await render();
    await search(container);
    expect(container.querySelector('[data-testid="item-finder-error"]')?.textContent).toContain('1.6.0');
    expect(markers(container)).toHaveLength(0);
  });
});

/**
 * The picker itself, as its other callers use it (no `addOnSelect`): the pick lands
 * in the input and waits for the + button.
 *
 * Suggestions carry a combined "<Class> <DisplayName>" textValue so display names
 * are searchable, and on selection react-aria pushes that whole string back into
 * the input. Left alone, + then adds "M4A1 M4-A1" as a classname.
 */
describe('ItemChipGrid', () => {
  async function renderGrid(props: Partial<React.ComponentProps<typeof ItemChipGrid>> = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const changes: string[][] = [];
    function Host() {
      const [values, setValues] = React.useState<string[]>([]);
      return (
        <ItemChipGrid
          label="Items"
          values={values}
          onChange={(next) => { changes.push(next); setValues(next); }}
          typeOptions={['M4A1', 'AKM', 'Nail']}
          {...props}
        />
      );
    }
    await act(async () => { root.render(<Host />); });
    return { container, changes, input: container.querySelector('input') as HTMLInputElement };
  }

  it('puts the bare class in the input when a suggestion is picked', async () => {
    const { container, changes, input } = await renderGrid();
    await click(await suggest(input, 'M4-', 'M4A1'));

    expect(input.value).toBe('M4A1');
    await click(container.querySelector('button[aria-label="Add item"]'));
    expect(changes).toEqual([['M4A1']]);
  });

  it('stops taking entries at `max`, and takes them again once one is removed', async () => {
    const { container, changes, input } = await renderGrid({ max: 1, addOnSelect: true });
    await click(await suggest(input, 'AK', 'AKM'));

    expect(changes).toEqual([['AKM']]);
    expect(input.disabled).toBe(true);
    expect(container.textContent).toContain('Limit of 1 reached');

    await click(container.querySelector('button[aria-label="Remove AKM"]'));
    expect(input.disabled).toBe(false);
  });
});

describe('item finder — markers', () => {
  it('collapses co-located items of one class into one marker with a count', async () => {
    const container = await render();
    await search(container);

    // Five items, four markers: the two M4A1s at the centre share one.
    expect(markers(container)).toHaveLength(4);
    const group = pair(container);
    expect(group.getAttribute('data-item-count')).toBe('2');
    expect(group.querySelector('[data-testid="item-count"]')?.textContent).toBe('2');
    // A single item carries no badge.
    expect(lone(container).querySelector('[data-testid="item-count"]')).toBeNull();
  });

  it('projects through the shared map transform, in overlay space', async () => {
    const container = await render();
    await search(container);
    // Centre of the world -> centre of the 600px square. Overlay space excludes the
    // 150px letterbox, so this is 300, not 450.
    expect(parseFloat(pair(container).style.left)).toBeCloseTo(300, 5);
    expect(parseFloat(pair(container).style.top)).toBeCloseTo(300, 5);
  });

  it('colours by searched class and picks the glyph by where the item is', async () => {
    const container = await render();
    await search(container);

    expect(lone(container).querySelector('svg')?.getAttribute('class')).toContain('text-fuchsia-400');
    expect(carried(container).querySelector('svg')?.getAttribute('class')).toContain('text-teal-400');
    expect(iconOf(lone(container))).toBe('box');
    expect(iconOf(barrelled(container))).toBe('archive');
    expect(iconOf(carried(container))).toBe('backpack');
  });

  it('draws found items and nothing else — no live players, vehicles or events', async () => {
    const container = await render();
    await search(container);
    const map = viewport(container);
    expect(map.querySelector('[data-testid="item-finder-layer"]')).toBeTruthy();
    expect(map.querySelector('[data-testid="player-dot"]')).toBeNull();
    expect(map.querySelector('[data-marker-kind]')).toBeNull();
  });

  it('mounts a tooltip only for the marker under the cursor', async () => {
    const container = await render();
    await search(container);
    const layer = container.querySelector('[data-testid="item-finder-layer"]') as HTMLElement;
    expect(layer.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => {
      barrelled(container).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const tips = layer.querySelectorAll('[role="tooltip"]');
    expect(tips).toHaveLength(1);
    expect(tips[0].textContent).toContain('In Barrel_Green');
    // An older mod reports no attachments or cargo: no line about them at all.
    expect(tips[0].querySelector('[data-testid="item-tooltip-contents"]')).toBeNull();
  });

  it('hides a place when its filter chip is switched off, and drops it from the selection', async () => {
    const container = await render();
    await search(container);
    await clickMarker(carried(container));
    expect(panel(container)).toBeTruthy();

    await click([...bar(container).querySelectorAll('button')].find(b => b.textContent?.startsWith('Players')));

    expect(markers(container)).toHaveLength(3);
    // Hidden means unselected: Delete must never reach something the admin cannot see.
    expect(panel(container)).toBeNull();
  });
});

describe('item finder — opened on an item', () => {
  afterEach(() => { window.location.hash = ''; });

  it('puts the linked classes on the chips and searches them without being asked', async () => {
    window.location.hash = '#/map-tools/item-finder?cls=M4A1,AKM';
    const container = await render();

    expect(finds()).toHaveLength(1);
    expect(finds()[0].path).toBe('/api/items/find?cls=M4A1&cls=AKM');
    expect(bar(container).textContent).toContain('M4A1');
    expect(markers(container).length).toBeGreaterThan(0);
  });

  it('ignores a link that names nothing searchable', async () => {
    window.location.hash = '#/map-tools/item-finder?cls=bad%20name,';
    await render();
    expect(finds()).toHaveLength(0);
  });

  it('keeps a link to the two classes one search can take', async () => {
    window.location.hash = '#/map-tools/item-finder?cls=M4A1,AKM,TunaCan';
    await render();
    expect(finds()).toHaveLength(1);
    expect(finds()[0].path).toBe('/api/items/find?cls=M4A1&cls=AKM');
  });
});

describe('item finder — Include in Inventories', () => {
  it('is off to begin with, and then draws only what is lying on the ground', async () => {
    const container = await render({ inventories: false });
    expect(inventoriesBox(container).checked).toBe(false);
    await search(container);

    const all = markers(container).length;
    // No per-place chips while there is only one place on show.
    expect(bar(container).querySelector('[aria-label="Show items"]')).toBeNull();
    // What is held back is counted, not silently missing.
    expect(summary(container)?.textContent).toContain('Containers & vehicles1 hidden');
    expect(summary(container)?.textContent).toContain('Players1 hidden');

    await click(inventoriesBox(container));
    expect(inventoriesBox(container).checked).toBe(true);
    expect(markers(container).length).toBeGreaterThan(all);
    expect(bar(container).querySelector('[aria-label="Show items"]')).toBeTruthy();
    expect(summary(container)?.textContent).not.toContain('hidden');
  });

  it('unticking it drops stored and carried items from the selection', async () => {
    const container = await render();
    await search(container);
    await clickMarker(carried(container));
    expect(panel(container)).toBeTruthy();

    await click(inventoriesBox(container));
    // Hidden means unselected, exactly as with the per-place chips.
    expect(panel(container)).toBeNull();
  });
});

describe('item finder — selection', () => {
  it('a plain click selects only that item', async () => {
    const container = await render();
    await search(container);

    await clickMarker(lone(container));
    expect(statCard(container)).toBeTruthy();

    // A second plain click REPLACES the selection rather than growing it.
    await clickMarker(barrelled(container));
    expect(statCard(container)?.textContent).toContain('In Barrel_Green');
    expect(container.querySelector('[data-testid="item-selection"]')).toBeNull();
    expect(lone(container).getAttribute('aria-pressed')).toBe('false');
    expect(barrelled(container).getAttribute('aria-pressed')).toBe('true');
  });

  it('a shift-click toggles an item into and out of the set', async () => {
    const container = await render();
    await search(container);

    await clickMarker(lone(container));
    await clickMarker(barrelled(container), true);
    expect(panel(container)?.textContent).toContain('2 items selected');
    expect(selectionRows(container)).toBe(2);

    await clickMarker(barrelled(container), true);
    expect(statCard(container)).toBeTruthy();
    expect(barrelled(container).getAttribute('aria-pressed')).toBe('false');
    expect(lone(container).getAttribute('aria-pressed')).toBe('true');
  });

  it('a click on a grouped marker selects the whole group', async () => {
    const container = await render();
    await search(container);
    await clickMarker(pair(container));
    expect(panel(container)?.textContent).toContain('2 items selected');
  });

  it('a click on empty map clears the set', async () => {
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await clickMarker(barrelled(container), true);
    expect(panel(container)).toBeTruthy();

    await clickMap(container, 700, 550);
    expect(panel(container)).toBeNull();
    expect(markers(container).every(m => m.getAttribute('aria-pressed') === 'false')).toBe(true);
    // The results themselves stay on the map.
    expect(markers(container)).toHaveLength(4);
  });

  it('a shift-click that misses its marker keeps the set', async () => {
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await clickMap(container, 700, 550, true);
    expect(panel(container)).toBeTruthy();
  });

  it('swaps the rail between the selection and the search summary', async () => {
    const container = await render();
    await search(container);
    expect(summary(container)).toBeTruthy();

    await clickMarker(lone(container));
    expect(panel(container)).toBeTruthy();
    expect(rail(container)).toBeNull();

    // The panel's own clear button gives the rail back to the summary.
    await click(panel(container)!.querySelector('button[title="Clear selection"]'));
    expect(panel(container)).toBeNull();
    expect(summary(container)).toBeTruthy();
    expect(markers(container)).toHaveLength(4);
  });

  it('removes one row from a multi-selection', async () => {
    const container = await render();
    await search(container);
    await clickMarker(pair(container));
    await clickMarker(barrelled(container), true);
    expect(selectionRows(container)).toBe(3);

    await click(container.querySelector('[data-testid="item-selection-row"] button[aria-label^="Remove"]'));
    expect(selectionRows(container)).toBe(2);
    // The group is now part-selected, and says so.
    expect(pair(container).querySelector('[data-testid="item-count"]')?.textContent).toBe('1/2');
  });

  it('"Select all" takes every visible item of that class', async () => {
    const container = await render();
    await search(container);
    const m4 = container.querySelectorAll('[data-testid="item-finder-class"]')[0];
    await click(buttonNamed(m4, 'Select all'));
    expect(panel(container)?.textContent).toContain('4 items selected');
  });

  it('prunes the selection to what a refresh still finds', async () => {
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await clickMarker(barrelled(container), true);

    // Item 5 has despawned by the time the list is re-read.
    findResponse = { status: 200, body: findBody(ITEMS.filter(i => i.iid !== 5)) };
    await click(buttonNamed(container, 'Refresh'));

    expect(finds()).toHaveLength(2);
    expect(statCard(container)?.textContent).toContain('In Barrel_Green');
  });
});

describe('item finder — stat card', () => {
  it('shows condition, location, when it spawned and a live despawn countdown', async () => {
    const container = await render();
    await search(container);
    await clickMarker(lone(container));

    const card = statCard(container)!;
    expect(card.textContent).toContain('Worn · 82%');
    expect(card.textContent).toContain('On the ground');
    expect(card.textContent).toContain('1536, 13824');
    // Persisted: a lower bound from the restart, never a made-up spawn time.
    const spawned = card.querySelector('[data-testid="item-spawned"]')?.textContent ?? '';
    expect(spawned).toContain('Persisted from before the last restart (at least 3 h old)');
    expect(spawned).toContain('lifetime last refreshed about 1 h 30 m ago');
    // An hour to go, give or take the moment the test took.
    expect(card.querySelector('[data-testid="item-despawn"]')?.textContent)
      .toMatch(/1 h 00 m 00 s|59 m 5\d s/);
    // Configured lifetime.
    expect(card.textContent).toContain('4 h');
  });

  it('says a Central Economy spawn has never been handled', async () => {
    const container = await render();
    await search(container);
    await clickMarker(barrelled(container));
    const spawned = statCard(container)!.querySelector('[data-testid="item-spawned"]')?.textContent ?? '';
    expect(spawned).toContain('(2 h 4 m ago) by the Central Economy');
    expect(spawned).toContain('never handled');
    // Stored: the countdown is the barrel's, and the card says so.
    expect(statCard(container)!.querySelector('[data-testid="item-despawn"]')?.textContent)
      .toContain('lifetime of the Barrel_Green it is inside');
  });

  it('says a carried item does not despawn, and names its holder in plain text', async () => {
    const container = await render();
    await search(container);
    await clickMarker(carried(container));

    const card = statCard(container)!;
    expect(card.querySelector('[data-testid="item-despawn"]')?.textContent).toContain('Not while carried');
    expect(card.querySelector('[data-testid="item-spawned"]')?.textContent)
      .toContain('Loaded with a character at');

    // Name and id, to read and copy. There is no player marker on this map to jump
    // to, so nothing here is a link or a button.
    const location = card.querySelector('[data-testid="item-location"]') as HTMLElement;
    expect(location.textContent).toContain('Carried by Alice');
    expect(location.textContent).toContain(`Steam64 ${ALICE_STEAM}`);
    expect(location.querySelector('button, a')).toBeNull();
    expect(card.querySelector('[data-testid="item-holder"]')).toBeNull();
  });

  it('names no holder for a character with no identity', async () => {
    findResponse = {
      status: 200,
      body: findBody([found(9, {
        pos: [3840, 0, 3840], where: 'cargo', rootKind: 'player', rootCls: 'eAI_SurvivorM_Mirek',
        holderId: null, holderName: null, lifetime: null, expiresAt: null,
      })]),
    };
    const container = await render();
    await search(container, ['M4A1']);
    await clickMarker(markers(container)[0]);

    const card = statCard(container)!;
    expect(card.textContent).toContain('Carried by a character (AI or body)');
    expect(card.textContent).not.toContain('Steam64');
  });
});

/**
 * What is on an item and what is in it. The four fields are newer than the route:
 *  10  an M4A1 with three attachments, two of them listed;
 *  11  a sea chest holding 23 things, the first five listed, with nothing attached;
 *  12  an empty sea chest;
 *  13  a plain nail box from a mod that sends none of the fields.
 */
describe('item finder — attachments and contents', () => {
  const RIFLE = found(10, {
    pos: [2000, 0, 2000],
    attachments: ['M4_OEBttstck', 'ACOGOptic'], attachmentCount: 3, cargo: [], cargoCount: null,
  });
  const CHEST = found(11, {
    cls: 'SeaChest', displayName: 'Sea Chest', pos: [4000, 0, 4000],
    attachments: [], attachmentCount: 0,
    cargo: ['Nail', 'Nail', 'Rag', 'M4A1', 'Unknown_Modded_Thing'], cargoCount: 23,
  });
  const EMPTY_CHEST = found(12, {
    cls: 'SeaChest', displayName: 'Sea Chest', pos: [6000, 0, 6000],
    attachments: [], attachmentCount: 0, cargo: [], cargoCount: 0,
  });
  const OLD = found(13, { pos: [8000, 0, 8000] });

  const fitted = (c: Element) => markerAt(c, 2000, 2000);
  const chest = (c: Element) => markerAt(c, 4000, 4000);
  const emptyChest = (c: Element) => markerAt(c, 6000, 6000);
  const old = (c: Element) => markerAt(c, 8000, 8000);

  const attachments = (c: Element) => c.querySelector('[data-testid="item-attachments"]') as HTMLElement | null;
  const contents = (c: Element) => c.querySelector('[data-testid="item-contents"]') as HTMLElement | null;
  const rowsOf = (el: Element | null) => [...(el?.querySelectorAll('li') ?? [])].map(li => li.textContent);

  beforeEach(() => {
    findResponse = { status: 200, body: findBody([RIFLE, CHEST, EMPTY_CHEST, OLD], [
      { cls: 'M4A1', total: 2, shown: 2, truncated: false },
      { cls: 'SeaChest', total: 2, shown: 2, truncated: false },
    ]) };
  });

  it('lists the attachments by display name, with the class beside it and a count of the rest', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    await clickMarker(fitted(container));

    const section = attachments(container)!;
    // The total, not the length of the list.
    expect(section.textContent).toContain('Attachments3');
    expect(rowsOf(section)).toEqual(['M4-A1 OE ButtstockM4_OEBttstck', 'ACOG ScopeACOGOptic']);
    expect(section.textContent).toContain('+1 more');
    // A rifle is not a container: no Contents section, not even an empty one.
    expect(contents(container)).toBeNull();
  });

  it('lists the first five things in a container and states the total', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    await clickMarker(chest(container));

    const section = contents(container)!;
    expect(section.textContent).toContain('Contents5 of 23 items');
    expect(rowsOf(section)).toEqual([
      'NailsNail', 'NailsNail', 'RagsRag', 'M4-A1M4A1',
      // Not in the catalog: the class name stands in for itself.
      'Unknown_Modded_Thing',
    ]);
    // Nothing attached means no Attachments section — never "0 attachments".
    expect(attachments(container)).toBeNull();
    expect(statCard(container)!.textContent).not.toContain('Attachments');
  });

  it('says an empty container is empty', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    await clickMarker(emptyChest(container));

    expect(contents(container)!.textContent).toBe('ContentsEmpty');
    expect(rowsOf(contents(container))).toEqual([]);
  });

  it('shows neither section for an item from a mod that does not report them', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    await clickMarker(old(container));

    expect(statCard(container)).toBeTruthy();
    expect(attachments(container)).toBeNull();
    expect(contents(container)).toBeNull();
  });

  it('gives a multi-selection one summary line per item, not the lists', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    await clickMarker(fitted(container));
    await clickMarker(chest(container), true);
    await clickMarker(emptyChest(container), true);
    await clickMarker(old(container), true);

    const rows = [...container.querySelectorAll('[data-testid="item-selection-row"]')];
    const line = (row: Element) => row.querySelector('[data-testid="item-selection-contents"]')?.textContent ?? null;
    expect(rows.map(line)).toEqual(['3 attachments', '23 items inside', 'empty', null]);
    // The lists stay in the stat card.
    expect(attachments(container)).toBeNull();
    expect(contents(container)).toBeNull();
    expect(panel(container)!.textContent).not.toContain('ACOG');
  });

  it('puts the same summary in the marker tooltip', async () => {
    const container = await render();
    await search(container, ['M4A1', 'SeaChest']);
    const tip = async (marker: HTMLElement) => {
      await act(async () => { marker.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
      const text = container.querySelector('[data-testid="item-tooltip-contents"]')?.textContent ?? null;
      await act(async () => { marker.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
      return text;
    };

    expect(await tip(fitted(container))).toBe('3 attachments');
    expect(await tip(chest(container))).toBe('23 items inside');
    expect(await tip(emptyChest(container))).toBe('empty');
    expect(await tip(old(container))).toBeNull();
  });
});

describe('item finder — actions', () => {
  it('only POSTs a delete after the confirmation, with the session and the right targets', async () => {
    actionResponse = { status: 200, body: OK() };
    const container = await render();
    await search(container);
    await clickMarker(pair(container));

    await click(buttonNamed(panel(container)!, 'Delete'));

    // The dialog is open and nothing has gone out.
    expect(actions()).toHaveLength(0);
    expect(confirmDialog()?.textContent).toContain('Delete 2 items?');
    expect(confirmDialog()?.textContent).toContain('2 on the ground');

    await click(buttonNamed(document, 'Delete 2 items'));

    expect(actions()).toHaveLength(1);
    expect(actions()[0].method).toBe('POST');
    expect(actions()[0].headers['Content-Type']).toBe('application/json');
    expect(actions()[0].body).toEqual({
      action: 'delete',
      session: SESSION,
      targets: [{ cls: 'M4A1', iid: 1 }, { cls: 'M4A1', iid: 2 }],
    });
    // The world changed, so the list is re-read…
    expect(finds()).toHaveLength(2);
    // …and the outcome is reported.
    expect(container.textContent).toContain('Delete — 2 of 2 succeeded.');
  });

  it('keeps the outcome in the rail once the deleted items are gone', async () => {
    actionResponse = { status: 200, body: OK() };
    const container = await render();
    await search(container);
    await clickMarker(pair(container));
    await click(buttonNamed(panel(container)!, 'Delete'));
    // The re-read after the delete no longer finds the pair.
    findResponse = { status: 200, body: findBody(ITEMS.filter(i => i.iid !== 1 && i.iid !== 2)) };
    await click(buttonNamed(document, 'Delete 2 items'));

    // Nothing left selected, so the rail is the summary again — of the new list…
    expect(panel(container)).toBeNull();
    expect(summary(container)?.textContent).toContain('3 items found');
    // …and it still says what happened, after the toast over the map has gone.
    expect(container.querySelector('[data-testid="item-finder-toast"]')?.textContent)
      .toBe('Delete — 2 of 2 succeeded.');
    const last = () => container.querySelector('[data-testid="item-finder-last-action"]');
    expect(last()?.textContent).toContain('Delete — 2 of 2 succeeded.');

    // A refresh continues the same story; a new search starts another.
    await click(buttonNamed(container, 'Refresh'));
    expect(last()).toBeTruthy();
    await click(buttonNamed(container, 'Search'));
    expect(last()).toBeNull();
  });

  it('does not POST when the confirmation is cancelled', async () => {
    const container = await render();
    await search(container);
    await clickMarker(pair(container));
    await click(buttonNamed(panel(container)!, 'Delete'));
    await click(buttonNamed(document, 'Cancel'));

    expect(actions()).toHaveLength(0);
    expect(confirmDialog()).toBeNull();
    // Cancelling leaves the selection as it was.
    expect(panel(container)?.textContent).toContain('2 items selected');
  });

  it('states how many targets are carried by players or inside containers', async () => {
    const container = await render();
    await search(container);
    await clickMarker(carried(container));
    await clickMarker(barrelled(container), true);
    await click(buttonNamed(panel(container)!, 'Delete'));

    expect(confirmDialog()?.textContent).toContain('1 carried by players, 1 inside a container or vehicle');
    expect(confirmDialog()?.textContent).toContain("vanish from a player's inventory");
  });

  it('confirms an expire, sends the lifetime, and reports what was skipped', async () => {
    actionResponse = {
      status: 200,
      body: OK({ action: 'expire', requested: 2, done: 1, skipped: 1 }),
    };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await clickMarker(barrelled(container), true);
    await click(buttonNamed(panel(container)!, 'Expire soon'));

    expect(actions()).toHaveLength(0);
    expect(confirmDialog()?.textContent).toContain('will be skipped');
    expect(confirmDialog()?.textContent).toContain('while players are nearby');

    await click(buttonNamed(document, 'Expire 2 items'));
    expect(actions()[0].body).toMatchObject({ action: 'expire', session: SESSION, seconds: 60 });
    expect(actions()[0].body.targets).toHaveLength(2);
    expect(container.textContent).toContain('1 of 2 succeeded, 1 skipped (not lying in the world)');
  });

  it('fires a recoverable action straight away, without a dialog', async () => {
    actionResponse = { status: 200, body: OK({ action: 'resetLifetime', requested: 1, done: 0, missing: 1 }) };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await click(buttonNamed(panel(container)!, 'Reset TTL'));

    expect(confirmDialog()).toBeNull();
    expect(actions()).toHaveLength(1);
    expect(actions()[0].body).toEqual({
      action: 'resetLifetime', session: SESSION, targets: [{ cls: 'M4A1', iid: 5 }],
    });
    expect(container.textContent).toContain('0 of 1 succeeded, 1 already gone');
  });

  it('sets a condition from the menu, and asks first only for Ruined', async () => {
    actionResponse = { status: 200, body: OK({ action: 'setHealthLevel', requested: 1, done: 1 }) };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));

    const openMenu = () => click(buttonNamed(panel(container)!, 'Set condition'));
    const options = () => [...document.querySelectorAll('[role="menuitem"]')];
    const option = (label: string) => options().find(el => el.textContent?.trim() === label);

    await openMenu();
    expect(options().map(el => el.textContent?.trim()))
      .toEqual(['Pristine', 'Worn', 'Damaged', 'Badly damaged', 'Ruined']);
    await click(option('Damaged'));
    expect(actions()).toHaveLength(1);
    expect(actions()[0].body).toMatchObject({ action: 'setHealthLevel', level: 2 });

    await openMenu();
    await click(option('Ruined'));
    // Still one: Ruined is waiting on its confirmation.
    expect(actions()).toHaveLength(1);
    expect(confirmDialog()?.textContent).toContain('Set 1 item to Ruined?');
    await click(buttonNamed(document, 'Ruin 1 item'));
    expect(actions()).toHaveLength(2);
    expect(actions()[1].body).toMatchObject({ action: 'setHealthLevel', level: 4 });
  });

  it('tells the admin to search again when the game server has restarted', async () => {
    actionResponse = {
      status: 409,
      body: { error: 'The game server has restarted.', reason: 'stale_session' },
    };
    const container = await render();
    await search(container);
    await clickMarker(pair(container));
    await click(buttonNamed(panel(container)!, 'Delete'));
    await click(buttonNamed(document, 'Delete 2 items'));

    const error = container.querySelector('[data-testid="item-finder-error"]') as HTMLElement;
    expect(error.textContent).toContain('The game server has restarted since this search');
    // Not re-read behind the admin's back: every id in hand is void, and swapping
    // in the new run's list would hide why nothing happened.
    expect(finds()).toHaveLength(1);

    await click(buttonNamed(error, 'Search again'));
    expect(finds()).toHaveLength(2);
    expect(container.querySelector('[data-testid="item-finder-error"]')).toBeNull();
  });

  it('says a timed-out action may or may not have been applied', async () => {
    actionResponse = { status: 504, body: { error: 'timeout', reason: 'timeout' } };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await click(buttonNamed(panel(container)!, 'Repair'));

    expect(container.querySelector('[data-testid="item-finder-error"]')?.textContent)
      .toContain('may or may not have been applied');
    // Nothing is known to have changed, so the list is not re-read.
    expect(finds()).toHaveLength(1);
  });

  it('reports a mod refusal that still answers 200', async () => {
    actionResponse = {
      status: 200,
      body: OK({ ok: false, action: 'repair', requested: 1, done: 0, failed: 1, unreported: 1 }),
    };
    const container = await render();
    await search(container);
    await clickMarker(lone(container));
    await click(buttonNamed(panel(container)!, 'Repair'));

    expect(container.textContent).toContain('Repair — 0 of 1 succeeded, 1 failed (1 unconfirmed');
  });
});

/**
 * Where the screen lives. App.tsx mounts it for the view `map-tools:item-finder`,
 * and the router only accepts a view that is a leaf of NAV_ITEMS — so the nav entry
 * is both the sidebar link and what makes the URL resolve.
 */
describe('item finder — navigation', () => {
  it('is listed under Map Tools, after the item scanner', () => {
    const mapTools = NAV_ITEMS.find(i => i.id === 'map-tools');
    const ids = (mapTools?.subItems ?? []).map(i => i.id);
    expect(ids).toContain('item-finder');
    expect(ids.indexOf('item-finder')).toBe(ids.indexOf('item-scan') + 1);
    expect(mapTools?.subItems?.find(i => i.id === 'item-finder')?.label).toBe('Item finder');
    // And nowhere under Live Server, where it used to be a toolbar toggle.
    const live = NAV_ITEMS.find(i => i.id === 'live');
    expect((live?.subItems ?? []).map(i => i.id)).not.toContain('item-finder');
  });

  it('resolves #/map-tools/item-finder to its own view', async () => {
    function Probe() {
      return <span data-testid="view">{useHashRoute().view}</span>;
    }
    window.location.hash = '#/map-tools/item-finder';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => { root.render(<Probe />); });
    // An id the router does not know falls back to 'cle'.
    expect(container.querySelector('[data-testid="view"]')?.textContent).toBe('map-tools:item-finder');
    window.location.hash = '';
  });
});
