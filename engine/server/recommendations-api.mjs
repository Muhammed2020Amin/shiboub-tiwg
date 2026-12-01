// Fixed-origin recommendations proxy. Live errors stay errors; only mock
// intentionally returns an empty collection. Never accept an upstream URL.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadStudioConfig } from './config.mjs';
import { transparentHeaders } from './store-api/upstream.mjs';

const PREFIX = '/recommendations/v1';
const MAX_BODY = 2 * 1024 * 1024;
const METHODS = new Set(['GET', 'HEAD', 'POST']);
export const isRecommendationsRequest = (pathname) => pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
const json = (res, status, body, extra = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
};

function readBody(req, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    const cleanup = () => {
      req.off('data', data); req.off('end', end); req.off('error', fail);
      signal.removeEventListener('abort', aborted);
    };
    const fail = (error) => { cleanup(); reject(error); };
    const aborted = () => fail(signal.reason);
    const data = (chunk) => {
      length += chunk.length;
      if (length > MAX_BODY) {
        req.pause();
        fail(Object.assign(new Error('Recommendations request body exceeds 2 MiB'), { statusCode: 413 }));
      } else chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks)); };
    req.on('data', data); req.once('end', end); req.once('error', fail);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

export async function handleRecommendations(req, res, url, {
  fetchImpl = globalThis.fetch,
  config: fixedConfig,
  getConfig = loadStudioConfig,
  timeoutMs = 8000,
} = {}) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { allow: 'GET, HEAD, POST, OPTIONS' });
    return res.end();
  }
  if (!METHODS.has(req.method)) return json(res, 405, { error: 'Method not allowed' }, { allow: 'GET, HEAD, POST, OPTIONS' });
  const currentConfig = () => fixedConfig ?? getConfig();
  const config = { ...currentConfig() }, storeId = config.storeId == null ? null : String(config.storeId);
  const rejectContext = () => {
    const current = currentConfig();
    if (!storeId) {
      json(res, 428, { success: false, error: { code: 'STUDIO_SETUP_REQUIRED', message: 'اختر متجرًا أولًا من /editor' } });
      return true;
    }
    if ((req.headers['x-studio-store'] && String(req.headers['x-studio-store']) !== storeId)
      || String(current.storeId) !== storeId || current.mode !== config.mode) {
      json(res, 409, { success: false, error: { code: 'STUDIO_STORE_CHANGED', message: 'Store context changed; reload the editor' } });
      return true;
    }
    return false;
  };
  if (rejectContext()) { req.resume(); return; }
  if (config.mode === 'mock') {
    req.resume();
    return json(res, 200, { status: 200, success: true, data: [] }, { 'x-studio-source': 'mock', 'x-studio-store': storeId });
  }

  const controller = new AbortController();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  const onAborted = () => controller.abort();
  res.once('close', onClose);
  req.once('aborted', onAborted);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const body = await readBody(req, signal);
    if (rejectContext()) return; // Never forward a body accepted under a superseded selection/mode.
    const headers = { ...transparentHeaders(req.headers), 'store-identifier': storeId };
    // URL normalization must not turn /recommendations/v1/../.. into another service.
    const upstream = new URL(`${url.pathname}${url.search}`, 'https://api.salla.dev');
    if (upstream.origin !== 'https://api.salla.dev' || !isRecommendationsRequest(upstream.pathname)) {
      return json(res, 400, { error: 'Invalid recommendations path' });
    }
    const response = await fetchImpl(upstream, {
      method: req.method, headers, signal, redirect: 'manual',
      ...(req.method === 'POST' && body.length ? { body } : {}),
    });
    if (rejectContext()) { await response.body?.cancel().catch(() => {}); return; }
    res.writeHead(response.status, {
      'content-type': response.headers.get('content-type') || 'application/json',
      'cache-control': 'no-store',
      'x-studio-source': config.mode,
      'x-studio-store': storeId,
      ...(response.headers.has('retry-after') ? { 'retry-after': response.headers.get('retry-after') } : {}),
      // Expose redirects rather than following them server-side to arbitrary hosts.
      ...(response.headers.has('location') ? { location: response.headers.get('location') } : {}),
    });
    if (req.method === 'HEAD' || !response.body) {
      await response.body?.cancel();
      return res.end();
    }
    await pipeline(Readable.fromWeb(response.body), res, { signal });
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    if (error?.statusCode === 413) return json(res, 413, { error: error.message }, { connection: 'close' });
    if (!res.headersSent) json(res, signal.aborted ? 504 : 502, {
      success: false, error: { code: 'STUDIO_RECOMMENDATIONS_UPSTREAM', message: signal.aborted ? 'Upstream timeout' : 'Upstream connection failed' },
    }, { 'x-studio-source': 'error' });
    else res.destroy(error);
  } finally {
    res.off('close', onClose);
    req.off('aborted', onAborted);
  }
}
