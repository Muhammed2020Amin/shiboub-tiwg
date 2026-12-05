import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { waitForRefreshWindow, removableQuery, assertRenderedRoute, isShapedQuery } from '../client/refresh-safety.js';

// Execute the actual browser refresh/event code without a server, DOM or network.
const source = fs.readFileSync(new URL('../client/studio-client.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('let refreshTimer = null;'), source.indexOf('// ───────────── 4)'));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
function harness(invalidate, draft = null, queryClient = {}, storeId = undefined) {
  const messages = [], timers = new Map(), listeners = {}, windowListeners = {}, documentListeners = {};
  const doc = { visibilityState: 'visible', addEventListener(name, fn) { documentListeners[name] = fn; } };
  let closed = 0, connections = 0;
  let timerId = 0;
  class EventSource {
    constructor() { this.readyState = 1; connections++; }
    addEventListener(name, fn) { listeners[name] = fn; }
    close() { this.readyState = 2; closed++; }
  }
  const ctx = vm.createContext({
    waitForRefreshWindow, removableQuery, assertRenderedRoute, isShapedQuery,
    readyRouter: async () => ({ options: { context: { queryClient } }, invalidate }),
    post: (m) => messages.push(m), currentPath: () => '/ar', performance,
    // Transport behavior is exercised separately in event-connection.test.mjs;
    // this harness isolates the actual refresh/consumer handlers.
    connectStudioEvents: () => new EventSource(),
    console: { warn() {} }, EventSource, myDraft: () => draft,
    runtime: { mode: 'live', storeId }, patchSdkConfig() {}, window: { addEventListener(name, fn) { windowListeners[name] = fn; } }, document: doc,
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(section + '\nthis.refresh = refresh;this.connect = connectEvents;', ctx);
  ctx.connect();
  return {
    refresh: ctx.refresh, messages,
    hello: (meta) => listeners.hello({ data: typeof meta === 'string' ? meta : JSON.stringify(meta) }),
    windowEvent: (name, event = {}) => windowListeners[name](event),
    visibility(state) { doc.visibilityState = state; documentListeners.visibilitychange(); },
    get connections() { return connections; }, get closed() { return closed; },
    emit: (event) => listeners['theme-change']({ data: JSON.stringify(event) }),
    flushTimers() { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); },
    get timerCount() { return timers.size; },
  };
}

test('refresh drains changes arriving during an in-flight fetch; latest value wins, no overlap', async () => {
  const entered = [deferred(), deferred(), deferred()], gates = [deferred(), deferred(), deferred()];
  let calls = 0, active = 0, maxActive = 0, server = 'old', rendered;
  const h = harness(async () => {
    const i = calls++; active++; maxActive = Math.max(maxActive, active);
    const snapshot = server; entered[i].resolve(); await gates[i].promise;
    rendered = snapshot; active--;
  });
  const first = h.refresh('first'); await entered[0].promise;
  server = 'second'; const second = h.refresh('second');
  server = 'third'; const third = h.refresh('third');
  gates[0].resolve(); await entered[1].promise;
  assert.equal(rendered, 'old');
  server = 'latest'; const last = h.refresh('last');
  let settled = false; void second.then(() => { settled = true; });
  gates[1].resolve(); await entered[2].promise;
  assert.equal(settled, false, 'callers must wait for the latest queued pass');
  gates[2].resolve(); await Promise.all([first, second, third, last]);
  assert.equal(rendered, 'latest'); assert.equal(calls, 3); assert.equal(maxActive, 1);
  assert.deepEqual(h.messages.map((m) => m.reason), ['first', 'third', 'last']);
});

test('failed refresh does not discard a queued update or prevent future refreshes', async () => {
  const entered = deferred(), gate = deferred(); let calls = 0;
  const h = harness(async () => {
    if (++calls === 1) { entered.resolve(); await gate.promise; throw new Error('temporary network failure'); }
  });
  const first = h.refresh('first'); await entered.promise;
  const next = h.refresh('retry'); gate.resolve(); await Promise.all([first, next]);
  assert.deepEqual(h.messages.map((m) => m.kind), ['refresh-error', 'refreshed']);
  await h.refresh('later'); assert.equal(calls, 3);
});

test('SSE keeps drafts isolated; only saved events update ordinary visitors', async () => {
  for (const draft of [null, 'draft-own']) {
    let calls = 0; const h = harness(async () => { calls++; }, draft);
    h.emit({ scope: 'draft', draftId: 'draft-other' }); assert.equal(h.timerCount, 0);
    h.emit({ scope: 'draft', draftId: 'draft-own' }); assert.equal(h.timerCount, draft ? 1 : 0);
    h.flushTimers(); await h.refresh('settle');
    const before = calls;
    h.emit({ scope: 'saved', draftId: 'draft-other' });
    assert.equal(h.timerCount, draft ? 0 : 1);
    h.flushTimers(); await h.refresh('settle'); assert.ok(calls > before);
    h.emit({ scope: 'saved', draftId: 'draft-own' }); assert.equal(h.timerCount, 1);
    h.flushTimers(); await h.refresh('settle');
  }
});

test('refresh removes detached store/home/menu caches but preserves active observers', async () => {
  let remove, invalidate;
  const h = harness(async () => {}, null, {
    removeQueries: (o) => { remove = o.predicate; },
    invalidateQueries: async (o) => { invalidate = o.predicate; },
  });
  await h.refresh('settings');
  for (const key of ['store', 'home', 'menus']) {
    const detached = { queryKey: [key], getObserversCount: () => 0 };
    const observed = { queryKey: [key], getObserversCount: () => 1 };
    assert.equal(remove(detached), true); assert.equal(invalidate(detached), false);
    assert.equal(remove(observed), false); assert.equal(invalidate(observed), true);
  }
  assert.equal(remove({ queryKey: ['products'] }), false);
});


test('SSE ignores another store even when the draft ID and revisions are identical', () => {
  const h = harness(async () => {}, 'same-draft', {}, '111');
  h.emit({ scope: 'draft', store_id: '222', draftId: 'same-draft', revision: 9 });
  h.emit({ scope: 'saved', store_id: '222', draftId: 'same-draft', revision: 9 });
  h.emit({ scope: 'saved', draftId: 'same-draft', revision: 9 });
  assert.equal(h.timerCount, 0);
  h.emit({ scope: 'draft', store_id: '111', draftId: 'same-draft', revision: 9 });
  assert.equal(h.timerCount, 1);
});


test('SSE hello reconciles both initial connection and missed changes after reconnection', async () => {
  let calls = 0; const h = harness(async () => { calls++; }, null, {}, '111');
  h.hello({ store_id: '111', revision: 4 });
  assert.equal(h.timerCount, 1); h.flushTimers(); await h.refresh('settle');
  const before = calls;
  h.hello({ store_id: '111', revision: 8 });
  assert.equal(h.timerCount, 1); h.flushTimers(); await h.refresh('settle');
  assert.ok(calls > before);
  h.hello({ store_id: '222', revision: 99 }); h.hello('malformed'); h.hello(null);
  assert.equal(h.timerCount, 0);
});

test('recovery keeps a draft preview on its existing scoped transport, never applies event payload as state', async () => {
  const h = harness(async () => {}, 'draft-own', {}, '111');
  h.hello({ store_id: '111', revision: 99, state: { shouldNotApply: true } });
  assert.equal(h.timerCount, 1);
  h.flushTimers(); await h.refresh('settle');
  assert.equal(h.messages.some(m => m.reason === 'events-sync'), true);
});

test('online, visibility and bfcache recovery refresh in-place and reopen only closed streams', async () => {
  const h = harness(async () => {}, null, {}, '111');
  assert.equal(h.connections, 1);
  h.visibility('hidden'); assert.equal(h.timerCount, 0);
  h.visibility('visible'); assert.equal(h.timerCount, 1);
  h.windowEvent('online'); assert.equal(h.connections, 1);
  h.flushTimers(); await h.refresh('settle');
  h.windowEvent('pagehide'); assert.equal(h.closed, 1);
  h.windowEvent('pageshow', { persisted: false }); assert.equal(h.connections, 1);
  h.windowEvent('pageshow', { persisted: true }); assert.equal(h.connections, 2);
  assert.equal(h.timerCount, 1);
});


test('schema reconciliation schedules an in-place refresh even without a store-scoped payload', () => {
  const h = harness(async () => {}, 'draft-own', {}, '111');
  h.emit({ scope: 'schema', reconcile: true });
  assert.equal(h.timerCount, 1);
});
