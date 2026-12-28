import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

// @ts-expect-error - test-only global flag not in the ambient types
global.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The item finder on the Live map, driven through the real LiveMapView: the
 * toolbar row, the marker layer, the side-panel card and the confirmation. Only
 * the network and the CF Tools hooks are stubbed, so what is under test is the
 * selection model and the one thing that must never be wrong — that a destructive
 * action reaches the server only after it was confirmed, with the right targets.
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

vi.mock('@/hooks/useCfToolsStatus', () => ({
  useCfToolsStatus: () => ({
    status: { connected: true, nickname: 'Test Server', capabilities: { gsm: true, gameLabs: true } },
    reload: () => {},
  }),
}));

vi.mock('@/hooks/useCfToolsActions', () => {
  const noop = () => Promise.resolve({ ok: true });
  return {
    useCfToolsActions: () => ({
      busy: false, error: null, clearError: () => {},
      kick: noop, message: noop, raw: noop, teleport: noop, heal: noop, kill: noop,
      spawnItem: noop, spawnLoadout: noop, gameLabsAction: noop, teleportAll: noop,
      spawnItemWorld: noop, spawnAi: noop, startAirdrop: noop, spawnPile: noop, spawnPileFlat: noop,
    }),
    default: () => ({}),
  };
});

const ALICE = {
  sessionId: 'sess-1',
  cftoolsId: 'cf-1',
  name: 'Alice',
  steamId: ALICE_STEAM,
  position: [11520, 0, 11520] as [number, number, number],
  health: 87.4,
  handItem: null,
  handItemLabel: null,
  blood: 4800,
  shock: 100,
  energy: 1200,
  water: 900,
  alive: true,
  ping: 40,
  loaded: true,
  banCount: 0,
};

vi.mock('@/hooks/useLiveSnapshot', () => ({
  useLiveSnapshot: () => ({
    snapshot: {
      connected: true,
      players: { at: 1, stale: false, items: [ALICE] },
      vehicles: { at: 1, stale: false, items: [] },
      events: { at: 1, stale: false, items: [] },
      territories: { at: 1, stale: false, items: [] },
      ai: { at: 1, stale: false, items: [] },
    },
    loading: false,
  }),
}));

/** Whether the companion mod is reporting. The finder is useless without it. */
let modConnected = true;
const CATALOG = new Map([
  ['M4A1', { displayName: 'M4-A1' }],
  ['AKM', { displayName: 'KA-M' }],
  ['Nail', { displayName: 'Nails' }],
]);

vi.mock('@/contexts/CatalogContext', () => ({
  useCatalog: () => ({
    connected: modConnected,
    catalogByName: CATALOG,
    deployableNames: new Set<string>(),
    displayNameFor: (name?: string) => (name ? CATALOG.get(name)?.displayName : undefined),
  }),
}));

import LiveMapView from '../../src/components/live/LiveMapView';
import { ItemChipGrid } from '../../src/components/expansion/ItemChipGrid';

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
});

/** Unmounted, not just detached: react-aria's popovers leave document listeners behind. */
const roots: { unmount: () => void }[] = [];

afterEach(() => {
  act(() => { roots.splice(0).forEach(r => r.unmount()); });
  document.body.innerHTML = '';
});

async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <LiveMapView
        onClose={() => {}}
        selectedProfileId="p1"
        missionName="dayzoffline.chernarusplus"
        isPanel={true}
      />,
    );
  });
  return container;
}

const viewport = (c: Element) => c.querySelector('.cursor-grab, .cursor-crosshair') as HTMLElement;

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

const openFinder = (container: Element) => click(container.querySelector('[data-testid="item-finder-toggle"]'));

/** Open the finder row, pick the classes and run the search. */
async function search(container: Element, classes = ['M4A1', 'AKM']) {
  await openFinder(container);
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
const statCard = (c: Element) => c.querySelector('[data-testid="item-stat-card"]') as HTMLElement | null;
const selectionRows = (c: Element) => c.querySelectorAll('[data-testid="item-selection-row"]').length;
const confirmDialog = () => document.querySelector('[data-testid="item-action-confirm"]') as HTMLElement | null;
const iconOf = (el: Element) => /lucide-([a-z0-9-]+)/.exec(el.querySelector('svg')?.getAttribute('class') ?? '')?.[1];

const OK = (over: Row = {}) => ({
  ok: true, action: 'delete', requested: 2, done: 2, missing: 0, skipped: 0, failed: 0, unreported: 0,
  results: [], ...over,
});

describe('item finder — searching', () => {
  it('stays out of the way until opened', async () => {
    const container = await render();
    expect(bar(container)).toBeNull();
    expect(finds()).toHaveLength(0);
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
    await openFinder(container);
    await pick(container, 'M4A1');
    await pick(container, 'AKM');

    expect((bar(container).querySelector('input') as HTMLInputElement).disabled).toBe(true);
    expect(bar(container).textContent).toContain('Limit of 2 reached');
  });

  it('turns a picked suggestion straight into a chip, searchable by display name', async () => {
    const container = await render();
    await openFinder(container);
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
    await openFinder(container);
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
    await openFinder(container);

    expect(container.querySelector('[data-testid="item-finder-offline"]')?.textContent).toContain('not connected');
    expect(buttonNamed(container, 'Search')?.disabled).toBe(true);
    expect((bar(container).querySelector('input') as HTMLInputElement).disabled).toBe(true);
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

  it('draws under the live layer, so a player dot wins a shared click', async () => {
    const container = await render();
    await search(container);
    const layer = container.querySelector('[data-testid="item-finder-layer"]') as HTMLElement;
    const dot = container.querySelector('[data-testid="player-dot"]') as HTMLElement;
    // Later in document order paints on top.
    expect(layer.compareDocumentPosition(dot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

  it('is mutually exclusive with the live marker selection', async () => {
    const container = await render();
    await search(container);

    await clickMarker(lone(container));
    expect(panel(container)).toBeTruthy();

    // Selecting a player drops the items…
    await click(container.querySelector('button[aria-label="Alice"]'));
    expect(panel(container)).toBeNull();
    expect(container.querySelector('[data-testid="live-player-panel"]')).toBeTruthy();

    // …and selecting an item drops the player.
    await clickMarker(lone(container));
    expect(container.querySelector('[data-testid="live-player-panel"]')).toBeNull();
    expect(panel(container)).toBeTruthy();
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

  it('says a carried item does not despawn, and jumps to its holder', async () => {
    const container = await render();
    await search(container);
    await clickMarker(carried(container));

    const card = statCard(container)!;
    expect(card.querySelector('[data-testid="item-despawn"]')?.textContent).toContain('Not while carried');
    expect(card.querySelector('[data-testid="item-spawned"]')?.textContent)
      .toContain('Loaded with a character at');

    await click(card.querySelector('[data-testid="item-holder"]'));
    expect(container.querySelector('[data-testid="live-player-panel"]')?.textContent).toContain('Alice');
    expect(panel(container)).toBeNull();
  });

  it('offers no jump for a holder with no identity', async () => {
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
    expect(card.querySelector('[data-testid="item-holder"]')).toBeNull();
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
