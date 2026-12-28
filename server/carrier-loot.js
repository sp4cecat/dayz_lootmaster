// Shape check for the spacecat_deerisle_carrier_loot config
// (<profiles>/spacecat/carrier_loot/carrier_loot.json).
//
// The mod reads this file once, at server start, and falls back to DeerIsle's own
// carrier loot when it does not parse. So a malformed write is not an error anybody
// sees: the room simply goes back to the old loot. This guard exists to keep the
// editor from ever producing such a file. It checks structure only; whether a tier
// or a class name makes sense is the editor's validation, shown to the user there.

const LISTS = ['gun_spawn_points', 'item_spawn_points', 'guns', 'items'];
const POINT_LISTS = new Set(['gun_spawn_points', 'item_spawn_points']);

function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isVector(v) {
    return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Attachments nest, so this walks them with a work list rather than recursing:
 * a pasted file can be arbitrarily deep and the check must not be the thing that
 * falls over.
 */
function checkAttachments(root, where) {
    const pending = [{list: root, where}];
    while (pending.length) {
        const {list, where: at} = pending.pop();
        if (list === undefined || list === null) continue;
        if (!Array.isArray(list)) return `${at}.attachments must be a list`;
        for (let i = 0; i < list.length; i++) {
            const att = list[i];
            const here = `${at}.attachments[${i}]`;
            if (!isPlainObject(att)) return `${here} must be an object`;
            if (typeof att.type !== 'string') return `${here}.type must be a string`;
            pending.push({list: att.attachments, where: here});
        }
    }
    return null;
}

/**
 * @param {unknown} payload the parsed PUT body
 * @returns {string|null} a message naming the first problem, or null when the shape is fine
 */
export function checkCarrierLootPayload(payload) {
    if (!isPlainObject(payload)) return 'the config must be a JSON object';

    for (const key of LISTS) {
        const list = payload[key];
        if (!Array.isArray(list)) return `${key} must be a list`;

        for (let i = 0; i < list.length; i++) {
            const row = list[i];
            const where = `${key}[${i}]`;
            if (!isPlainObject(row)) return `${where} must be an object`;

            if (POINT_LISTS.has(key)) {
                if (!isVector(row.position)) return `${where}.position must be three numbers`;
                if (row.orientation !== undefined && !isVector(row.orientation)) {
                    return `${where}.orientation must be three numbers`;
                }
                continue;
            }

            if (typeof row.type !== 'string') return `${where}.type must be a string`;
            const problem = checkAttachments(row.attachments, where);
            if (problem) return problem;
        }
    }

    return null;
}
