// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { recoveryRuntime, recoveryRuntimeScript } from '../../app/lib/root-recovery';
const { context, resolveStoreIdentifier } = vi.hoisted(() => ({ context: {
  apiBase: 'https://api.example/store/v1', storeId: 'ignored-in-favor-of-official-resolver',
  storeBase: 'dynamic-store', storeBaseFollowsLocale: true, versionId: 'version-one', draftId: 'draft-one',
  authToken: 'NEVER_SERIALIZE', settings: { private: 'NEVER_SERIALIZE' },
}, resolveStoreIdentifier: vi.fn(() => 'official-request-store') }));
vi.mock('@salla.sa/twilight-theme-engine/tanstack', () => ({ getTwilightContext: () => context }));
vi.mock('@salla.sa/twilight-theme-engine/api/store', () => ({ resolveStoreIdentifier }));
afterEach(() => { vi.unstubAllGlobals(); delete (globalThis as { __SALLA_RUNTIME_ENV__?: unknown }).__SALLA_RUNTIME_ENV__; });

describe('failed-document public bootstrap', () => {
  it('uses the official resolver and an explicit public allowlist, not request credentials/settings', () => {
    const runtime = recoveryRuntime();
    expect(resolveStoreIdentifier).toHaveBeenCalled();
    expect(runtime).toEqual({ apiBase: context.apiBase, storeIdentifier: 'official-request-store', storeBase: 'dynamic-store', storeBaseFollowsLocale: true, versionId: 'version-one', draftId: 'draft-one' });
    expect(JSON.stringify(runtime)).not.toContain('NEVER_SERIALIZE');
  });
  it('adopts the SSR-published runtime on the browser, without resolving another store', () => {
    vi.stubGlobal('window', {});
    const value = { storeIdentifier: 'store-two', versionId: 'version-two' };
    (globalThis as { __SALLA_RUNTIME_ENV__?: unknown }).__SALLA_RUNTIME_ENV__ = value;
    expect(recoveryRuntime()).toBe(value);
  });
  it('safely round-trips inline-script metacharacters and Unicode separators', () => {
    const runtime = { storeIdentifier: '</script><script>BAD</script>\u2028\u2029', storeBase: 'dynamic' };
    const script = recoveryRuntimeScript(runtime);
    expect(script).not.toContain('</script>'); expect(script).not.toContain('\u2028'); expect(script).not.toContain('\u2029');
    const sandbox = { window: {} as { __SALLA_RUNTIME_ENV__?: unknown } };
    runInNewContext(script, sandbox);
    expect(sandbox.window.__SALLA_RUNTIME_ENV__).toEqual(runtime);
  });
});
