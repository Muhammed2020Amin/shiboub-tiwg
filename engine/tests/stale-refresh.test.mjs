import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createStaleRefreshGuard } from '../client/stale-refresh.js';

const timeout = () => Object.assign(new Error('controlled timeout'), { name: 'TimeoutError' });
function harness() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const subscribers = new Set();
  const router = { state: { matches: [{ status: 'success' }], location: { href: '/ar' } },
    subscribe(_event, fn) { subscribers.add(fn); return () => subscribers.delete(fn); } };
  let identity = 'store-A:scope-A:guest:/ar', session = 'draft-A';
  const guard = createStaleRefreshGuard({ router, queryClient: qc, getIdentity: () => identity,
    isTransient: error => error?.name === 'TimeoutError' });
  const run = operation => guard.run(operation, () => session);
  return { qc, router, guard, run, setIdentity: value => { identity = value; }, setSession: value => { session = value; },
    navigate(href) { const fromLocation = router.state.location; router.state.location = { href }; identity = href; for (const fn of [...subscribers]) fn({ fromLocation, toLocation: { href } }); },
    get subscribers() { return subscribers.size; } };
}
const key = ['home', 'components', { scope: null }];

test('transient refresh keeps successful loader data and original timestamp; reports stale, never fresh success', async () => {
  const h = harness(); const data = ['previous-block']; h.qc.setQueryData(key, data, { updatedAt: 1234 });
  const previousEnsure = h.qc.ensureQueryData; const queryFn = async () => { throw timeout(); };
  await assert.rejects(h.run(async retaining => {
    assert.equal(retaining, true); assert.deepEqual(await h.qc.ensureQueryData({ queryKey: key, queryFn }), data);
  }), { name: 'TimeoutError' });
  assert.equal(h.qc.getQueryData(key), data); assert.equal(h.qc.getQueryState(key).dataUpdatedAt, 1234);
  assert.deepEqual(h.guard.getSnapshot(), { stale: true, busy: false });
  assert.equal(h.qc.ensureQueryData, previousEnsure); assert.equal(h.qc.getQueryCache().find({ queryKey: key }).options.queryFn, queryFn);
  assert.equal(h.subscribers, 1); h.qc.clear();
});

test('a later successful retry installs new data and clears the notice, without removing current loader queries', async () => {
  const h = harness(); h.qc.setQueryData(key, ['old']);
  await assert.rejects(h.run(async () => { await h.qc.ensureQueryData({ queryKey: key, queryFn: async () => { throw timeout(); } }); }));
  await h.run(async () => { assert.deepEqual(await h.qc.ensureQueryData({ queryKey: key, queryFn: async () => ['new'] }), ['new']); });
  assert.deepEqual(h.qc.getQueryData(key), ['new']); assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
});

test('first-load errors have no retained view and use the ordinary recovery path', async () => {
  const h = harness(); h.router.state.matches = [{ status: 'error' }]; h.qc.setQueryData(key, ['old']);
  const original = h.qc.ensureQueryData;
  await assert.rejects(h.run(async retaining => { assert.equal(retaining, false); assert.equal(h.qc.ensureQueryData, original); throw timeout(); }));
  assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
});

test('a new loader query with no successful data still throws instead of borrowing another resource', async () => {
  const h = harness(); h.qc.setQueryData(key, ['old-home']);
  await assert.rejects(h.run(async () => { await h.qc.ensureQueryData({ queryKey: ['home', 'new-resource'], queryFn: async () => { throw timeout(); } }); }));
  assert.equal(h.qc.getQueryData(['home', 'new-resource']), undefined); h.qc.clear();
});

test('auth/missing/programming exceptions are never replaced with cached success', async () => {
  for (const error of [Object.assign(new Error('unauthorized'), { status: 401 }), Object.assign(new Error('not found'), { status: 404 }), new SyntaxError('broken code')]) {
    const h = harness(); h.qc.setQueryData(key, ['old']);
    await assert.rejects(h.run(async () => { await h.qc.ensureQueryData({ queryKey: key, queryFn: async () => { throw error; } }); }), e => e === error);
    assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
  }
});

for (const change of ['navigation', 'identity', 'draft']) test(`${change} during an in-flight read disables stale fallback and late publication`, async () => {
  const h = harness(); h.qc.setQueryData(key, ['old']); let reject; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const result = h.run(async () => { await h.qc.ensureQueryData({ queryKey: key, queryFn: () => { entered(); return new Promise((_resolve, r) => { reject = r; }); } }); });
  await started;
  if (change === 'navigation') h.navigate('/ar/products');
  else if (change === 'identity') h.setIdentity('store-B:scope-B:signed-in:/ar');
  else h.setSession('draft-B');
  reject(timeout()); await assert.rejects(result);
  assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
});

test('navigation away and back cannot resurrect the old attempt', async () => {
  const h = harness(); h.qc.setQueryData(key, ['old']);
  await assert.rejects(h.run(async () => { await h.qc.ensureQueryData({ queryKey: key, queryFn: async () => { h.navigate('/ar/products'); h.navigate('/ar'); throw timeout(); } }); }));
  assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
});

test('observed shaped queries retain their data and observers on a failed background read', async () => {
  const h = harness(); const menuKey = ['menus', 'header', 'ar']; const queryFn = async () => { throw timeout(); };
  h.qc.setQueryData(menuKey, ['header']);
  const observer = new QueryObserver(h.qc, { queryKey: menuKey, queryFn, staleTime: Infinity }); const off = observer.subscribe(() => {});
  await assert.rejects(h.run(async () => {}));
  assert.deepEqual(h.qc.getQueryData(menuKey), ['header']); assert.equal(h.qc.getQueryCache().find({ queryKey: menuKey }).getObserversCount(), 1);
  assert.equal(h.qc.getQueryCache().find({ queryKey: menuKey }).options.queryFn, queryFn);
  off(); h.qc.clear();
});

test('private commerce data is not intercepted; unused old-page shaped queries are retired', async () => {
  const h = harness(); h.qc.setQueryData(['cart', 'private'], { id: 'private' }); h.qc.setQueryData(key, ['old-home']);
  let calls = 0;
  await h.run(async () => { await h.qc.ensureQueryData({ queryKey: ['cart', 'private'], queryFn: async () => { calls++; return {}; } }); });
  assert.equal(calls, 0); assert.deepEqual(h.qc.getQueryData(['cart', 'private']), { id: 'private' });
  assert.equal(h.qc.getQueryData(key), undefined); h.qc.clear();
});

test('notice subscription is stable, clears on navigation and releases UI listeners', async () => {
  const h = harness(); h.qc.setQueryData(key, ['old']); let notices = 0;
  const off = h.guard.subscribe(() => notices++);
  await assert.rejects(h.run(async () => { await h.qc.ensureQueryData({ queryKey: key, queryFn: async () => { throw timeout(); } }); }));
  assert.ok(notices >= 2); h.navigate('/ar/brands'); assert.equal(h.guard.getSnapshot().stale, false);
  off(); const count = notices; h.navigate('/ar'); assert.equal(notices, count); h.qc.clear();
});


test('a newly required failed loader uses its error boundary, not a misleading stale-content notice', async () => {
  const h = harness();
  await assert.rejects(h.run(async () => {
    h.router.state.matches = [{ status: 'error' }];
    throw timeout();
  }));
  assert.equal(h.guard.getSnapshot().stale, false); h.qc.clear();
});

test('disabled observed queries are not force-enabled by a preview refresh', async () => {
  const h = harness(); const queryKey = ['home', 'disabled']; let calls = 0;
  h.qc.setQueryData(queryKey, ['cached']);
  const observer = new QueryObserver(h.qc, { queryKey, enabled: false, queryFn: async () => { calls++; return ['new']; } });
  const off = observer.subscribe(() => {});
  await h.run(async () => {}); assert.equal(calls, 0); assert.deepEqual(h.qc.getQueryData(queryKey), ['cached']);
  off(); h.qc.clear();
});

test('the guard rejects overlap without replacing the active query interceptor or losing cleanup', async () => {
  const h = harness(); let release; let enter;
  const started = new Promise(r => { enter = r; }); const original = h.qc.ensureQueryData;
  const first = h.run(async () => { enter(); await new Promise(r => { release = r; }); });
  await started; const active = h.qc.ensureQueryData;
  await assert.rejects(h.run(async () => {}), { name: 'StudioRefreshBusy' });
  assert.equal(h.qc.ensureQueryData, active); release(); await first;
  assert.equal(h.qc.ensureQueryData, original); assert.equal(h.subscribers, 1); h.qc.clear();
});
