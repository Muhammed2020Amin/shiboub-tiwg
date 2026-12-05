import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { connectStudioEvents } from '../client/event-connection.js';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const metadata = (extra = {}) => ({ store_id: '111', revision: 1, mode: 'live', generation: 'process-a', schemaVersion: 0, draft: null, ...extra });
async function fixture(t, { getDraft, fetch, eventSource = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = new EventTarget(), sources = [], calls = [], states = [], events = [];
  class Source extends EventTarget {
    readyState = 0;
    closed = 0;
    constructor(url) { super(); this.url = url; sources.push(this); }
    close() { this.closed++; this.readyState = 2; }
    send(type, data) { const event = new Event(type); Object.defineProperty(event, 'data', { value: typeof data === 'string' ? data : JSON.stringify(data) }); this.dispatchEvent(event); }
  }
  if (eventSource) target.EventSource = Source;
  target.fetch = async (url, init) => { calls.push({ url, init }); return fetch ? fetch(url, init) : Response.json(metadata()); };
  const connection = connectStudioEvents({ target, getDraft, onState: s => states.push(s), connectTimeoutMs: 100, pollIntervalMs: 50, requestTimeoutMs: 80 });
  for (const name of ['hello', 'theme-change', 'studio-config', 'hot', 'sync-progress']) connection.addEventListener(name, e => events.push({ type: name, data: JSON.parse(e.data) }));
  const tick = async ms => { t.mock.timers.tick(ms); await turn(); };
  t.after(() => { connection.close(); t.mock.timers.reset(); });
  await turn();
  return { target, sources, calls, states, events, connection, tick };
}

test('CONNECTING and native open never claim protocol readiness; stalled stream falls back to a finite GET', async t => {
  const f = await fixture(t); assert.deepEqual(f.states, ['connecting']);
  f.sources[0].send('open', {}); await f.tick(99); assert.equal(f.calls.length, 0);
  await f.tick(1); assert.equal(f.calls.length, 1); assert.equal(f.states.at(-1), 'polling');
  assert.equal(f.calls[0].url, '/api-editor/events/status');
  assert.equal(f.calls[0].init.method, 'GET'); assert.equal(f.calls[0].init.cache, 'no-store');
  assert.equal(f.calls[0].init.body, undefined); assert.equal(f.calls[0].init.credentials, 'same-origin');
  assert.equal(f.sources.length, 1, 'no duplicate EventSource while fallback runs');
});
test('healthy hello uses SSE exclusively; ordered native events still pass through unchanged', async t => {
  const f = await fixture(t); const hello = { store_id: '111', revision: 1 };
  f.sources[0].send('hello', hello); f.sources[0].send('hot', { files: ['app/x.tsx'] });
  assert.equal(f.states.at(-1), 'live'); await f.tick(10000); assert.equal(f.calls.length, 0);
  assert.deepEqual(f.events, [{ type: 'hello', data: hello }, { type: 'hot', data: { files: ['app/x.tsx'] } }]);
});
test('repeated retry errors do not postpone the initial fallback deadline', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 4; i++) { await f.tick(20); f.sources[0].send('error', {}); }
  await f.tick(20); assert.equal(f.calls.length, 1); assert.equal(f.states.at(-1), 'polling');
});
test('unchanged snapshots do not keep invalidating the page or replay hot/progress events', async t => {
  const f = await fixture(t); await f.tick(100);
  assert.deepEqual(f.events.map(e => e.type), ['studio-config', 'hello', 'theme-change']);
  assert.equal(f.events.at(-1).data.reconcile, true);
  const count = f.events.length;
  for (let i = 0; i < 5; i++) await f.tick(50);
  assert.equal(f.calls.length, 6); assert.equal(f.events.length, count);
});
test('changed saved revision, schema and draft/discard converge without transmitting state bodies', async t => {
  let snapshot = metadata(), draft = 'draft_session_123456';
  const f = await fixture(t, { getDraft: () => draft, fetch: async () => Response.json(snapshot) });
  await f.tick(100); assert.match(f.calls[0].url, /draft=draft_session_123456$/); f.events.length = 0;
  snapshot = metadata({ revision: 2, schemaVersion: 1, draft: { revision: 7 } }); await f.tick(50);
  assert.deepEqual(f.events.map(e => [e.type, e.data.scope || e.data.revision]), [['hello', 2], ['theme-change', 'schema'], ['theme-change', 'draft']]);
  assert.equal(f.events.at(-1).data.draftId, draft); assert.equal(f.events.at(-1).data.revision, 7);
  f.events.length = 0; snapshot = metadata({ revision: 2, schemaVersion: 1 }); await f.tick(50);
  assert.equal(f.events.length, 1); assert.equal(f.events[0].data.revision, -1);
});
test('process restart or selected store/mode change is visible even if revision goes backwards', async t => {
  let snapshot = metadata(); const f = await fixture(t, { fetch: async () => Response.json(snapshot) });
  await f.tick(100); f.events.length = 0;
  snapshot = metadata({ store_id: '222', mode: 'mock', generation: 'process-b', revision: 0 }); await f.tick(50);
  assert.equal(f.events[0].type, 'studio-config'); assert.equal(f.events[0].data.store_id, '222');
  assert.equal(f.events.find(x => x.type === 'hello').data.revision, 0);
});
test('fallback errors are truthful, retry with spacing, and never overlap finite reads', async t => {
  const gate = deferred(); const f = await fixture(t, { fetch: () => gate.promise });
  await f.tick(100); await f.tick(70); assert.equal(f.calls.length, 1);
  gate.resolve(Response.json({ error: 'unavailable' }, { status: 503 })); await turn();
  assert.equal(f.states.at(-1), 'disconnected'); assert.equal(f.events.length, 0);
  await f.tick(49); assert.equal(f.calls.length, 1); await f.tick(1); assert.equal(f.calls.length, 2);
});
test('timeout aborts the finite request and does not adopt a response that ignored cancellation', async t => {
  const gate = deferred(); const f = await fixture(t, { fetch: () => gate.promise }); await f.tick(100);
  await f.tick(80); assert.equal(f.calls[0].init.signal.aborted, true);
  gate.resolve(Response.json(metadata())); await turn(); assert.equal(f.events.length, 0);
});
test('native recovery cancels pending polling and ignores an old response; next disconnect can fall back again', async t => {
  const gate = deferred(); const f = await fixture(t, { fetch: () => gate.promise }); await f.tick(100);
  f.sources[0].send('hello', { store_id: '111', revision: 2 }); assert.equal(f.calls[0].init.signal.aborted, true);
  const count = f.events.length; gate.resolve(Response.json(metadata())); await turn();
  assert.equal(f.events.length, count); assert.equal(f.states.at(-1), 'live');
  await f.tick(500); assert.equal(f.calls.length, 1);
  f.sources[0].send('error', {}); await f.tick(100); assert.equal(f.calls.length, 2);
});
test('a draft switch during a metadata request rejects the old draft response', async t => {
  let draft = 'draft_session_111111'; const gate = deferred();
  const f = await fixture(t, { getDraft: () => draft, fetch: () => gate.promise }); await f.tick(100);
  draft = 'draft_session_222222'; gate.resolve(Response.json(metadata({ draft: { revision: 5 } }))); await turn();
  assert.equal(f.events.length, 0); await f.tick(50); assert.match(f.calls[1].url, /222222$/);
});
test('malformed hello/metadata never claim live/polling or dispatch trusted application events', async t => {
  const f = await fixture(t, { fetch: async () => Response.json(metadata({ mode: 'forged' })) });
  for (const bad of ['not JSON', {}, { store_id: '111', revision: -1 }]) f.sources[0].send('hello', bad);
  assert.equal(f.states.includes('live'), false); await f.tick(100);
  assert.equal(f.states.at(-1), 'disconnected'); assert.equal(f.events.length, 0);
});
test('pagehide closes streams/aborts reads; BFCache pageshow creates exactly one replacement', async t => {
  const f = await fixture(t); f.target.dispatchEvent(new Event('pagehide'));
  assert.equal(f.sources[0].closed, 1); await f.tick(1000); assert.equal(f.calls.length, 0);
  const show = new Event('pageshow'); Object.defineProperty(show, 'persisted', { value: true });
  f.target.dispatchEvent(show); f.target.dispatchEvent(show); assert.equal(f.sources.length, 2);
  f.connection.close(); f.target.dispatchEvent(show); await f.tick(1000); assert.equal(f.sources.length, 2);
});
test('explicit close aborts an in-flight read and releases listeners/timers permanently', async t => {
  const gate = deferred(); const f = await fixture(t, { fetch: () => gate.promise }); await f.tick(100);
  f.connection.close(); assert.equal(f.calls[0].init.signal.aborted, true); const states = f.states.length;
  gate.resolve(Response.json(metadata())); await turn(); await f.tick(10000);
  assert.equal(f.calls.length, 1); assert.equal(f.events.length, 0); assert.equal(f.states.length, states);
  assert.equal(f.connection.readyState, 2);
});
test('no EventSource support still converges using finite reads', async t => {
  const f = await fixture(t, { eventSource: false });
  assert.equal(f.sources.length, 0); assert.equal(f.calls.length, 1); assert.equal(f.states.at(-1), 'polling');
});

test('repeated BFCache pageshow without EventSource cannot invalidate the active finite read', async t => {
  const gate = deferred(); let calls = 0;
  const f = await fixture(t, { eventSource: false, fetch: () => ++calls === 1 ? gate.promise : Response.json(metadata()) });
  f.target.dispatchEvent(new Event('pagehide'));
  gate.resolve(Response.json(metadata())); await turn();
  const show = new Event('pageshow'); Object.defineProperty(show, 'persisted', { value: true });
  f.target.dispatchEvent(show); f.target.dispatchEvent(show); await turn();
  assert.equal(f.calls.length, 2); assert.equal(f.states.at(-1), 'polling');
  await f.tick(50); assert.equal(f.calls.length, 3);
});
