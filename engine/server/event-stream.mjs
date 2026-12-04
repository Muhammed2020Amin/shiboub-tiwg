// Bounded SSE transport, independent of store state. EventSource reconnects and
// reconciles from hello/API if a client is evicted; this is not an event replay log.
export const MAX_SSE_CLIENTS = 32;
export const MAX_SSE_BUFFER_BYTES = 64 * 1024;
export const SSE_DRAIN_TIMEOUT_MS = 5000;
const ignoreTerminalError = () => {};

export function createEventStream({
  hello = () => ({}),
  maxClients = MAX_SSE_CLIENTS,
  maxBufferedBytes = MAX_SSE_BUFFER_BYTES,
  drainTimeoutMs = SSE_DRAIN_TIMEOUT_MS,
  heartbeatMs = 25000,
} = {}) {
  const clients = new Map();

  function drop(client, destroy = false) {
    if (!clients.delete(client.res)) return;
    clearTimeout(client.timer);
    client.pending.length = 0;
    client.queuedBytes = 0;
    client.req.removeListener('close', client.onClose);
    client.res.removeListener('close', client.onClose);
    client.res.removeListener('drain', client.onDrain);
    client.req.removeListener('error', client.onError);
    client.res.removeListener('error', client.onError);
    // A transport error can arrive after eviction. Do not retain the hub/client
    // in these terminal handlers, or turn an expected disconnect into a crash.
    client.req.on('error', ignoreTerminalError);
    client.res.on('error', ignoreTerminalError);
    if (destroy) {
      try { client.res.destroy(); } catch { /* Already disconnected. */ }
    }
  }

  function send(client, payload, bytes = Buffer.byteLength(payload)) {
    const { res } = client;
    if (!clients.has(res)) return;
    if (res.destroyed || res.writableEnded || res.closed
      || bytes + client.queuedBytes + (res.writableLength || 0) > maxBufferedBytes) {
      drop(client, true);
      return;
    }
    if (client.blocked) {
      client.pending.push({ payload, bytes });
      client.queuedBytes += bytes;
      return;
    }
    try {
      const ready = res.write(payload);
      if (!clients.has(res)) return; // write() can synchronously emit close/error.
      // Include any HTTP framing/header bytes Node added during write().
      if ((res.writableLength || 0) + client.queuedBytes > maxBufferedBytes) {
        drop(client, true);
        return;
      }
      if (!ready) {
        client.blocked = true;
        client.timer = setTimeout(() => drop(client, true), drainTimeoutMs);
        client.timer.unref?.();
      }
    } catch {
      drop(client, true);
    }
  }

  function broadcast(event, data) {
    if (!clients.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const bytes = Buffer.byteLength(payload);
    for (const client of clients.values()) send(client, payload, bytes);
  }

  function open(req, res) {
    if (clients.size >= maxClients) {
      res.writeHead(429, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'retry-after': '30',
      });
      res.end(JSON.stringify({ error: 'Too many SSE clients', limit: maxClients }));
      return;
    }
    // Resolve metadata before sending headers/registering so failure leaks no slot.
    const payload = `retry: 2000\nevent: hello\ndata: ${JSON.stringify({ ...hello(), clients: clients.size + 1 })}\n\n`;
    const client = { req, res, pending: [], queuedBytes: 0, blocked: false, timer: null };
    client.onClose = () => drop(client);
    client.onError = () => drop(client, true);
    client.onDrain = () => {
      if (!clients.has(res)) return;
      clearTimeout(client.timer);
      client.timer = null;
      client.blocked = false;
      while (client.pending.length && !client.blocked && clients.has(res)) {
        const next = client.pending.shift();
        client.queuedBytes -= next.bytes;
        send(client, next.payload, next.bytes);
      }
    };
    clients.set(res, client);
    req.on('close', client.onClose);
    res.on('close', client.onClose);
    req.on('error', client.onError);
    res.on('error', client.onError);
    res.on('drain', client.onDrain);
    try {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      send(client, payload);
    } catch {
      drop(client, true);
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      // A blocked client already has a drain deadline; don't queue redundant pings.
      if (!client.blocked) send(client, ': ping\n\n');
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    for (const client of clients.values()) drop(client, true);
  }

  function stats() {
    let sseBufferedBytes = 0, sseBlockedClients = 0;
    for (const client of clients.values()) {
      sseBufferedBytes += client.queuedBytes + (client.res.writableLength || 0);
      if (client.blocked) sseBlockedClients++;
    }
    return { sseClients: clients.size, sseBufferedBytes, sseBlockedClients };
  }

  return { open, broadcast, close, stats };
}
