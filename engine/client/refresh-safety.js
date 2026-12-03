// A loader awaiting ensureQueryData has no React observers. Never destroy its
// query: wait for navigation and shaped reads to settle before clearing SSR data.
export const isShapedQuery = (q) => ['store', 'home', 'menus'].includes(q.queryKey?.[0]);
export const isRunningQuery = (q) => q.state?.fetchStatus === 'fetching' || q.state?.fetchStatus === 'paused';
export const removableQuery = (q) => isShapedQuery(q) && !(q.getObserversCount?.() > 0) && !isRunningQuery(q);

export function waitForRefreshWindow(router, qc, timeoutMs = 25000) {
  const busy = () => router.state?.isLoading || router.state?.status === 'pending'
    || router.state?.pendingMatches?.length > 0
    || router.state?.matches?.some(m => m.status === 'pending')
    || qc?.getQueryCache?.().getAll().some(q => isShapedQuery(q) && isRunningQuery(q));
  if (!busy()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = [];
    const finish = (error) => {
      if (done) return;
      done = true; clearTimeout(timer); cleanup.forEach(fn => fn?.());
      if (error) reject(error); else resolve();
    };
    const check = () => { if (!busy()) finish(); };
    const timer = setTimeout(() => finish(Object.assign(new Error('Preview navigation is still loading; retry when the connection recovers'), { name: 'StudioRefreshBusy' })), timeoutMs);
    cleanup.push(router.subscribe?.('onResolved', check));
    cleanup.push(qc?.getQueryCache?.().subscribe(check));
    check();
  });
}

export function assertRenderedRoute(router) {
  const failed = router.state?.matches?.find(m => m.status === 'error');
  if (failed) throw failed.error || new Error('Preview route did not render');
}
