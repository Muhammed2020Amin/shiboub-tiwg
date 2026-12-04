/** @vitest-environment node */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerInitialLoadMatches, takeInitialLoadMatches } from '../../app/lib/initial-load-matches';

const mocks = vi.hoisted(() => ({ client: {}, twilight: {}, hints: {} }));
vi.mock('@tanstack/react-start', () => ({
  createStart: (config: () => unknown) => config(),
  createMiddleware: () => ({ server: (callback: unknown) => callback }),
}));
vi.mock('@salla.sa/twilight-theme-engine/tanstack', () => ({
  twilightMiddleware: () => mocks.twilight, earlyHintsMiddleware: () => mocks.hints,
  getTwilightContext: () => ({ queryClient: mocks.client }),
}));
import { startInstance } from '../../app/start';
const middlewares = (startInstance as unknown as { requestMiddleware: unknown[] }).requestMiddleware;
const run = middlewares[1] as (ctx: { request: Request; next: () => Promise<unknown> }) => Promise<{ response: Response; dispose?: unknown; serverSsrCleanup?: string }>;
afterEach(() => { takeInitialLoadMatches(mocks.client); mocks.client = {}; });

describe('SSR initial status middleware', () => {
  it('stays inside the engine request context, preserving early hints and the engine renderer', () => {
    expect(middlewares[0]).toBe(mocks.twilight); expect(middlewares[2]).toBe(mocks.hints);
  });
  it('classifies only after the loaders complete and preserves stream disposal metadata', async () => {
    const original = new Response('recovery', { status: 500, headers: { 'content-type': 'text/html' } });
    const dispose = vi.fn(); const envelope = { response: original, serverSsrCleanup: 'stream', dispose, context: { example: true } };
    const result = await run({ request: new Request('https://store.example/ar'), next: async () => {
      registerInitialLoadMatches(mocks.client, () => [{ status: 'error', error: { name: 'TimeoutError' } }]);
      return envelope;
    } });
    expect(result.response.status).toBe(503); expect(result.response.body).toBe(original.body);
    expect(result.serverSsrCleanup).toBe('stream'); expect(result.dispose).toBe(dispose); expect(dispose).not.toHaveBeenCalled();
    expect((result as typeof envelope).context).toBe(envelope.context); expect(takeInitialLoadMatches(mocks.client)).toEqual([]);
  });
  it('preserves successful responses and unregistered API/RPC envelopes by identity', async () => {
    for (const status of [200, 500]) {
      const envelope = { response: Response.json({ status }, { status }) };
      const result = await run({ request: new Request('https://store.example/api'), next: async () => envelope });
      expect(result).toBe(envelope);
    }
  });
  it('does not catch renderer exceptions and fabricate a recovery document', async () => {
    const error = new SyntaxError('render crashed');
    await expect(run({ request: new Request('https://store.example/ar'), next: async () => { throw error; } })).rejects.toBe(error);
  });
});
