import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as ingest from '../../server/ingest-store.js';

/**
 * The command queue is how an operator's action reaches the game. The property
 * pinned here is the one a bulk delete depends on: a command nobody is waiting for
 * any more must never be handed to the mod, however much later the mod polls.
 */

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60 * 1000;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    // The queue is a module singleton; empty it so cases do not see each other's commands.
    ingest._resetCommandsForTest();
});

afterEach(() => {
    vi.useRealTimers();
});

const advance = (ms) => vi.setSystemTime(Date.now() + ms);

describe('commands without a ttl (every pre-1.6.0 caller)', () => {
    it('are delivered once, in order, and marked sent', () => {
        const a = ingest.enqueueCommand('broadcast', { message: 'hi' });
        const b = ingest.enqueueCommand('kick', { playerId: '1', reason: 'x' });

        expect(ingest.takePendingCommands()).toEqual([
            { id: a.id, type: 'broadcast', args: { message: 'hi' } },
            { id: b.id, type: 'kick', args: { playerId: '1', reason: 'x' } },
        ]);
        expect(ingest.getCommand(a.id).status).toBe('sent');
        // At most once: a second poll gets nothing.
        expect(ingest.takePendingCommands()).toEqual([]);
    });

    it('never expire, however long the mod stays away', () => {
        const cmd = ingest.enqueueCommand('broadcast', { message: 'hi' });
        expect(cmd.expiresAt).toBe(0);

        advance(6 * 60 * MIN);
        expect(ingest.getCommand(cmd.id).status).toBe('pending');
        expect(ingest.takePendingCommands().map(c => c.id)).toEqual([cmd.id]);
    });

    it('treat a missing, zero or nonsensical ttl as no ttl', () => {
        for (const opts of [undefined, null, {}, { ttlMs: 0 }, { ttlMs: -5 }, { ttlMs: 'soon' }]) {
            expect(ingest.enqueueCommand('broadcast', {}, opts).expiresAt).toBe(0);
        }
    });

    it('complete with the acked result', () => {
        const cmd = ingest.enqueueCommand('kick', { playerId: '1' });
        ingest.takePendingCommands();
        expect(ingest.ackCommand(cmd.id, 'player_not_found')).toBe(true);
        expect(ingest.getCommand(cmd.id)).toMatchObject({ status: 'done', result: 'player_not_found' });
        expect(ingest.ackCommand(9999, 'ok')).toBe(false);
    });
});

describe('commands with a ttl', () => {
    it('are delivered while still inside it', () => {
        const cmd = ingest.enqueueCommand('itemAction', { action: 'delete' }, { ttlMs: 15000 });
        expect(cmd.expiresAt).toBe(T0 + 15000);

        advance(14999);
        expect(ingest.takePendingCommands()).toEqual([
            { id: cmd.id, type: 'itemAction', args: { action: 'delete' } },
        ]);
        expect(ingest.getCommand(cmd.id).status).toBe('sent');
    });

    it('are never delivered once it has passed, and read as done/expired', () => {
        const cmd = ingest.enqueueCommand('itemAction', { action: 'delete' }, { ttlMs: 15000 });

        advance(15000);
        expect(ingest.takePendingCommands()).toEqual([]);
        expect(ingest.getCommand(cmd.id)).toMatchObject({
            status: 'done',
            result: 'expired',
            sentAt: 0,
            ackedAt: T0 + 15000,
        });

        // ...and stays undeliverable on every later poll.
        advance(60 * MIN);
        expect(ingest.takePendingCommands()).toEqual([]);
    });

    it('expire for a waiter even if the mod never polls again', () => {
        // The mod going away is exactly when this matters: there is no poll to
        // notice the expiry, so reading the command has to.
        const cmd = ingest.enqueueCommand('itemAction', {}, { ttlMs: 15000 });

        advance(14000);
        expect(ingest.getCommand(cmd.id).status).toBe('pending');
        advance(1000);
        expect(ingest.getCommand(cmd.id)).toMatchObject({ status: 'done', result: 'expired' });
    });

    it('only hold back the expired ones in a mixed queue', () => {
        const stale = ingest.enqueueCommand('itemAction', { n: 1 }, { ttlMs: 1000 });
        const forever = ingest.enqueueCommand('broadcast', { n: 2 });
        advance(5000);
        const fresh = ingest.enqueueCommand('findItems', { n: 3 }, { ttlMs: 15000 });

        expect(ingest.takePendingCommands().map(c => c.id)).toEqual([forever.id, fresh.id]);
        expect(ingest.getCommand(stale.id).result).toBe('expired');
    });

    it('do not expire once handed over — the outcome is the mod\'s to report', () => {
        const cmd = ingest.enqueueCommand('itemAction', {}, { ttlMs: 15000 });
        ingest.takePendingCommands();

        advance(60000);
        expect(ingest.getCommand(cmd.id).status).toBe('sent');
        ingest.ackCommand(cmd.id, { result: 'ok' });
        expect(ingest.getCommand(cmd.id)).toMatchObject({ status: 'done', result: { result: 'ok' } });
    });
});

describe('cancelCommand', () => {
    it('withdraws a command the mod has not taken, for good', () => {
        const cmd = ingest.enqueueCommand('findItems', { classes: ['AKM'] }, { ttlMs: 15000 });

        expect(ingest.cancelCommand(cmd.id)).toBe(true);
        expect(ingest.getCommand(cmd.id)).toMatchObject({ status: 'done', result: 'expired' });
        expect(ingest.takePendingCommands()).toEqual([]);
    });

    it('refuses once the command has been sent or finished', () => {
        const cmd = ingest.enqueueCommand('itemAction', {}, { ttlMs: 15000 });
        ingest.takePendingCommands();
        expect(ingest.cancelCommand(cmd.id)).toBe(false);
        expect(ingest.getCommand(cmd.id).status).toBe('sent');

        ingest.ackCommand(cmd.id, 'ok');
        expect(ingest.cancelCommand(cmd.id)).toBe(false);
        expect(ingest.getCommand(cmd.id).result).toBe('ok');
        expect(ingest.cancelCommand(12345)).toBe(false);
    });
});

describe('pruning', () => {
    const ids = () => ingest.listCommands().map(c => c.id);

    it('evicts an expired command that was never polled for', () => {
        const cmd = ingest.enqueueCommand('itemAction', {}, { ttlMs: 15000 });

        // Past its expiry but inside the retention window: completed, still readable
        // (a waiter may be polling for the word "expired").
        advance(MIN);
        const next = ingest.enqueueCommand('broadcast', {});
        expect(ids()).toEqual([cmd.id, next.id]);
        expect(ingest.listCommands()[0]).toMatchObject({ status: 'done', result: 'expired' });

        // Past retention, measured from the expiry rather than from whenever
        // something happened to look: gone.
        advance(5 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).not.toContain(cmd.id);
    });

    it('evicts acked commands after the retention window, as before', () => {
        const cmd = ingest.enqueueCommand('kick', {});
        ingest.takePendingCommands();
        ingest.ackCommand(cmd.id, 'ok');

        advance(4 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).toContain(cmd.id);

        advance(2 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).not.toContain(cmd.id);
    });

    it('evicts a sent command that was never acked, but only after a generous age', () => {
        const orphan = ingest.enqueueCommand('scanItems', {});
        ingest.takePendingCommands();

        // Well past the retention of a finished command, an un-acked one is kept:
        // a slow ack must still find it.
        advance(30 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).toContain(orphan.id);

        advance(31 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).not.toContain(orphan.id);
        // And a late ack for it is refused rather than resurrecting anything.
        expect(ingest.ackCommand(orphan.id, 'ok')).toBe(false);
    });

    it('keeps a pending no-ttl command indefinitely', () => {
        const cmd = ingest.enqueueCommand('broadcast', {});
        advance(24 * 60 * MIN);
        ingest.enqueueCommand('broadcast', {});
        expect(ids()).toContain(cmd.id);
    });
});
