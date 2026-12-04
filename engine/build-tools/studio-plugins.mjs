// Applied only to the dedicated Studio build, never the normal Salla artifact.
import { studioHydrationPlugin } from '../server/hydration-plugin.mjs';
import { patchTestimonialsSsrPlugin, patchLazyRenderFallbackPlugin, patchDeferredHydrationFallbackPlugin } from '../server/vite-host.mjs';
export async function studioBuildPlugins() {
  return [studioAddressPlugin(), studioHydrationPlugin({ production: true }), patchTestimonialsSsrPlugin(),
    patchLazyRenderFallbackPlugin(), patchDeferredHydrationFallbackPlugin()];
}

// Studio owns its URL space and bridges the selected store's links itself. Do
// not redirect localhost to /<merchant-username>/ or leave for a market domain.
// Patch at build-time only, never on disk; fail if the pinned engine drifts.
export function studioAddressPlugin() {
  const anchor = 'function settleStoreAddress(settings, href) {';
  let patched = false;
  return {
    name: 'shiboub-studio:local-address',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('/@salla.sa/twilight-theme-engine/') || !code.includes(anchor)) return null;
      patched = true;
      return { code: code.replace(anchor, anchor + '\n  return; // Studio owns preview routing.\n'), map: null };
    },
    buildEnd(error) {
      if (!error && !patched) throw new Error('Studio address adapter anchor changed; update/test against the installed engine before building');
    },
  };
}
