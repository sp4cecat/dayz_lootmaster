/**
 * Server-to-server sync: who this install pulls from, and whether it serves.
 *
 * One install can play either part, or both:
 *   - as a SOURCE it serves its files to another Lootmaster, but only once an
 *     export token has been generated. No token, no export.
 *   - as a DESTINATION it remembers the source's address and token, and which
 *     remote profile each local profile mirrors, plus that profile's list of
 *     paths to leave alone.
 *
 * Lives in gitignored server/.cache/sync.json rather than profiles.json, for the
 * reason cftools-config.js gives: profiles are exported and dev-seeded, and
 * these are credentials. Both tokens are write-only from the browser -
 * redactedView() is the only shape a route may send. The one exception is the
 * moment an export token is generated, when it is returned once so it can be
 * carried to the other server.
 */

import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { normalizeExcludes } from './sync-rules.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// eslint-disable-next-line no-undef
const CONFIG_FILE = process.env.SYNC_CONFIG_FILE
    // eslint-disable-next-line no-undef
    ? resolve(process.env.SYNC_CONFIG_FILE)
    : resolve(join(__dirname, '.cache', 'sync.json'));

// eslint-disable-next-line no-undef
const PERSIST_DISABLED = (!!process.env.VITEST || process.env.NODE_ENV === 'test') && !process.env.SYNC_CONFIG_FILE;

const empty = () => ({
    exportToken: null, // string: present = this install serves its files
    source: null,      // { baseUrl, token }
    links: {},         // { [localProfileId]: { remoteProfileId, remoteProfileName, excludes: string[] } }
});

let config = empty();

// ---- persistence ----

// Written straight away rather than debounced: a token that was shown to the
// operator and then lost to a restart would lock the other server out.
let writeChain = Promise.resolve();
function persist() {
    if (PERSIST_DISABLED) return writeChain;
    const snapshot = JSON.stringify(config, null, 2);
    writeChain = writeChain.then(async () => {
        // eslint-disable-next-line no-undef
        const tmp = `${CONFIG_FILE}.tmp-${process.pid}-${crypto.randomUUID()}`;
        try {
            await mkdir(dirname(CONFIG_FILE), { recursive: true });
            await writeFile(tmp, snapshot, 'utf8');
            await rename(tmp, CONFIG_FILE);
        } catch (err) {
            try { await rm(tmp, { force: true }); } catch { /* ignore */ }
            console.error('Could not save sync settings:', err.message);
        }
    });
    return writeChain;
}

/** Load persisted config into memory. Call once at startup. */
export async function loadConfig() {
    try {
        const parsed = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return;
        const next = empty();
        if (typeof parsed.exportToken === 'string' && parsed.exportToken) next.exportToken = parsed.exportToken;
        if (parsed.source && parsed.source.baseUrl && parsed.source.token) {
            next.source = { baseUrl: String(parsed.source.baseUrl), token: String(parsed.source.token) };
        }
        if (parsed.links && typeof parsed.links === 'object') {
            for (const [id, link] of Object.entries(parsed.links)) {
                if (!link || !link.remoteProfileId) continue;
                next.links[id] = {
                    remoteProfileId: String(link.remoteProfileId),
                    remoteProfileName: link.remoteProfileName ? String(link.remoteProfileName) : null,
                    excludes: normalizeExcludes(link.excludes),
                };
            }
        }
        config = next;
    } catch { /* nothing saved yet */ }
}

// ---- source role: the export token ----

export function getExportToken() {
    return config.exportToken;
}

/** Turn the export on (or rotate it). Returns the new token - the only time it is ever readable. */
export async function generateExportToken() {
    config.exportToken = crypto.randomBytes(32).toString('base64url');
    await persist();
    return config.exportToken;
}

export async function clearExportToken() {
    config.exportToken = null;
    await persist();
}

/** Constant-time check of a presented bearer token against the export token. */
export function exportTokenMatches(presented) {
    const expected = config.exportToken;
    if (!expected || typeof presented !== 'string' || !presented) return false;
    const a = crypto.createHash('sha256').update(presented).digest();
    const b = crypto.createHash('sha256').update(expected).digest();
    return crypto.timingSafeEqual(a, b);
}

// ---- destination role: where to pull from ----

/** Accepts "host:port" or a full URL; returns a normalised http(s) origin, or null. */
export function normalizeBaseUrl(input) {
    let s = String(input || '').trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (!u.hostname) return null;
        return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
        return null;
    }
}

export function getSource() {
    return config.source; // null when unset
}

/** Set the source. Omitting the token keeps the stored one, so the URL can be edited on its own. */
export async function setSource({ baseUrl, token }) {
    const url = normalizeBaseUrl(baseUrl);
    if (!url) throw new Error('A source address is required, e.g. http://100.64.0.10:4317');
    const nextToken = token ? String(token).trim() : (config.source && config.source.token);
    if (!nextToken) throw new Error('The source server\'s export token is required');
    config.source = { baseUrl: url, token: nextToken };
    await persist();
}

export async function clearSource() {
    config.source = null;
    await persist();
}

export function getLink(profileId) {
    if (!profileId) return null;
    return config.links[String(profileId)] || null;
}

export async function setLink(profileId, { remoteProfileId, remoteProfileName, excludes }) {
    if (!profileId) throw new Error('profileId is required');
    if (!remoteProfileId) {
        delete config.links[String(profileId)];
    } else {
        config.links[String(profileId)] = {
            remoteProfileId: String(remoteProfileId),
            remoteProfileName: remoteProfileName ? String(remoteProfileName) : null,
            excludes: normalizeExcludes(excludes),
        };
    }
    await persist();
}

// ---- redaction ----

/** Browser-safe view: never includes either token. */
export function redactedView(profileId) {
    return {
        export: { enabled: !!config.exportToken },
        source: config.source ? { baseUrl: config.source.baseUrl, tokenSet: true } : null,
        link: getLink(profileId),
    };
}

/** Test seam: reset in-memory state. */
export function _resetState() {
    config = empty();
}
