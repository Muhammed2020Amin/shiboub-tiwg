import { createElement, Fragment, startTransition, useEffect } from 'react';

function StudioPageHydrated({ routeId }) {
  useEffect(() => { window.__STUDIO_ROUTER_LIFECYCLE__?.markHydrated(routeId); }, [routeId]);
  return null;
}

export function withStudioPageHydration(Component, routeId) {
  const Wrapped = (props) => createElement(Fragment, null,
    createElement(Component, props), createElement(StudioPageHydrated, { routeId }));
  // Preserve lazy component preloading supported by the router.
  Object.assign(Wrapped, Component);
  Wrapped.displayName = `StudioHydration(${routeId})`;
  return Wrapped;
}

// Studio-only adapter. Keep the official router; defer imperative operations
// until TanStack acknowledges its first committed render, not a guessed delay.
export function installStudioRouterLifecycle(router, target = window) {
  const previous = target.__STUDIO_ROUTER_LIFECYCLE__;
  if (previous?.router === router) return router;

  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A page can finish hydration without any consumer awaiting readiness yet.
  // Keep a rejected readiness promise observable, without an unhandled rejection.
  void ready.catch(() => {});
  let rendered = false;
  let hydrated = false;
  const lifecycle = {
    router, ready, status: 'hydrating',
    markHydrated(routeId) {
      const leaf = router.state?.matches?.at(-1)?.routeId;
      if (routeId && routeId !== leaf) return; // A parent layout is not the page.
      hydrated = true;
      settle();
    },
  };
  target.__STUDIO_ROUTER_LIFECYCLE__ = lifecycle;
  // A cold 404/error renders a router boundary instead of a decorated page.
  // Its committed effect must acknowledge hydration too; otherwise all links
  // and editor invalidations wait for a page that cannot mount until navigation.
  // Preserve the official boundary UI, props, and SSR behavior (effects are
  // client-only). This adapter is installed only by the Studio runtime.
  const boundaries = {};
  for (const key of ['defaultNotFoundComponent', 'defaultErrorComponent']) {
    if (router.options?.[key]) boundaries[key] = withStudioPageHydration(router.options[key]);
  }
  if (Object.keys(boundaries).length) router.update(boundaries);
  const settle = () => {
    if (!rendered || !hydrated || lifecycle.status !== 'hydrating') return;
    lifecycle.status = 'ready';
    clearTimeout(timeout);
    unsubscribe();
    resolveReady();
    target.dispatchEvent(new Event('studio:router-ready'));
  };
  const unsubscribe = router.subscribe('onRendered', () => {
    rendered = true;
    settle();
  });
  const timeout = setTimeout(() => {
    lifecycle.status = 'failed';
    unsubscribe();
    rejectReady(new Error('Studio router hydration did not complete within 30 seconds'));
  }, 30_000);

  for (const method of ['navigate', 'invalidate']) {
    const original = router[method].bind(router);
    const invoke = (args) => new Promise((resolve, reject) => {
      // Streaming Suspense boundaries may still hydrate after the first router
      // commit. A non-urgent React transition lets that hydration finish before
      // replacing the route tree, rather than forcing a client-render bailout.
      startTransition(() => {
        try { Promise.resolve(original(...args)).then(resolve, reject); }
        catch (error) { reject(error); }
      });
    });
    router[method] = (...args) => lifecycle.status === 'ready'
      ? invoke(args)
      : ready.then(() => invoke(args));
  }
  return router;
}
