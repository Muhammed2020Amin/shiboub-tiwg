import { createMiddleware, createStart } from '@tanstack/react-start';
import { twilightMiddleware, earlyHintsMiddleware, getTwilightContext, updateTwilightContext } from '@salla.sa/twilight-theme-engine/tanstack';
import { takeInitialLoadMatches } from './lib/initial-load-matches';
import { initialLoadResponse } from './lib/initial-load-response.server';

// Only compiled into the dedicated Studio artifact. The Node adapter overwrites
// this header from its captured configuration; ordinary Salla builds never use it.
const studioRequest = createMiddleware().server(async ({ request, next }) => {
  if (import.meta.env.STUDIO_PRODUCTION) {
    const storeId = request.headers.get('x-studio-store');
    const apiBase = process.env.VITE_API_URL;
    if (request.headers.get('x-studio-runtime') !== 'production-v1' || !storeId
      || !/^\d{1,20}$/.test(storeId) || !/[1-9]/.test(storeId) || !apiBase) {
      return new Response('Studio production adapter required', { status: 503, headers: { 'cache-control': 'no-store' } });
    }
    // Request-local public engine API: no global store/domain changes across awaits.
    updateTwilightContext({ storeId, apiBase, storeBase: null, storeBaseFollowsLocale: false });
  }
  return next();
});

const initialLoadStatus = createMiddleware().server(async ({ request, next }) => {
  // Remain inside twilightMiddleware's request-local context. This runs for the
  // engine's production entry AND Studio, without replacing either renderer.
  const result = await next();
  const matches = takeInitialLoadMatches(getTwilightContext().queryClient);
  const response = initialLoadResponse(result.response, request, matches);
  // Preserve Start's streaming envelope, disposal ownership and all middleware
  // context. Reuse the body stream; do not buffer, clone or inspect its HTML.
  return response === result.response ? result : { ...result, response };
});

export const startInstance = createStart(() => {
  return {
    requestMiddleware: [twilightMiddleware(), ...(import.meta.env.STUDIO_PRODUCTION ? [studioRequest] : []), initialLoadStatus, earlyHintsMiddleware()],
  };
});
