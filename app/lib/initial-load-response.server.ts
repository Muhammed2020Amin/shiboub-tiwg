import { isTransientNetworkError } from './network-error';
import type { InitialLoadMatch } from './initial-load-matches';

// Called by Start's SSR handler after loaders settle, but BEFORE its Response is
// sent. Never infer a network failure from HTML or rewrite all 500 responses.
export function initialLoadResponse(
  response: Response,
  request: Pick<Request, 'method'>,
  matches: readonly InitialLoadMatch[],
): Response {
  if (
    !['GET', 'HEAD'].includes(request.method)
    || response.status !== 500
    || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
  ) return response;

  const failed = matches.filter(match => match.status === 'error');
  // Preserve a real programming/auth failure even if another matched loader
  // also failed transiently. Only errors already recognized by our recovery
  // boundaries qualify; rendering and background-query failures do not.
  if (!failed.length || !failed.every(match => isTransientNetworkError(match.error))) return response;

  const headers = new Headers(response.headers);
  // A failed document must not be cached by browsers or shared proxies. No
  // invented Retry-After deadline: upstream recovery time is not known.
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: 503,
    statusText: 'Service Unavailable',
    headers,
  });
}
