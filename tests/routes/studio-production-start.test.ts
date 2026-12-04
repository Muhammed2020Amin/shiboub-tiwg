/** @vitest-environment node */
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ update: vi.fn(), twilight: {}, hints: {} }));
vi.mock('@tanstack/react-start', () => ({
  createStart: (config: () => unknown) => config(),
  createMiddleware: () => ({ server: (callback: unknown) => callback }),
}));
vi.mock('@salla.sa/twilight-theme-engine/tanstack', () => ({
  twilightMiddleware: () => mocks.twilight, earlyHintsMiddleware: () => mocks.hints,
  getTwilightContext: () => ({}), updateTwilightContext: mocks.update,
}));
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); mocks.update.mockReset(); });
it('Studio production bridge runs inside engine middleware and validates the adapter', async () => {
  vi.stubEnv('STUDIO_PRODUCTION', true);
  vi.stubEnv('VITE_API_URL', 'http://127.0.0.1:5185/store/v1');
  const { startInstance } = await import('../../app/start');
  const middlewares = (startInstance as unknown as { requestMiddleware: unknown[] }).requestMiddleware;
  expect(middlewares).toHaveLength(4); expect(middlewares[0]).toBe(mocks.twilight); expect(middlewares[3]).toBe(mocks.hints);
  const run = middlewares[1] as (arg: { request: Request; next: () => Promise<Response> }) => Promise<Response>;
  const next = vi.fn(async () => new Response('ok'));
  expect((await run({ request: new Request('http://studio.test/ar'), next })).status).toBe(503);
  expect(next).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled();
  for (const store of ['0', 'not-a-store', '123456789012345678901']) {
    expect((await run({ request: new Request('http://studio.test/ar', { headers: { 'x-studio-runtime': 'production-v1', 'x-studio-store': store } }), next })).status).toBe(503);
  }
  const response = await run({ request: new Request('http://studio.test/ar', { headers: { 'x-studio-runtime': 'production-v1', 'x-studio-store': '123' } }), next });
  expect(await response.text()).toBe('ok'); expect(mocks.update).toHaveBeenCalledWith({ storeId: '123', apiBase: 'http://127.0.0.1:5185/store/v1', storeBase: null, storeBaseFollowsLocale: false });
});
