import { describe, it, expect } from 'vitest';
import { isTransientNetworkError } from '../../app/lib/network-error';

describe('network error classification', () => {
  it.each(['TimeoutError', 'AbortError', 'CancelledError', 'StudioChunkLoadError'])(
    'recognizes %s without depending on translated messages', (name) => {
      expect(isTransientNetworkError(Object.assign(new Error('x'), { name }))).toBe(true);
    }
  );
  it('recognizes a serialized SSR read timeout without broadly matching arbitrary errors', () => {
    expect(isTransientNetworkError(new Error('Request timed out: GET https://store.example/api'))).toBe(true);
    expect(isTransientNetworkError(new Error('Request timed out: POST https://store.example/api'))).toBe(false);
    expect(isTransientNetworkError(new Error('Request timed out'))).toBe(false);
  });
  it('follows bounded settings/cause chains', () => {
    expect(isTransientNetworkError({ name: 'SettingsError', reason: 'timeout' })).toBe(true);
    expect(isTransientNetworkError(new Error('wrapper', { cause: new TypeError('Failed to fetch') }))).toBe(true);
    const cyclic: { cause?: unknown } = {}; cyclic.cause = cyclic;
    expect(isTransientNetworkError(cyclic)).toBe(false);
  });
  it.each([502, 503, 504])('recognizes temporary HTTP %s', (status) => {
    expect(isTransientNetworkError({ response: { status } })).toBe(true);
  });
  it.each([400, 401, 403, 404, 500])('does not mask HTTP %s', (status) => {
    expect(isTransientNetworkError({ response: { status }, cause: { name: 'TimeoutError' } })).toBe(false);
  });
  it('leaves programming, missing-resource and unknown exceptions to the engine', () => {
    for (const error of [new TypeError('Cannot read properties of undefined'), new SyntaxError('parse'), { name: 'NotFoundError' }, null, 'Request timed out']) {
      expect(isTransientNetworkError(error)).toBe(false);
    }
  });
});

describe('settings root failure classification', () => {
  it.each(['timeout', 'network'])('recognizes typed SettingsError %s', (reason) => {
    expect(isTransientNetworkError({ name: 'SettingsError', reason })).toBe(true);
  });
  it.each([502, 503, 504])('recognizes typed and serialized settings HTTP %s', (status) => {
    expect(isTransientNetworkError({ name: 'SettingsError', reason: 'http', status })).toBe(true);
    expect(isTransientNetworkError(new Error(`The Salla API answered the settings request for store "dynamic-store" with HTTP ${status}: controlled failure.`))).toBe(true);
  });
  it.each([401, 403, 404, 410, 422, 500])('does not mask settings HTTP %s', (status) => {
    expect(isTransientNetworkError({ name: 'SettingsError', reason: 'http', status })).toBe(false);
    expect(isTransientNetworkError(new Error(`The Salla API answered the settings request for store "dynamic-store" with HTTP ${status}.`))).toBe(false);
  });
  it('recognizes exact serialized timeout/network formats without matching unknown failures', () => {
    expect(isTransientNetworkError(new Error('The Salla API did not answer the settings request for store "dynamic-store" within 5000 ms.'))).toBe(true);
    expect(isTransientNetworkError(new Error('The Salla API could not be reached for the settings request for store "dynamic-store".'))).toBe(true);
    expect(isTransientNetworkError(new Error('Store settings could not be loaded.'))).toBe(false);
    expect(isTransientNetworkError({ name: 'SettingsError', reason: 'not-found', message: 'The Salla API could not be reached for the settings request for store "dynamic-store".' })).toBe(false);
  });
});
