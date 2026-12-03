import { resolveStoreIdentifier } from '@salla.sa/twilight-theme-engine/api/store';
import { getTwilightContext } from '@salla.sa/twilight-theme-engine/tanstack';

// Public routing identity only. Never serialize settings, authToken, cookies,
// customer data, or the entire request context into a failed document.
export interface RecoveryRuntime {
  apiBase?: string;
  storeIdentifier?: string;
  storeBase?: string;
  storeBaseFollowsLocale?: boolean;
  versionId?: string;
  draftId?: string;
}

type RuntimeHolder = typeof globalThis & { __SALLA_RUNTIME_ENV__?: RecoveryRuntime };

export function recoveryRuntime(): RecoveryRuntime {
  if (typeof window !== 'undefined') return (globalThis as RuntimeHolder).__SALLA_RUNTIME_ENV__ || {};
  const ctx = getTwilightContext();
  const env = (key: string): string | undefined => import.meta.env[key]
    || (typeof process !== 'undefined' ? process.env[key] : undefined);
  // The engine normally publishes this public bootstrap in rootHead, but that
  // head intentionally stops before doing so when settings have failed. Carry
  // the SAME request/store/version identity to the retry, not a guessed store.
  const values: RecoveryRuntime = {
    apiBase: ctx.apiBase || env('VITE_API_URL'),
    storeIdentifier: resolveStoreIdentifier() || undefined,
    storeBase: ctx.storeBase || undefined,
    storeBaseFollowsLocale: ctx.storeBase ? ctx.storeBaseFollowsLocale || undefined : undefined,
    versionId: ctx.versionId || undefined,
    draftId: ctx.draftId || undefined,
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => Boolean(value)));
}

export function recoveryRuntimeScript(runtime: RecoveryRuntime): string {
  // Inline JSON escaping matters even though these are public identifiers.
  const json = JSON.stringify(runtime).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `window.__SALLA_RUNTIME_ENV__=${json};`;
}
