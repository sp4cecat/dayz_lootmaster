import { describe, it, expect } from 'vitest';
import {
    ITEM_ACTIONS,
    MAX_ACTION_TARGETS,
    MAX_FOUND_ATTACHMENTS,
    MAX_FOUND_CARGO,
    parseFindQuery,
    classifyFindAck,
    normalizeFindResult,
    validateActionRequest,
    summariseActionAck,
    actionAckOutcome,
    actionAuditDetail,
} from '../../server/item-finder.js';

/**
 * The finder's results drive a bulk delete, so the rules worth pinning are the ones
 * about what is NOT claimed: a sentinel is never a reading, a row that cannot be
 * identified or placed is dropped rather than drawn, and an item the mod's ack says
 * nothing about is never counted as done.
 */

const AT = Date.UTC(2026, 11, 28, 12, 0, 0);
const SESSION = 's-1a2b3c';

/** A ground item as the mod sends it: every member present, sentinels where n/a. */
const wireItem = (over = {}) => ({
    iid: 7,
    cls: 'AKM',
    pos: [7500.5, 301.25, 2500.75],
    where: 'ground',
    rootKind: 'self',
    rootCls: '',
    holderId: '',
    holderName: '',
    health01: 0.82,
    healthLevel: 1,
    quantity: -1,
    quantityMax: -1,
    life: 3000,
    lifeMax: 3600,
    bornAge: 1200,
    origin: 1,
    fresh: 1,
    att: [],
    attCount: 0,
    cargo: [],
    cargoCount: -1,
    ...over,
});

const wireFind = (over = {}) => ({
    result: 'ok',
    session: SESSION,
    uptime: 7200,
    classes: ['AKM'],
    totals: [1],
    items: [wireItem()],
    ...over,
});

const names = { AKM: 'KA-M', Mag_AKM_30Rnd: '30rd KA-M Mag' };
const displayNameOf = (cls) => names[cls];

const find = (over, requested) => normalizeFindResult(wireFind(over), AT, displayNameOf, requested);
const one = (over) => find({ items: [wireItem(over)] }).items[0];

describe('parseFindQuery', () => {
    const parse = (qs) => parseFindQuery(new URLSearchParams(qs));

    it('accepts one or two classes', () => {
        expect(parse('cls=AKM')).toEqual({ ok: true, classes: ['AKM'] });
        expect(parse('cls=AKM&cls=Mag_AKM_30Rnd')).toEqual({ ok: true, classes: ['AKM', 'Mag_AKM_30Rnd'] });
    });

    it('trims, and drops empty values', () => {
        expect(parse('cls=%20AKM%20&cls=&cls=%20')).toEqual({ ok: true, classes: ['AKM'] });
    });

    it('de-duplicates case-insensitively, keeping the first spelling', () => {
        expect(parse('cls=AKM&cls=akm&cls=Akm')).toEqual({ ok: true, classes: ['AKM'] });
        // Three params, two distinct classes: still a legal search.
        expect(parse('cls=AKM&cls=M4A1&cls=akm')).toEqual({ ok: true, classes: ['AKM', 'M4A1'] });
    });

    it('rejects no class at all', () => {
        expect(parse('').ok).toBe(false);
        expect(parse('cls=').ok).toBe(false);
        expect(parse('class=AKM').ok).toBe(false);
        expect(parseFindQuery(null).ok).toBe(false);
    });

    it('rejects more than two distinct classes', () => {
        const r = parse('cls=AKM&cls=M4A1&cls=SKS');
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/at most 2/i);
    });

    it('rejects anything that is not a config identifier', () => {
        for (const bad of ['AK M', 'AKM;done=99', 'a,b', '../x', 'x'.repeat(129)]) {
            expect(parse(`cls=${encodeURIComponent(bad)}`).ok).toBe(false);
        }
    });
});

describe('classifyFindAck', () => {
    it('reads an index answer as ok', () => {
        expect(classifyFindAck(wireFind())).toBe('ok');
        // `result` is new in 1.6.0 and nothing else depends on it being there.
        expect(classifyFindAck(wireFind({ result: undefined }))).toBe('ok');
    });

    it('reads the bare "ignored" of a pre-1.6.0 mod as unsupported', () => {
        expect(classifyFindAck('ignored')).toBe('unsupported');
    });

    it('reads a switched-off index as disabled', () => {
        expect(classifyFindAck({ result: 'disabled', session: SESSION, items: [] })).toBe('disabled');
        expect(classifyFindAck('disabled')).toBe('disabled');
    });

    it('reads our own queue\'s withdrawal as expired', () => {
        expect(classifyFindAck('expired')).toBe('expired');
    });

    it('does not guess at anything else', () => {
        for (const raw of [null, undefined, 42, [], 'ok', 'error', { result: 'error' }]) {
            expect(classifyFindAck(raw)).toBe('bad_response');
        }
    });
});

describe('normalizeFindResult — envelope', () => {
    it('produces the documented shape for a plain ground item', () => {
        expect(find()).toEqual({
            session: SESSION,
            at: AT,
            serverStartedAt: AT - 7200 * 1000,
            classes: [{ cls: 'AKM', total: 1, shown: 1, truncated: false }],
            items: [{
                id: `${SESSION}:7`,
                iid: 7,
                cls: 'AKM',
                displayName: 'KA-M',
                pos: [7500.5, 301.25, 2500.75],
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
                lifetime: 3000,
                lifetimeMax: 3600,
                expiresAt: AT + 3000 * 1000,
                origin: 'ce',
                bornAt: AT - 1200 * 1000,
                lifetimeRefreshedAgo: 600,
                fresh: true,
                attachments: [],
                attachmentCount: 0,
                cargo: [],
                cargoCount: null,
            }],
        });
    });

    it('is unusable without a session, a receive time or an object', () => {
        expect(find({ session: '' })).toBeNull();
        expect(find({ session: undefined })).toBeNull();
        expect(normalizeFindResult(wireFind(), NaN, displayNameOf)).toBeNull();
        expect(normalizeFindResult(null, AT, displayNameOf)).toBeNull();
        expect(normalizeFindResult('ignored', AT, displayNameOf)).toBeNull();
        expect(normalizeFindResult([], AT, displayNameOf)).toBeNull();
    });

    it('leaves serverStartedAt null when uptime is unknown', () => {
        expect(find({ uptime: -1 }).serverStartedAt).toBeNull();
        expect(find({ uptime: undefined }).serverStartedAt).toBeNull();
        expect(find({ uptime: 0 }).serverStartedAt).toBe(AT);
    });

    it('survives a missing display-name lookup', () => {
        expect(normalizeFindResult(wireFind(), AT).items[0].displayName).toBeNull();
        expect(one({}).displayName).toBe('KA-M');
        expect(find({ classes: ['Nope'], items: [wireItem({ cls: 'Nope' })] }).items[0].displayName).toBeNull();
    });
});

describe('normalizeFindResult — classes and truncation', () => {
    it('reports total, shown and truncation per class', () => {
        const r = find({
            classes: ['AKM', 'Mag_AKM_30Rnd'],
            totals: [1500, 2],
            items: [
                wireItem({ iid: 1 }),
                wireItem({ iid: 2 }),
                wireItem({ iid: 3, cls: 'Mag_AKM_30Rnd' }),
                wireItem({ iid: 4, cls: 'Mag_AKM_30Rnd' }),
            ],
        });
        expect(r.classes).toEqual([
            { cls: 'AKM', total: 1500, shown: 2, truncated: true },
            { cls: 'Mag_AKM_30Rnd', total: 2, shown: 2, truncated: false },
        ]);
    });

    it('keeps a class that matched nothing, with zeroes', () => {
        const r = find({ classes: ['AKM', 'M4A1'], totals: [1, 0] });
        expect(r.classes[1]).toEqual({ cls: 'M4A1', total: 0, shown: 0, truncated: false });
    });

    it('answers in the order and spelling of the request, not of the mod\'s echo', () => {
        // The mod's index is keyed by lowercased classname, so the echo and even the
        // totals' order are its own. The consumer joins on what IT asked for.
        const r = find({
            classes: ['mag_akm_30rnd', 'akm'],
            totals: [9, 5],
            items: [wireItem({ iid: 1, cls: 'AKM' }), wireItem({ iid: 2, cls: 'Mag_AKM_30Rnd' })],
        }, ['AKM', 'Mag_AKM_30Rnd']);

        expect(r.classes).toEqual([
            { cls: 'AKM', total: 5, shown: 1, truncated: true },
            { cls: 'Mag_AKM_30Rnd', total: 9, shown: 1, truncated: true },
        ]);
        expect(r.items.map(i => i.cls)).toEqual(['AKM', 'Mag_AKM_30Rnd']);
    });

    it('rewrites item spelling to the request\'s, and still finds the display name', () => {
        const r = find({ classes: ['akm'], totals: [2], items: [wireItem({ iid: 1 }), wireItem({ iid: 2 })] }, ['akm']);
        expect(r.items.map(i => i.cls)).toEqual(['akm', 'akm']);
        // 'akm' is not a catalog key; the game's own spelling on the row is.
        expect(r.items.map(i => i.displayName)).toEqual(['KA-M', 'KA-M']);
    });

    it('never reports a total below what it shows, or invents one it was not given', () => {
        expect(find({ totals: [0] }).classes[0]).toEqual({ cls: 'AKM', total: 1, shown: 1, truncated: false });
        expect(find({ totals: [-1] }).classes[0]).toEqual({ cls: 'AKM', total: 1, shown: 1, truncated: false });
        expect(find({ totals: [] }).classes[0]).toEqual({ cls: 'AKM', total: 1, shown: 1, truncated: false });
        expect(find({ totals: undefined }).classes[0].total).toBe(1);
    });

    it('shows a dropped row as truncation rather than hiding it', () => {
        const r = find({ totals: [2], items: [wireItem({ iid: 1 }), wireItem({ iid: 0 })] });
        expect(r.classes[0]).toEqual({ cls: 'AKM', total: 2, shown: 1, truncated: true });
    });
});

describe('normalizeFindResult — rows that are dropped, not guessed at', () => {
    const kept = (over) => find({ items: [wireItem(over)] }).items.length;

    it('drops a row with no usable iid', () => {
        for (const iid of [0, -1, 1.5, '7', null, undefined, NaN, 2 ** 31]) {
            expect(kept({ iid })).toBe(0);
        }
    });

    it('drops a row with no usable position', () => {
        for (const pos of [null, undefined, [], [7500], ['a', 'b', 'c'], {}, 'nowhere']) {
            expect(kept({ pos })).toBe(0);
        }
    });

    it('drops a row with no class, or one nobody searched for', () => {
        expect(kept({ cls: '' })).toBe(0);
        expect(kept({ cls: undefined })).toBe(0);
        expect(kept({ cls: 'M4A1' })).toBe(0);
    });

    it('drops a row whose location it cannot describe', () => {
        expect(kept({ where: '' })).toBe(0);
        expect(kept({ where: 'orbit' })).toBe(0);
        expect(kept({ rootKind: '' })).toBe(0);
        expect(kept({ rootKind: 'building' })).toBe(0);
    });

    it('drops non-objects and repeated iids, keeping the first', () => {
        const r = find({
            totals: [3],
            items: [null, 'x', 7, wireItem({ iid: 5, life: 100 }), wireItem({ iid: 5, life: 200 })],
        });
        expect(r.items).toHaveLength(1);
        expect(r.items[0].lifetime).toBe(100);
    });

    it('tolerates a missing or malformed items list', () => {
        expect(find({ items: undefined }).items).toEqual([]);
        expect(find({ items: 'none' }).items).toEqual([]);
        expect(find({ items: undefined }).classes[0]).toEqual({ cls: 'AKM', total: 1, shown: 0, truncated: true });
    });
});

describe('normalizeFindResult — sentinel collapse', () => {
    it('collapses every numeric -1 to null', () => {
        const it = one({
            health01: -1, healthLevel: -1, quantity: -1, quantityMax: -1,
            life: -1, lifeMax: -1, bornAge: -1,
        });
        expect(it).toMatchObject({
            health01: null,
            healthLevel: null,
            damageState: 'unknown',
            quantity: null,
            quantityMax: null,
            lifetime: null,
            lifetimeMax: null,
            expiresAt: null,
            bornAt: null,
            lifetimeRefreshedAgo: null,
        });
    });

    it('collapses every empty string to null', () => {
        const it = one({ where: 'cargo', rootKind: 'container', rootCls: '', holderId: '', holderName: '  ' });
        expect(it).toMatchObject({ rootCls: null, holderId: null, holderName: null });
    });

    it('treats absent fields exactly like their sentinels', () => {
        const bare = { iid: 9, cls: 'AKM', pos: [1, 2, 3], where: 'ground', rootKind: 'self' };
        expect(find({ items: [bare] }).items[0]).toEqual({
            id: `${SESSION}:9`,
            iid: 9,
            cls: 'AKM',
            displayName: 'KA-M',
            pos: [1, 2, 3],
            where: 'ground',
            rootKind: 'self',
            rootCls: null,
            holderId: null,
            holderName: null,
            health01: null,
            healthLevel: null,
            damageState: 'unknown',
            quantity: null,
            quantityMax: null,
            lifetime: null,
            lifetimeMax: null,
            expiresAt: null,
            origin: 'script',
            bornAt: null,
            lifetimeRefreshedAgo: null,
            fresh: false,
            attachments: [],
            attachmentCount: 0,
            cargo: [],
            cargoCount: null,
        });
    });

    it('keeps a real zero as a reading', () => {
        const it = one({ health01: 0, healthLevel: 0, quantity: 0, quantityMax: 0, life: 0, lifeMax: 0, bornAge: 0 });
        expect(it).toMatchObject({
            health01: 0,
            healthLevel: 0,
            damageState: 'pristine',
            quantity: 0,
            quantityMax: 0,
            lifetime: 0,
            lifetimeMax: 0,
            expiresAt: AT,
            bornAt: AT,
            lifetimeRefreshedAgo: 0,
        });
    });

    it('maps health levels to damage states and refuses the ones that are not levels', () => {
        const states = [0, 1, 2, 3, 4].map(healthLevel => one({ healthLevel }).damageState);
        expect(states).toEqual(['pristine', 'worn', 'damaged', 'badly_damaged', 'ruined']);
        for (const healthLevel of [5, 1.5, '2', null]) {
            expect(one({ healthLevel })).toMatchObject({ healthLevel: null, damageState: 'unknown' });
        }
    });

    it('does not derive a damage state from health01 alone', () => {
        // The level thresholds are per-class config; a percentage is not a level.
        expect(one({ healthLevel: -1, health01: 0.05 })).toMatchObject({ health01: 0.05, damageState: 'unknown' });
    });

    it('caps health01 at 1', () => {
        expect(one({ health01: 1.0000001 }).health01).toBe(1);
    });

    it('reads Enforce bools as 1/0', () => {
        expect(one({ fresh: 1 }).fresh).toBe(true);
        expect(one({ fresh: 0 }).fresh).toBe(false);
        expect(one({ fresh: true }).fresh).toBe(true);
        expect(one({ fresh: false }).fresh).toBe(false);
        // -1 is "unknown" on the action log's `fresh`; here it must not read as true.
        expect(one({ fresh: -1 }).fresh).toBe(false);
        expect(one({ fresh: undefined }).fresh).toBe(false);
    });
});

describe('normalizeFindResult — time arithmetic', () => {
    it('anchors expiresAt and bornAt to the receive time', () => {
        const it = one({ life: 90.5, lifeMax: 14400, bornAge: 45 });
        expect(it.expiresAt).toBe(AT + 90500);
        expect(it.bornAt).toBe(AT - 45000);
        expect(it.lifetime).toBe(90.5);
    });

    it('gives no expiry to an item the CE is not counting down', () => {
        // Carried by a player: life is -1 even though the class has a lifetime.
        const it = one({ where: 'cargo', rootKind: 'player', rootCls: 'SurvivorM_Mirek', life: -1, lifeMax: 3600 });
        expect(it).toMatchObject({ lifetime: null, expiresAt: null, lifetimeMax: 3600, lifetimeRefreshedAgo: null });
    });

    it('reports lifetimeRefreshedAgo only when both ends are known and it is not negative', () => {
        expect(one({ life: 3000, lifeMax: 3600 }).lifetimeRefreshedAgo).toBe(600);
        expect(one({ life: 3600, lifeMax: 3600 }).lifetimeRefreshedAgo).toBe(0);
        expect(one({ life: 3000, lifeMax: -1 }).lifetimeRefreshedAgo).toBeNull();
        expect(one({ life: -1, lifeMax: 3600 }).lifetimeRefreshedAgo).toBeNull();
        // Remaining above the configured maximum (a flag-refreshed base part).
        expect(one({ life: 4000, lifeMax: 3600 }).lifetimeRefreshedAgo).toBeNull();
    });
});

describe('normalizeFindResult — origin', () => {
    it('maps the four wire values', () => {
        expect(one({ origin: 0 }).origin).toBe('script');
        expect(one({ origin: 1 }).origin).toBe('ce');
        expect(one({ origin: 2 }).origin).toBe('storage');
        expect(one({ origin: 3 }).origin).toBe('character');
    });

    it('falls back to script for anything unrecognised', () => {
        for (const origin of [-1, 4, 1.5, '1x', null, undefined]) {
            expect(one({ origin }).origin).toBe('script');
        }
    });

    it('gives bornAt for EVERY origin when bornAge is known', () => {
        // "Instantiated this run": server start for 'storage', login for 'character'.
        for (const origin of [0, 1, 2, 3]) {
            expect(one({ origin, bornAge: 300 }).bornAt).toBe(AT - 300000);
        }
    });

    it('leaves bornAt null only when bornAge is unknown', () => {
        for (const origin of [0, 1, 2, 3]) {
            expect(one({ origin, bornAge: -1 }).bornAt).toBeNull();
        }
    });

    it('still carries serverStartedAt and lifetimeRefreshedAgo beside a stored item', () => {
        const r = find({ uptime: 7200, items: [wireItem({ origin: 2, bornAge: 7195, life: 1000, lifeMax: 3888000 })] });
        expect(r.serverStartedAt).toBe(AT - 7200000);
        expect(r.items[0]).toMatchObject({
            origin: 'storage',
            bornAt: AT - 7195000,
            lifetimeRefreshedAgo: 3887000,
        });
    });
});

describe('normalizeFindResult — where the item is', () => {
    it('describes an item in a container', () => {
        const it = one({ where: 'cargo', rootKind: 'container', rootCls: 'SeaChest' });
        expect(it).toMatchObject({ where: 'cargo', rootKind: 'container', rootCls: 'SeaChest', holderId: null });
    });

    it('describes an item on a player', () => {
        const it = one({
            where: 'hands', rootKind: 'player', rootCls: 'SurvivorM_Mirek',
            holderId: '76561198012345678', holderName: 'Mirek', life: -1,
        });
        expect(it).toMatchObject({
            where: 'hands',
            rootKind: 'player',
            rootCls: 'SurvivorM_Mirek',
            holderId: '76561198012345678',
            holderName: 'Mirek',
        });
    });

    it('keeps an item held by a character with no identity (an AI or a body)', () => {
        const r = find({
            items: [wireItem({
                where: 'attachment', rootKind: 'player', rootCls: 'eAI_SurvivorM_Boris',
                holderId: '', holderName: '', life: -1,
            })],
        });
        expect(r.items).toHaveLength(1);
        expect(r.items[0]).toMatchObject({
            rootKind: 'player',
            rootCls: 'eAI_SurvivorM_Boris',
            holderId: null,
            holderName: null,
        });
    });

    it('gives a ground item no root class even if the mod sends one', () => {
        expect(one({ rootKind: 'self', rootCls: 'AKM' }).rootCls).toBeNull();
    });
});

describe('normalizeFindResult — what the item carries', () => {
    const carried = (over) => {
        const { attachments, attachmentCount, cargo, cargoCount } = one(over);
        return { attachments, attachmentCount, cargo, cargoCount };
    };
    const classes = (n, prefix = 'Item') => Array.from({ length: n }, (_, i) => `${prefix}_${i + 1}`);

    it('reports attachments and cargo with their totals', () => {
        expect(carried({
            att: ['AK_WoodBttstck', 'AK_WoodHndgrd', 'Mag_AKM_30Rnd'],
            attCount: 3,
            cargo: ['Rag', 'BandageDressing'],
            cargoCount: 2,
        })).toEqual({
            attachments: ['AK_WoodBttstck', 'AK_WoodHndgrd', 'Mag_AKM_30Rnd'],
            attachmentCount: 3,
            cargo: ['Rag', 'BandageDressing'],
            cargoCount: 2,
        });
    });

    it('keeps the totals when the lists are only a sample of them', () => {
        expect(carried({ att: classes(12), attCount: 31, cargo: classes(5), cargoCount: 64 })).toEqual({
            attachments: classes(12),
            attachmentCount: 31,
            cargo: classes(5),
            cargoCount: 64,
        });
    });

    it('keeps repeats: five of one class in a bag is five entries', () => {
        expect(carried({ cargo: ['Rag', 'Rag', 'Rag'], cargoCount: 3 }).cargo).toEqual(['Rag', 'Rag', 'Rag']);
        expect(carried({ att: ['Nail', 'Nail'], attCount: 2 }).attachments).toEqual(['Nail', 'Nail']);
    });

    it('defaults all four for a 1.6.0 mod, which sends none of them', () => {
        const old = { att: undefined, attCount: undefined, cargo: undefined, cargoCount: undefined };
        expect(carried(old)).toEqual({ attachments: [], attachmentCount: 0, cargo: [], cargoCount: null });
        // Absent, not merely undefined: the row a 1.6.0 mod actually serialises.
        const row = wireItem();
        for (const k of ['att', 'attCount', 'cargo', 'cargoCount']) delete row[k];
        expect(find({ items: [row] }).items[0]).toMatchObject({
            attachments: [], attachmentCount: 0, cargo: [], cargoCount: null,
        });
    });

    it('tells an item with no cargo space (-1) from an empty container (0)', () => {
        expect(carried({ cargo: [], cargoCount: -1 })).toMatchObject({ cargo: [], cargoCount: null });
        expect(carried({ cargo: [], cargoCount: 0 })).toMatchObject({ cargo: [], cargoCount: 0 });
    });

    it('does not report contents for something that is not known to be a container', () => {
        // The count is the only word on whether there IS a container; a list beside
        // a -1, or beside no count at all, is not the contents of one.
        for (const cargoCount of [-1, undefined, null, '3', 2.5, NaN, 2 ** 31]) {
            expect(carried({ cargo: ['Rag', 'Rag'], cargoCount })).toMatchObject({ cargo: [], cargoCount: null });
        }
    });

    it('falls back to the length of the list when the attachment count is unusable', () => {
        for (const attCount of [-1, undefined, null, '2', 1.5, NaN, 2 ** 31]) {
            expect(carried({ att: ['A', 'B'], attCount })).toMatchObject({ attachments: ['A', 'B'], attachmentCount: 2 });
        }
    });

    it('never reports a count below the list it sits beside', () => {
        expect(carried({ att: ['A', 'B', 'C'], attCount: 1 }).attachmentCount).toBe(3);
        expect(carried({ att: ['A', 'B', 'C'], attCount: 0 }).attachmentCount).toBe(3);
        expect(carried({ cargo: ['A', 'B', 'C'], cargoCount: 1 })).toMatchObject({ cargo: ['A', 'B', 'C'], cargoCount: 3 });
        expect(carried({ cargo: ['A'], cargoCount: 0 })).toMatchObject({ cargo: ['A'], cargoCount: 1 });
    });

    it('keeps a count with no list to go with it', () => {
        expect(carried({ att: [], attCount: 4 })).toMatchObject({ attachments: [], attachmentCount: 4 });
        expect(carried({ att: undefined, attCount: 4 })).toMatchObject({ attachments: [], attachmentCount: 4 });
        expect(carried({ cargo: undefined, cargoCount: 9 })).toMatchObject({ cargo: [], cargoCount: 9 });
    });

    it('reads a list that is not an array as empty', () => {
        for (const list of [null, 'Rag', 7, { 0: 'Rag', length: 1 }, true]) {
            expect(carried({ att: list, attCount: 2, cargo: list, cargoCount: 2 })).toEqual({
                attachments: [], attachmentCount: 2, cargo: [], cargoCount: 2,
            });
        }
    });

    it('drops entries that are not classnames, and trims the ones that are', () => {
        const junk = [7, null, '', '   ', ['Rag'], { cls: 'Rag' }, true, 'Has Space', 'A;b=1', '<b>x</b>'];
        expect(carried({ att: [...junk, ' AK_Bayonet '], attCount: 11 })).toMatchObject({
            attachments: ['AK_Bayonet'],
            attachmentCount: 11,
        });
        expect(carried({ cargo: [7, ' Rag ', '', null], cargoCount: 4 })).toMatchObject({ cargo: ['Rag'], cargoCount: 4 });
    });

    it('drops an over-long name rather than truncating it into a class that does not exist', () => {
        const ok = 'x'.repeat(128);
        const tooLong = 'x'.repeat(129);
        expect(carried({ att: [ok, tooLong], attCount: 2 })).toMatchObject({ attachments: [ok], attachmentCount: 2 });
        expect(carried({ cargo: [tooLong, ok], cargoCount: 2 })).toMatchObject({ cargo: [ok], cargoCount: 2 });
    });

    it('reads no further than the cap of each list', () => {
        expect(MAX_FOUND_ATTACHMENTS).toBe(12);
        expect(MAX_FOUND_CARGO).toBe(5);

        const r = carried({ att: classes(40), attCount: 40, cargo: classes(40), cargoCount: 40 });
        expect(r).toEqual({
            attachments: classes(12),
            attachmentCount: 40,
            cargo: classes(5),
            cargoCount: 40,
        });

        // Over-long AND under-counted: the cap still holds, and the count is raised
        // only to what is shown, not to the length of a list the contract forbids.
        const short = carried({ att: classes(40), attCount: 3, cargo: classes(40), cargoCount: 2 });
        expect(short).toMatchObject({ attachmentCount: 12, cargoCount: 5 });
        expect(short.attachments).toHaveLength(12);
        expect(short.cargo).toHaveLength(5);
    });

    it('does not let a malformed list cost the row itself', () => {
        const r = find({ items: [wireItem({ att: 'nope', attCount: 'nope', cargo: 9, cargoCount: {} })] });
        expect(r.items).toHaveLength(1);
        expect(r.classes[0]).toEqual({ cls: 'AKM', total: 1, shown: 1, truncated: false });
    });
});

describe('validateActionRequest', () => {
    const body = (over = {}) => ({
        action: 'repair',
        session: SESSION,
        targets: [{ cls: 'AKM', iid: 7 }, { cls: 'AKM', iid: 9 }],
        ...over,
    });
    const rejects = (over) => {
        const r = validateActionRequest(body(over));
        expect(r.ok).toBe(false);
        expect(typeof r.error).toBe('string');
        return r.error;
    };

    it('flattens targets into the mod\'s argument shape', () => {
        expect(validateActionRequest(body())).toEqual({
            ok: true,
            args: { action: 'repair', session: SESSION, classes: ['AKM'], iids: [7, 9], level: 0, seconds: 0 },
        });
    });

    it('accepts every action in the enum', () => {
        for (const action of ITEM_ACTIONS) {
            expect(validateActionRequest(body({ action, level: 2 })).ok).toBe(true);
        }
        expect(ITEM_ACTIONS).toEqual(['resetLifetime', 'repair', 'delete', 'expire', 'setHealthLevel']);
    });

    it('rejects a body that is not an object', () => {
        for (const b of [null, undefined, 'x', 7, []]) {
            expect(validateActionRequest(b).ok).toBe(false);
        }
    });

    it('rejects an unknown or missing action', () => {
        rejects({ action: 'explode' });
        rejects({ action: undefined });
        rejects({ action: 'DELETE' });
        rejects({ action: ['delete'] });
    });

    it('rejects a missing or empty session', () => {
        rejects({ session: undefined });
        rejects({ session: '' });
        rejects({ session: '   ' });
        rejects({ session: 12345 });
        rejects({ session: 'x'.repeat(129) });
    });

    it('rejects targets that are missing, empty or over the cap', () => {
        rejects({ targets: undefined });
        rejects({ targets: [] });
        rejects({ targets: { cls: 'AKM', iid: 7 } });
        const many = (n) => Array.from({ length: n }, (_, i) => ({ cls: 'AKM', iid: i + 1 }));
        expect(validateActionRequest(body({ targets: many(MAX_ACTION_TARGETS) })).ok).toBe(true);
        expect(rejects({ targets: many(MAX_ACTION_TARGETS + 1) })).toMatch(/at most 500/i);
    });

    it('rejects a target without a positive integer iid, naming it', () => {
        for (const iid of [0, -3, 1.5, '7', null, undefined, NaN, 2 ** 31]) {
            expect(rejects({ targets: [{ cls: 'AKM', iid: 1 }, { cls: 'AKM', iid }] })).toMatch(/targets\[1\]\.iid/);
        }
    });

    it('rejects a target without a valid classname', () => {
        for (const cls of ['', undefined, 7, 'AK M', 'AKM;done=99']) {
            expect(rejects({ targets: [{ cls, iid: 1 }] })).toMatch(/targets\[0\]\.cls/);
        }
        rejects({ targets: [null] });
        rejects({ targets: [7] });
    });

    it('rejects more than two distinct classes, counting case-insensitively', () => {
        rejects({ targets: [{ cls: 'AKM', iid: 1 }, { cls: 'M4A1', iid: 2 }, { cls: 'SKS', iid: 3 }] });
        const r = validateActionRequest(body({
            targets: [{ cls: 'AKM', iid: 1 }, { cls: 'M4A1', iid: 2 }, { cls: 'akm', iid: 3 }],
        }));
        expect(r.args.classes).toEqual(['AKM', 'M4A1']);
        expect(r.args.iids).toEqual([1, 2, 3]);
    });

    it('collapses a repeated iid into one target', () => {
        const r = validateActionRequest(body({ targets: [{ cls: 'AKM', iid: 7 }, { cls: 'AKM', iid: 7 }] }));
        expect(r.args.iids).toEqual([7]);
    });

    it('requires an integer level 0..4 for setHealthLevel', () => {
        for (const level of [0, 1, 2, 3, 4]) {
            expect(validateActionRequest(body({ action: 'setHealthLevel', level })).args.level).toBe(level);
        }
        for (const level of [undefined, null, -1, 5, 2.5, '3']) {
            expect(rejects({ action: 'setHealthLevel', level })).toMatch(/level/);
        }
    });

    it('ignores level and seconds on actions that do not use them', () => {
        const r = validateActionRequest(body({ action: 'delete', level: 99, seconds: 'soon' }));
        expect(r).toMatchObject({ ok: true, args: { level: 0, seconds: 0 } });
    });

    it('defaults seconds to 60 for expire and clamps it to 10..86400', () => {
        const seconds = (v) => validateActionRequest(body({ action: 'expire', seconds: v })).args.seconds;
        expect(seconds(undefined)).toBe(60);
        expect(seconds(null)).toBe(60);
        expect(seconds(300)).toBe(300);
        expect(seconds(0)).toBe(10);
        expect(seconds(-50)).toBe(10);
        expect(seconds(9.9)).toBe(10);
        expect(seconds(86400)).toBe(86400);
        expect(seconds(1e9)).toBe(86400);
    });

    it('rejects a seconds value that is not a number rather than defaulting it', () => {
        for (const s of ['60', NaN, Infinity, {}, true]) {
            expect(rejects({ action: 'expire', seconds: s })).toMatch(/seconds/);
        }
    });
});

describe('summariseActionAck', () => {
    const ack = (over = {}) => ({
        result: 'ok',
        action: 'delete',
        done: 2,
        missing: 1,
        skipped: 0,
        failed: 0,
        iids: [1, 2, 3],
        status: ['ok', 'ok', 'missing'],
        ...over,
    });

    it('reports counts and one status per requested item, in request order', () => {
        expect(summariseActionAck(ack(), [3, 1, 2])).toEqual({
            result: 'ok',
            ok: true,
            action: 'delete',
            requested: 3,
            done: 2,
            missing: 1,
            skipped: 0,
            failed: 0,
            unreported: 0,
            results: [
                { iid: 3, status: 'missing' },
                { iid: 1, status: 'ok' },
                { iid: 2, status: 'ok' },
            ],
        });
    });

    it('is not ok when anything failed', () => {
        const s = summariseActionAck(ack({ status: ['ok', 'failed', 'skipped'] }), [1, 2, 3]);
        expect(s).toMatchObject({ ok: false, done: 1, failed: 1, skipped: 1, missing: 0 });
    });

    it('is ok when items were merely missing or skipped', () => {
        const s = summariseActionAck(ack({ status: ['missing', 'skipped', 'skipped'] }), [1, 2, 3]);
        expect(s).toMatchObject({ ok: true, done: 0, missing: 1, skipped: 2, failed: 0 });
    });

    it('derives the counts from the statuses, not from the mod\'s own counters', () => {
        // Counters that disagree with the rows: the rows are what gets shown.
        const s = summariseActionAck(ack({ done: 99, missing: 0, failed: 7 }), [1, 2, 3]);
        expect(s).toMatchObject({ done: 2, missing: 1, failed: 0 });
        expect(s.done + s.missing + s.skipped + s.failed).toBe(s.requested);
    });

    it('counts an item the ack does not mention as failed, never as done', () => {
        // Parallel arrays of different lengths: only the paired prefix is evidence.
        const s = summariseActionAck(ack({ iids: [1, 2, 3], status: ['ok'] }), [1, 2, 3]);
        expect(s).toMatchObject({ ok: false, done: 1, failed: 2, unreported: 2 });
        expect(s.results).toEqual([
            { iid: 1, status: 'ok' },
            { iid: 2, status: 'failed' },
            { iid: 3, status: 'failed' },
        ]);

        const longer = summariseActionAck(ack({ iids: [1], status: ['ok', 'ok', 'ok'] }), [1, 2, 3]);
        expect(longer).toMatchObject({ done: 1, failed: 2, unreported: 2 });
    });

    it('treats missing arrays as nothing confirmed, whatever the counters say', () => {
        const s = summariseActionAck({ result: 'ok', action: 'delete', done: 3 }, [1, 2, 3]);
        expect(s).toMatchObject({ ok: false, done: 0, failed: 3, unreported: 3, requested: 3 });
    });

    it('ignores statuses for items nobody asked about', () => {
        const s = summariseActionAck(ack({ iids: [1, 50, 51], status: ['ok', 'ok', 'ok'] }), [1]);
        expect(s).toMatchObject({ requested: 1, done: 1, failed: 0, unreported: 0 });
        expect(s.results).toEqual([{ iid: 1, status: 'ok' }]);
    });

    it('does not accept a status word it does not know', () => {
        const s = summariseActionAck(ack({ status: ['ok', 'deleted', ''] }), [1, 2, 3]);
        expect(s).toMatchObject({ done: 1, failed: 2, unreported: 2 });
    });

    it('takes the first status when the ack repeats an iid', () => {
        const s = summariseActionAck(ack({ iids: [1, 1], status: ['missing', 'ok'] }), [1]);
        expect(s.results).toEqual([{ iid: 1, status: 'missing' }]);
    });

    it('carries the verdict of a refused job with nothing done', () => {
        const s = summariseActionAck({
            result: 'stale_session', action: 'delete', done: 0, missing: 0, skipped: 0, failed: 0, iids: [], status: [],
        }, [1, 2]);
        expect(s).toMatchObject({ result: 'stale_session', ok: false, done: 0 });
    });

    it('is never ok for a job the mod itself reports as an error', () => {
        const s = summariseActionAck(ack({ result: 'error', status: ['ok', 'ok', 'ok'] }), [1, 2, 3]);
        expect(s).toMatchObject({ result: 'error', ok: false, done: 3, failed: 0 });
    });

    it('reads a bare string ack as the verdict', () => {
        expect(summariseActionAck('ignored', [1, 2])).toMatchObject({
            result: 'ignored', ok: false, requested: 2, done: 0, failed: 2,
        });
        expect(summariseActionAck('expired', [1]).result).toBe('expired');
    });

    it('survives an ack that is nothing at all', () => {
        for (const raw of [null, undefined, 7, []]) {
            expect(summariseActionAck(raw, [1])).toMatchObject({ result: null, ok: false, done: 0, failed: 1 });
        }
        expect(summariseActionAck(ack(), undefined)).toMatchObject({ requested: 0, results: [] });
    });
});

describe('actionAckOutcome', () => {
    it('maps each verdict to the response it calls for', () => {
        expect(actionAckOutcome('ok')).toBe('ok');
        // A job-level error can follow a partly-applied job; its counts still matter.
        expect(actionAckOutcome('error')).toBe('ok');
        expect(actionAckOutcome('stale_session')).toBe('stale_session');
        expect(actionAckOutcome('disabled')).toBe('disabled');
        expect(actionAckOutcome('expired')).toBe('expired');
        // "ignored": a mod older than 1.6.0. "bad_action": one that lacks this action.
        expect(actionAckOutcome('ignored')).toBe('unsupported');
        expect(actionAckOutcome('bad_action')).toBe('unsupported');
    });

    it('does not guess at anything else', () => {
        for (const r of [null, undefined, '', 'player_not_found', 'OK']) {
            expect(actionAckOutcome(r)).toBe('bad_response');
        }
    });
});

describe('actionAuditDetail', () => {
    const summary = { done: 40, missing: 2, skipped: 1, failed: 0 };
    const args = (over = {}) => ({
        action: 'delete', session: SESSION, classes: ['AKM'], iids: [], level: 0, seconds: 0, ...over,
    });

    it('writes the stable key=value list', () => {
        expect(actionAuditDetail(args(), summary))
            .toBe('action=delete;done=40;missing=2;skipped=1;failed=0;classes=AKM');
        expect(actionAuditDetail(args({ classes: ['AKM', 'M4A1'] }), summary))
            .toBe('action=delete;done=40;missing=2;skipped=1;failed=0;classes=AKM,M4A1');
    });

    it('records which condition and how long, for the two actions that take one', () => {
        expect(actionAuditDetail(args({ action: 'setHealthLevel', level: 4 }), summary))
            .toBe('action=setHealthLevel;done=40;missing=2;skipped=1;failed=0;classes=AKM;level=4');
        expect(actionAuditDetail(args({ action: 'expire', seconds: 60 }), summary))
            .toBe('action=expire;done=40;missing=2;skipped=1;failed=0;classes=AKM;seconds=60');
    });
});
