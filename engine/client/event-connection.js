// SSE remains the primary channel. A proxy may keep it CONNECTING forever
// without firing error: use small, finite, read-only metadata requests then.
// This is convergence, NOT event replay (hot/sync/progress counts are not replayed).
export function connectStudioEvents({
  target = window,
  getDraft = () => null,
  onState = () => {},
  connectTimeoutMs = 10000,
  pollIntervalMs = 5000,
  requestTimeoutMs = 8000,
} = {}) {
  const bus = new EventTarget();
  let source = null, deadline = null, pollTimer = null, request = null;
  let stopped = false, suspended = false, running = false, live = false, last = null, version = 0;
  const emit = (type, data) => {
    if (stopped || suspended) return;
    const event = new Event(type);
    Object.defineProperty(event, 'data', { value: JSON.stringify(data) });
    bus.dispatchEvent(event);
  };
  const state = (value) => { if (!stopped && !suspended) onState(value); };
  const clearPolling = () => {
    clearTimeout(pollTimer); pollTimer = null;
    request?.abort(); request = null;
  };
  function acceptSnapshot(next) {
    if (!next || typeof next.store_id !== 'string' || !next.store_id
      || !Number.isSafeInteger(next.revision) || next.revision < 0
      || !['mock', 'live', 'record'].includes(next.mode)
      || typeof next.generation !== 'string' || !next.generation
      || !Number.isSafeInteger(next.schemaVersion) || next.schemaVersion < 0) throw new Error('Invalid event metadata');
    const previous = last;
    last = next;
    const reset = !previous || previous.generation !== next.generation || previous.store_id !== next.store_id;
    if (reset || previous.mode !== next.mode) emit('studio-config', { mode: next.mode, store_id: next.store_id });
    if (reset || previous.revision !== next.revision) emit('hello', { store_id: next.store_id, revision: next.revision });
    // The initial finite snapshot also reconciles a possibly missed schema event.
    if (reset || previous.schemaVersion !== next.schemaVersion) emit('theme-change', { scope: 'schema', reconcile: reset });
    const draft = getDraft();
    if (draft && (reset || previous.draft?.revision !== next.draft?.revision)) {
      emit('theme-change', { scope: 'draft', store_id: next.store_id, draftId: draft, revision: next.draft?.revision ?? -1 });
    }
  }
  async function poll() {
    pollTimer = null;
    if (stopped || suspended || live || request) return;
    const controller = request = new AbortController(), generation = version;
    const draft = getDraft();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const query = draft ? '?draft=' + encodeURIComponent(draft) : '';
      const response = await target.fetch('/api-editor/events/status' + query, {
        method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Event metadata unavailable');
      const snapshot = await response.json();
      if (controller.signal.aborted || stopped || suspended || live || generation !== version) return;
      // A draft switch during a read must never tag its result as the new draft.
      if (draft !== getDraft()) return;
      acceptSnapshot(snapshot);
      state('polling');
    } catch {
      if (!stopped && !suspended && !live && generation === version) state('disconnected');
    } finally {
      clearTimeout(timer);
      if (request === controller) request = null;
      if (!stopped && !suspended && !live && generation === version) pollTimer = setTimeout(poll, pollIntervalMs);
    }
  }
  function waitForHello() {
    live = false;
    if (pollTimer !== null || request) return;
    state('connecting');
    // Repeated native retry errors must not postpone fallback indefinitely.
    if (deadline === null) deadline = setTimeout(() => { deadline = null; last = null; void poll(); }, connectTimeoutMs);
  }
  function start() {
    if (stopped || suspended || running) return;
    running = true; version++;
    if (typeof target.EventSource !== 'function') {
      state('connecting'); void poll(); return;
    }
    try { source = new target.EventSource('/api-editor/events'); }
    catch { state('connecting'); void poll(); return; }
    const current = source;
    const forward = (type) => current.addEventListener(type, (event) => {
      if (stopped || suspended || source !== current) return;
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (type === 'hello') {
        if (!data || typeof data.store_id !== 'string' || !Number.isSafeInteger(data.revision) || data.revision < 0) return;
        live = true; version++; clearTimeout(deadline); deadline = null; clearPolling(); last = null; state('live');
      }
      emit(type, data);
    });
    for (const type of ['hello', 'hot', 'theme-change', 'studio-config', 'sync-progress', 'upstream', 'sim-change']) forward(type);
    // open is not proof that the application protocol/hello reached the browser.
    current.addEventListener('error', () => {
      if (stopped || suspended || source !== current) return;
      waitForHello();
    });
    waitForHello();
  }
  function pause() {
    suspended = true; running = false; version++; live = false;
    clearTimeout(deadline); deadline = null; clearPolling(); source?.close(); source = null;
  }
  function resume(event) {
    if (!event.persisted || stopped) return;
    suspended = false; start();
  }
  target.addEventListener('pagehide', pause);
  target.addEventListener('pageshow', resume);
  // Run after callers have registered listeners, including no-EventSource fallback.
  queueMicrotask(start);
  return {
    addEventListener: bus.addEventListener.bind(bus),
    removeEventListener: bus.removeEventListener.bind(bus),
    get readyState() { return stopped || suspended ? 2 : source?.readyState ?? 0; },
    close() {
      if (stopped) return;
      stopped = true; pause();
      target.removeEventListener('pagehide', pause); target.removeEventListener('pageshow', resume);
    },
  };
}
