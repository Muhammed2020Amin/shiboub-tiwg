import { isShapedQuery, isRunningQuery } from './refresh-safety.js';

const EMPTY = Object.freeze({ stale: false, busy: false });
const superseded = () => Object.assign(new Error('Preview identity changed during refresh'), { name: 'StudioRefreshSuperseded' });

// Studio-only, data-level stale-while-revalidate. No saved DOM, route matches,
// HTML, localStorage, or private commerce/customer queries are replayed.
export function createStaleRefreshGuard({ router, queryClient: qc, getIdentity, isTransient }) {
  let state = EMPTY, owner = null, active = false;
  const listeners = new Set();
  const publish = (next, current) => {
    state = next; owner = current;
    for (const fn of listeners) fn();
  };
  router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation }) => {
    if (fromLocation?.href !== toLocation?.href) publish(EMPTY, null);
  });
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot() { return !owner || owner() ? state : EMPTY; },
    async run(operation, getSession = () => '') {
      if (active) throw Object.assign(new Error('Preview refresh is already running'), { name: 'StudioRefreshBusy' });
      active = true;
      const identity = getIdentity(), session = getSession();
      let navigated = false;
      const current = () => !navigated && getIdentity() === identity && getSession() === session;
      const unsubscribe = router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation }) => {
        if (fromLocation?.href !== toLocation?.href) navigated = true;
      });
      const hasView = router.state.matches?.length > 0 && router.state.matches.every(m => m.status === 'success');
      const previousEnsure = qc.ensureQueryData;
      const snapshots = new Map(qc.getQueryCache().getAll()
        .filter(q => isShapedQuery(q) && q.state.status === 'success' && q.state.data !== undefined && !isRunningQuery(q))
        .map(q => [q.queryHash, { queryKey: q.queryKey, data: q.state.data, updatedAt: q.state.dataUpdatedAt }]));
      const reads = new Map(), retained = new Set(), functions = [];
      let staleError = null;
      const read = (options) => {
        const query = qc.getQueryCache().find({ queryKey: options.queryKey, exact: true });
        if (!hasView || !current() || !query || !isShapedQuery(query) || typeof options.queryFn !== 'function') {
          return previousEnsure.call(qc, options);
        }
        if (reads.has(query.queryHash)) return reads.get(query.queryHash);
        const saved = snapshots.get(query.queryHash);
        const queryFn = async (context) => {
          try {
            const data = await options.queryFn(context);
            if (!current()) throw superseded();
            return data;
          } catch (error) {
            if (saved && current() && isTransient(error)) {
              staleError = error; retained.add(query.queryHash);
              return saved.data;
            }
            throw error;
          }
        };
        functions.push({ query, original: options.queryFn, wrapped: queryFn });
        const promise = qc.fetchQuery({ ...options, queryFn, staleTime: 0 });
        reads.set(query.queryHash, promise);
        return promise;
      };
      if (hasView) qc.ensureQueryData = read;
      publish({ stale: this.getSnapshot().stale, busy: true }, current);
      try {
        await operation(hasView);
        if (!current()) throw superseded();
        if (hasView) {
          // useQuery-only shaped data (e.g. header menus / page blocks) also
          // refreshes without deleting observers or losing its successful data.
          for (const query of qc.getQueryCache().getAll()) {
            if (isShapedQuery(query) && query.getObserversCount() > 0 && !query.isDisabled() && !isRunningQuery(query)) await read(query.options);
          }
          // Do not keep an idle previous page fresh after a merchant edit.
          qc.removeQueries({ predicate: q => isShapedQuery(q) && !reads.has(q.queryHash)
            && !q.getObserversCount() && !isRunningQuery(q) });
        }
        if (staleError) throw staleError; // never acknowledge retained data as a successful refresh
        publish(EMPTY, null);
      } catch (error) {
        const stillRendered = router.state.matches?.every(m => m.status === 'success');
        if (hasView && stillRendered && current() && isTransient(error)) publish({ stale: true, busy: false }, current);
        else publish(EMPTY, null);
        throw error;
      } finally {
        if (qc.ensureQueryData === read) qc.ensureQueryData = previousEnsure;
        for (const hash of retained) {
          const saved = snapshots.get(hash);
          if (current() && saved) qc.setQueryData(saved.queryKey, saved.data, { updatedAt: saved.updatedAt });
        }
        // Restore only our own temporary query functions; no private state edits.
        for (const { query, original, wrapped } of functions) {
          if (query.options.queryFn === wrapped) query.setOptions({ ...query.options, queryFn: original });
        }
        snapshots.clear(); reads.clear(); retained.clear();
        unsubscribe(); active = false;
        if (state.busy) publish({ ...state, busy: false }, owner);
      }
    },
  };
}
