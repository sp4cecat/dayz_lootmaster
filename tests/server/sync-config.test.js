import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearExportToken, clearSource, exportTokenMatches, generateExportToken, getExportToken,
  getLink, getSource, normalizeBaseUrl, redactedView, setLink, setSource, _resetState,
} from '../../server/sync-config.js';

// Module singleton; reset between tests. Persistence is disabled under Vitest
// (same guard as cftools-config), so nothing here touches server/.cache.
beforeEach(() => _resetState());

describe('export token (source role)', () => {
  it('starts with the export off', () => {
    expect(getExportToken()).toBeNull();
    expect(exportTokenMatches('anything')).toBe(false);
    expect(exportTokenMatches('')).toBe(false);
    expect(redactedView().export).toEqual({ enabled: false });
  });

  it('generates a token that only the exact value matches', async () => {
    const token = await generateExportToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(exportTokenMatches(token)).toBe(true);
    expect(exportTokenMatches(`${token}x`)).toBe(false);
    expect(exportTokenMatches(undefined)).toBe(false);
    expect(redactedView().export).toEqual({ enabled: true });
  });

  it('rotating replaces the old token, clearing turns the export off', async () => {
    const first = await generateExportToken();
    const second = await generateExportToken();
    expect(second).not.toBe(first);
    expect(exportTokenMatches(first)).toBe(false);
    await clearExportToken();
    expect(exportTokenMatches(second)).toBe(false);
  });
});

describe('source (destination role)', () => {
  it('normalizes what an operator is likely to type', () => {
    expect(normalizeBaseUrl('100.64.0.10:4317')).toBe('http://100.64.0.10:4317');
    expect(normalizeBaseUrl(' http://live-box:4317/ ')).toBe('http://live-box:4317');
    expect(normalizeBaseUrl('https://live.example.net/lootmaster/')).toBe('https://live.example.net/lootmaster');
    expect(normalizeBaseUrl('')).toBeNull();
    expect(normalizeBaseUrl('ftp://x')).toBeNull();
  });

  it('needs a token the first time and keeps it when only the address changes', async () => {
    await expect(setSource({ baseUrl: 'live:4317' })).rejects.toThrow(/token/);
    await expect(setSource({ baseUrl: '', token: 't' })).rejects.toThrow(/address/);
    await setSource({ baseUrl: 'live:4317', token: 'secret-1' });
    await setSource({ baseUrl: 'live2:4317' });
    expect(getSource()).toEqual({ baseUrl: 'http://live2:4317', token: 'secret-1' });
    await clearSource();
    expect(getSource()).toBeNull();
  });

  it('never shows either token to the browser', async () => {
    const exportToken = await generateExportToken();
    await setSource({ baseUrl: 'live:4317', token: 'source-secret' });
    const view = JSON.stringify(redactedView('p1'));
    expect(view).not.toContain(exportToken);
    expect(view).not.toContain('source-secret');
    expect(redactedView().source).toEqual({ baseUrl: 'http://live:4317', tokenSet: true });
  });
});

describe('profile links', () => {
  it('links per profile, with a cleaned exclusion list', async () => {
    await setLink('p1', { remoteProfileId: 'R1', remoteProfileName: 'Live', excludes: [' mission/init.c ', '', 'mission/init.c'] });
    expect(getLink('p1')).toEqual({ remoteProfileId: 'R1', remoteProfileName: 'Live', excludes: ['mission/init.c'] });
    expect(getLink('p2')).toBeNull();
    expect(redactedView('p1').link).toMatchObject({ remoteProfileId: 'R1' });
    expect(redactedView('p2').link).toBeNull();
  });

  it('unlinks on an empty remote profile', async () => {
    await setLink('p1', { remoteProfileId: 'R1' });
    await setLink('p1', { remoteProfileId: null });
    expect(getLink('p1')).toBeNull();
  });
});
