import { createMiddleware, createStart } from '@tanstack/react-start';
import { twilightMiddleware, earlyHintsMiddleware, getTwilightContext } from '@salla.sa/twilight-theme-engine/tanstack';
import { takeInitialLoadMatches } from './lib/initial-load-matches';
import { initialLoadResponse } from './lib/initial-load-response.server';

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
    requestMiddleware: [twilightMiddleware(), initialLoadStatus, earlyHintsMiddleware()],
  };
});
