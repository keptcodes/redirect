import { describe, expect, it } from 'vitest';
import {
  checkDestinationRules,
  classifyDevice,
  decodeRecord,
  encodeRecord,
  generateId,
  ID_ALPHABET,
  ID_LENGTH,
  normalizeCountry,
  normalizeId,
} from '../src/shared';

describe('short IDs', () => {
  it('are 6 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 2000; i++) {
      const id = generateId();
      expect(id).toHaveLength(ID_LENGTH);
      for (const ch of id) expect(ID_ALPHABET).toContain(ch);
    }
  });
  it('never contain look-alike characters', () => {
    expect(ID_ALPHABET).not.toMatch(/[01OIL]/);
  });
  it('normalize case and trailing slashes', () => {
    expect(normalizeId('abc234/')).toBe('ABC234');
    expect(normalizeId('ab')).toBeNull();
    expect(normalizeId('abc-234')).toBeNull();
  });
});

describe('redirect records', () => {
  it('round-trip and reject junk', () => {
    expect(decodeRecord(encodeRecord({ u: 'https://a.example', s: 'a' }))).toEqual({ u: 'https://a.example', s: 'a' });
    expect(decodeRecord('{"u":1}')).toBeNull();
    expect(decodeRecord('not json')).toBeNull();
    expect(decodeRecord(null)).toBeNull();
  });
});

describe('device and country', () => {
  it('classify common devices and bots', () => {
    expect(classifyDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)')).toBe('ios');
    expect(classifyDevice('Mozilla/5.0 (Linux; Android 16; Pixel 9)')).toBe('android');
    expect(classifyDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
    expect(classifyDevice('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe('bot');
    expect(classifyDevice('curl/8.0')).toBe('bot');
    expect(classifyDevice(null)).toBe('other');
  });
  it('normalize countries', () => {
    expect(normalizeCountry('US')).toBe('US');
    expect(normalizeCountry(undefined)).toBe('XX');
    expect(normalizeCountry('<script>')).toBe('XX');
  });
});

describe('destination rules', () => {
  it('accepts normal web pages and adds https://', () => {
    expect(checkDestinationRules('example.com/menu')).toEqual({ ok: true, url: 'https://example.com/menu' });
    expect(checkDestinationRules('http://example.com').ok).toBe(true);
  });
  it.each([
    ['javascript:alert(1)', 'web pages'],
    ['data:text/html,hi', 'web pages'],
    ['https://user:pass@example.com', 'username'],
    ['https://192.168.1.1/admin', 'IP address'],
    ['https://localhost/x', 'domain'],
    ['https://printer.local', 'public internet'],
    ['https://go.keptcodes.com/ABC234', 'KeptCodes'],
    ['https://keptcodes.com', 'KeptCodes'],
    ['https://bit.ly/abc', 'shorteners'],
    ['https://www.tinyurl.com/abc', 'shorteners'],
  ])('rejects %s', (url, reason) => {
    const r = checkDestinationRules(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(reason);
  });
});
