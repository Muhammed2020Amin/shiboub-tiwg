// Explicit mode-aware fetch adapter; no synthetic 2xx responses for blocked work.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SALLA_HOST = /(^|\.)salla\.(dev|sa|com|network)$/i;
const within = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

async function bufferedBody(request) {
  request.signal.throwIfAborted();
  const reader = request.body.getReader();
  const onAbort = () => { void reader.cancel(request.signal.reason).catch(() => {}); };
  request.signal.addEventListener('abort', onAbort, { once: true });
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel('Studio Store API body exceeds 2 MiB');
        throw new RangeError('Studio Store API body exceeds 2 MiB');
      }
      chunks.push(value);
    }
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  request.signal.throwIfAborted();
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

export function installStudioTransport({ target = window, origin, getMode, getDraft, getStoreId = () => null, onBlocked = () => {} }) {
  const nativeFetch = target.fetch.bind(target);
  const nativeBeacon = target.navigator?.sendBeacon?.bind(target.navigator);
  const isMockWrite = (url, method) => getMode() === 'mock'
    && url.origin !== origin && SALLA_HOST.test(url.hostname)
    && !SAFE_METHODS.has(method.toUpperCase());
  const record = (url, method) => onBlocked({ url: `${url.origin}${url.pathname}`, method, at: Date.now() });

  target.fetch = async function studioFetch(input, init) {
    // Construct once with init applied: preserve method, body, headers, signal,
    // credentials and standard Request errors. Never silently bypass the adapter.
    let request;
    try {
      request = new Request(input instanceof Request ? input : new URL(String(input), origin), init);
    } catch (error) {
      return Promise.reject(error);
    }
    const url = new URL(request.url);
    // Capture identity before buffering an upload; a later selection must not retag it.
    const storeContext = (url.origin === origin || url.origin === 'https://api.salla.dev')
      && (within(url.pathname, '/store/v1') || within(url.pathname, '/recommendations/v1')) ? getStoreId() : null;
    if (isMockWrite(url, request.method)) {
      record(url, request.method);
      return Promise.resolve(Response.json({
        status: 409, success: false,
        error: { code: 'STUDIO_MOCK_EXTERNAL_WRITE', message: 'External Salla writes are disabled in mock mode' },
      }, { status: 409, headers: { 'x-studio-source': 'blocked-salla-write' } }));
    }

    // Fixed host + segment-aware paths prevent prefix/host lookalike rewrites.
    if (url.origin === 'https://api.salla.dev'
      && (within(url.pathname, '/store/v1') || within(url.pathname, '/recommendations/v1'))) {
      const destination = `${origin}${url.pathname}${url.search}`;
      if (request.body) {
        // Request-as-init exposes its body as a ReadableStream. Chromium then
        // treats even a JSON string as a streaming upload (HTTPS/H2 required),
        // which breaks the local HTTP/1 Studio. Buffer the bounded proxy body
        // and retain the Fetch options explicitly instead.
        const body = await bufferedBody(request);
        request = new Request(destination, {
          body, method: request.method, headers: request.headers,
          signal: request.signal, credentials: request.credentials,
          mode: request.mode, cache: request.cache, redirect: request.redirect,
          referrer: request.referrer, referrerPolicy: request.referrerPolicy,
          integrity: request.integrity, keepalive: request.keepalive,
        });
      } else request = new Request(destination, request);
    }
    const destination = new URL(request.url);
    const draft = destination.origin === origin && within(destination.pathname, '/store/v1') ? getDraft() : null;
    if (draft) request.headers.set('x-studio-draft', draft);
    const storeId = destination.origin === origin
      && (within(destination.pathname, '/store/v1') || within(destination.pathname, '/recommendations/v1')) ? storeContext : null;
    if (storeId) request.headers.set('x-studio-store', String(storeId));
    return nativeFetch(request);
  };

  if (nativeBeacon) {
    target.navigator.sendBeacon = (input, data) => {
      const url = new URL(String(input), origin);
      if (isMockWrite(url, 'POST')) {
        record(url, 'BEACON');
        return false; // Truthful failure: no data was queued or delivered.
      }
      return nativeBeacon(input, data);
    };
  }
  return () => {
    target.fetch = nativeFetch;
    if (nativeBeacon) target.navigator.sendBeacon = nativeBeacon;
  };
}
