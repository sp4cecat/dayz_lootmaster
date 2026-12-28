import { useCallback, useRef, useState } from 'react';
import type {
  FoundItem, ItemActionKind, ItemActionResult, ItemFindResult,
} from '@/types/items';
import { apiFetch } from '@/utils/api';
import {
  ITEM_ACTION_MAX_TARGETS, itemFinderMessage, mergeItemActionResults, normalizeFoundItem,
  sanitizeItemClasses,
} from '@/utils/itemFinder';

/** A failed search or action, with the contract's `reason` kept for the UI to branch on. */
export interface ItemFinderProblem {
  message: string;
  /** `stale_session`, `mod_offline`, … — null when the server gave none. */
  reason: string | null;
  /** HTTP status; null when the backend could not be reached at all. */
  status: number | null;
}

export type ItemActionOutcome =
  | { ok: true; result: ItemActionResult }
  /** `partial` is what earlier batches of a large action did before this one failed. */
  | { ok: false; error: ItemFinderProblem; partial: ItemActionResult | null };

export interface ItemActionOptions {
  /** `setHealthLevel` only: 0 pristine .. 4 ruined. */
  level?: number;
  /** `expire` only: the remaining lifetime to set. */
  seconds?: number;
}

const UNREACHABLE: ItemFinderProblem = {
  message: 'Error connecting to server.', reason: null, status: null,
};

async function problemFrom(op: 'find' | 'action', res: Response): Promise<ItemFinderProblem> {
  let serverMsg: string | null = null;
  let reason: string | null = null;
  try {
    const body = await res.json();
    serverMsg = body && typeof body.error === 'string' ? body.error : null;
    reason = body && typeof body.reason === 'string' ? body.reason : null;
  } catch { /* no JSON body */ }
  return { message: itemFinderMessage(op, res.status, reason, serverMsg), reason, status: res.status };
}

/**
 * The item finder's map-wide search, and the bulk actions on what it finds.
 *
 * It talks to the companion mod through the backend and to nothing else: no CF
 * Tools call, so the screen works on a server with no CF Tools binding at all.
 *
 * On demand and never polled: a search walks the companion mod's whole index for
 * the class, and the answer is a point-in-time list the admin then acts on. What
 * does move between searches — the despawn countdown — is computed locally from
 * `expiresAt`, so it costs the game server nothing.
 *
 * Neither route takes X-Profile-ID: they are mod-sourced and profile-independent.
 */
export function useItemFinder() {
  const [result, setResult] = useState<ItemFindResult | null>(null);
  const [classes, setClasses] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ItemFinderProblem | null>(null);
  /**
   * Backend clock minus browser clock, in ms, measured when the answer landed.
   * `expiresAt` and `bornAt` are stamped by the backend, so a countdown that
   * subtracted the browser's `Date.now()` directly would be off by however far
   * the two machines disagree. Add this to `Date.now()` first.
   */
  const [clockOffset, setClockOffset] = useState(0);

  // A slow answer must not overwrite a newer search, nor resurrect a cleared one.
  const seq = useRef(0);
  const classesRef = useRef<string[]>([]);
  const sessionRef = useRef<string | null>(null);

  const search = useCallback(async (wanted: string[]): Promise<ItemFindResult | null> => {
    // The route 400s on anything that is not a bare classname, so never send one.
    const list = sanitizeItemClasses(wanted);
    if (list.length === 0) return null;
    const mine = ++seq.current;
    classesRef.current = list;
    setClasses(list);
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      list.forEach(c => params.append('cls', c));
      const res = await apiFetch(`/api/items/find?${params.toString()}`);
      if (mine !== seq.current) return null;
      if (!res.ok) {
        setError(await problemFrom('find', res));
        return null;
      }
      const body = (await res.json()) as ItemFindResult;
      if (mine !== seq.current) return null;
      // Attachments and cargo are newer than the route: settle them here, once, so
      // nothing downstream has to ask whether the mod was old enough to omit them.
      const found: ItemFindResult = {
        ...body,
        items: Array.isArray(body.items) ? body.items.map(normalizeFoundItem) : [],
      };
      sessionRef.current = found.session;
      setClockOffset(found.at - Date.now());
      setResult(found);
      return found;
    } catch {
      if (mine === seq.current) setError(UNREACHABLE);
      return null;
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  /** Re-run the last search. */
  const refresh = useCallback(() => search(classesRef.current), [search]);

  const clear = useCallback(() => {
    seq.current += 1;
    classesRef.current = [];
    sessionRef.current = null;
    setClasses([]);
    setResult(null);
    setError(null);
    setLoading(false);
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  /**
   * Apply one action to a set of found items.
   *
   * The session travels with every request: item ids restart at 1 each mission, so
   * the backend refuses (`stale_session`) rather than let a selection made before a
   * restart resolve to some other object. The list is refreshed after anything
   * that was applied; after a refusal it is left alone, so the admin can see what
   * the selection was and choose to search again.
   */
  const runAction = useCallback(async (
    action: ItemActionKind, items: Pick<FoundItem, 'cls' | 'iid'>[], opts: ItemActionOptions = {},
  ): Promise<ItemActionOutcome> => {
    const session = sessionRef.current;
    if (!session || items.length === 0) {
      return {
        ok: false, partial: null,
        error: { message: 'Search for items first.', reason: null, status: null },
      };
    }
    setBusy(true);
    setError(null);
    let merged: ItemActionResult | null = null;
    let problem: ItemFinderProblem | null = null;
    try {
      for (let i = 0; i < items.length && !problem; i += ITEM_ACTION_MAX_TARGETS) {
        const targets = items.slice(i, i + ITEM_ACTION_MAX_TARGETS).map(t => ({ cls: t.cls, iid: t.iid }));
        const body: Record<string, unknown> = { action, session, targets };
        if (action === 'setHealthLevel' && opts.level != null) body.level = opts.level;
        if (action === 'expire' && opts.seconds != null) body.seconds = opts.seconds;
        try {
          const res = await apiFetch('/api/items/action', {
            method: 'POST',
            // apiFetch sets no Content-Type of its own.
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) problem = await problemFrom('action', res);
          else merged = mergeItemActionResults(merged, (await res.json()) as ItemActionResult);
        } catch {
          problem = UNREACHABLE;
        }
      }
    } finally {
      setBusy(false);
    }

    // Anything applied has changed the world; re-read it — including a 200 with
    // `ok: false`, where the mod ran the job and failed part of it. A stale session
    // is the exception: every id in hand is void, and silently swapping in the new
    // run's list would hide why the action did nothing. A refusal with nothing
    // applied (`expired`, `mod_offline`) leaves the list as it was.
    if (merged && problem?.reason !== 'stale_session') await refresh();
    if (problem) {
      // After the refresh, which clears the error slot on its way in.
      setError(problem);
      return { ok: false, error: problem, partial: merged };
    }
    return { ok: true, result: merged as ItemActionResult };
  }, [refresh]);

  return {
    result, classes, loading, busy, error, clockOffset,
    search, refresh, clear, runAction, dismissError,
  };
}

export type ItemFinder = ReturnType<typeof useItemFinder>;

export default useItemFinder;
