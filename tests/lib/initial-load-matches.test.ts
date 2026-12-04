/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest';
import { registerInitialLoadMatches, takeInitialLoadMatches } from '../../app/lib/initial-load-matches';

describe('request-local initial loader matches', () => {
  it('reads the final matches lazily, not the initial pending snapshot', () => {
    const client = {}; let matches = [{ status: 'pending' }];
    registerInitialLoadMatches(client, () => matches); matches = [{ status: 'error' }];
    expect(takeInitialLoadMatches(client)).toEqual([{ status: 'error' }]);
  });
  it('does not share errors between request clients, even when reads finish out of order', async () => {
    const a = {}, b = {};
    registerInitialLoadMatches(a, () => [{ status: 'error', error: { name: 'TimeoutError' } }]);
    registerInitialLoadMatches(b, () => [{ status: 'success' }]);
    const results = await Promise.all([Promise.resolve().then(() => takeInitialLoadMatches(b)), Promise.resolve().then(() => takeInitialLoadMatches(a))]);
    expect(results[0]).toEqual([{ status: 'success' }]); expect(results[1][0].status).toBe('error');
  });
  it('removes a registration before invoking it, and never replays it', () => {
    const client = {}; const read = vi.fn(() => [{ status: 'success' }]); registerInitialLoadMatches(client, read);
    takeInitialLoadMatches(client); expect(takeInitialLoadMatches(client)).toEqual([]); expect(read).toHaveBeenCalledOnce();
  });
  it('returns no classification for non-render requests with no registered router', () => {
    expect(takeInitialLoadMatches({})).toEqual([]);
  });
});
