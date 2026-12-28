/**
 * Live world-item scan types, mirroring the `ItemInfo` / `ItemScan` schemas in
 * openapi.json. Produced on demand by the companion mod's scanItems sweep and
 * served by the backend's GET /items and GET /items/near/{playerId} routes.
 */

export type DamageState =
  | 'pristine'
  | 'worn'
  | 'damaged'
  | 'badly_damaged'
  | 'ruined'
  | 'unknown';

/** A spawned world item found by a region scan. */
export interface ItemInfo {
  /** Config class name (GetType). */
  cls: string;
  /** Localized in-game name. */
  displayName?: string;
  /** World position [x, y, z]. */
  pos: [number, number, number];
  /** 0 = pristine .. 4 = ruined. */
  healthLevel?: number;
  damageState?: DamageState;
  /** Configured CE lifetime in seconds (types.xml <lifetime>); NOT the live remaining TTL. */
  lifetimeMax?: number;
}

/** Result of a single region scan. */
export interface ItemScan {
  center: { x: number; z: number };
  radius: number;
  count: number;
  items: ItemInfo[];
}

// ---------------------------------------------------------------------------
// Map-wide item finder (GET /api/items/find, POST /api/items/action).
//
// Unlike the region scan above, this is the companion mod's item INDEX: every
// instance of a class on the server, wherever it is, each with an id that is
// stable for the server run. Mirrors server/item-finder.js `normalizeFindResult`.
// ---------------------------------------------------------------------------

/** How the item sits in its holder. */
export type ItemWhere = 'ground' | 'cargo' | 'attachment' | 'hands';

/** What the top of the item's inventory hierarchy is. `self` = it is lying in the world. */
export type ItemRootKind = 'self' | 'container' | 'vehicle' | 'player';

/**
 * How the entity came to exist in this server run:
 *  - `ce`        spawned by the Central Economy;
 *  - `storage`   loaded from world persistence at startup;
 *  - `character` loaded with a player's character when they logged in;
 *  - `script`    created by a script or a player action (crafting, admin spawn, …).
 */
export type ItemOrigin = 'ce' | 'storage' | 'character' | 'script';

/** One instance of a searched class. */
export interface FoundItem {
  /** `${session}:${iid}` — stable for the server run. React key and selection id. */
  id: string;
  /** The mod's per-mission item id. Restarts at 1 every mission, hence `session`. */
  iid: number;
  cls: string;
  displayName: string | null;
  /** World position. For an item inside something, the position of its hierarchy ROOT. */
  pos: [number, number, number];
  where: ItemWhere;
  rootKind: ItemRootKind;
  rootCls: string | null;
  /** steam64 of the carrying player. Null for an AI or a body, which have no identity. */
  holderId: string | null;
  holderName: string | null;
  health01: number | null;
  /** 0 = pristine .. 4 = ruined. */
  healthLevel: number | null;
  damageState: DamageState;
  quantity: number | null;
  quantityMax: number | null;
  /**
   * Seconds remaining at `ItemFindResult.at`. It is the ROOT's lifetime — that is
   * what governs despawn. Null = does not despawn while carried, or unknown.
   */
  lifetime: number | null;
  lifetimeMax: number | null;
  /** ms epoch on the BACKEND's clock; compare against `at`, not the browser's clock. */
  expiresAt: number | null;
  origin: ItemOrigin;
  /** ms epoch the entity was instantiated in the current server run; null when unknown. */
  bornAt: number | null;
  /** Seconds since the lifetime was last topped up (lifetimeMax - lifetime). */
  lifetimeRefreshedAgo: number | null;
  /** Never handled by a player since it spawned. */
  fresh: boolean;
  /**
   * Class names of the item's DIRECT attachments — an optic on a rifle, not the
   * battery in the optic. The mod lists at most 12; `attachmentCount` is the total.
   *
   * These four are filled in by `normalizeFoundItem` when the answer lands, so a
   * backend or mod that predates them reads as "nothing attached, not a container".
   */
  attachments: string[];
  /** Total direct attachments; never less than `attachments.length`. */
  attachmentCount: number;
  /** Class names of the FIRST 5 items directly in the item's cargo. */
  cargo: string[];
  /**
   * Total items directly in its cargo. `null` = not a container (or a mod too old
   * to say); `0` = a container with nothing in it. The two are not the same thing
   * and are never drawn the same way.
   */
  cargoCount: number | null;
}

export interface ItemFindClass {
  cls: string;
  /** How many exist on the server. */
  total: number;
  /** How many of them are in `items` (the mod caps a class at `itemFindMax`). */
  shown: number;
  truncated: boolean;
}

export interface ItemFindResult {
  /** The game server's mission session. Item ids are only meaningful within it. */
  session: string;
  /** ms epoch the backend received the mod's answer. */
  at: number;
  serverStartedAt: number | null;
  classes: ItemFindClass[];
  items: FoundItem[];
}

export type ItemActionKind = 'resetLifetime' | 'repair' | 'delete' | 'expire' | 'setHealthLevel';

/**
 * Per-item outcome of a bulk action:
 *  - `missing` the object no longer exists (despawned, already deleted);
 *  - `skipped` the mod declined — `expire` only applies to an item lying in the world.
 */
export type ItemActionStatus = 'ok' | 'missing' | 'skipped' | 'failed';

/**
 * A 200 from POST /api/items/action. `done + missing + skipped + failed` always
 * equals `requested`, which counts DISTINCT iids. `ok: false` with a 200 means the
 * mod ran the job and refused or failed part of it — the counts still say what
 * happened, so it is reported, not treated as a transport error.
 */
export interface ItemActionResult {
  ok: boolean;
  action: ItemActionKind;
  requested: number;
  done: number;
  missing: number;
  skipped: number;
  failed: number;
  /**
   * How many of `failed` the mod's answer did not account for. They may in fact
   * have been changed — what they are not is confirmed.
   */
  unreported?: number;
  results: { iid: number; status: ItemActionStatus }[];
}
