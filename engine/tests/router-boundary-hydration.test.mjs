import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { installStudioRouterLifecycle } from '../client/router-lifecycle.js';

// Exercise real committed React effects, not an imperative markHydrated stub.
for (const key of ['defaultNotFoundComponent', 'defaultErrorComponent']) {
  test(`cold ${key} preserves official UI and releases navigation after commit`, async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://studio.test/ar/missing' });
    const old = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
    globalThis.window = dom.window; globalThis.document = dom.window.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    let rendered; let unsubscribed = 0; let navigations = 0; let updates = 0;
    const Boundary = ({ message }) => createElement('h1', { 'data-official-boundary': key }, message);
    Boundary.preload = () => 'preload preserved';
    const target = new EventTarget();
    const router = {
      options: { [key]: Boundary },
      state: { matches: [{ routeId: '__root__' }] },
      update(next) { this.options = { ...this.options, ...next }; updates++; },
      subscribe(name, fn) { assert.equal(name, 'onRendered'); rendered = fn; return () => unsubscribed++; },
      async navigate() { navigations++; return 'navigated'; },
      async invalidate() { return 'invalidated'; },
    };
    let root;
    try {
      installStudioRouterLifecycle(router, target);
      dom.window.__STUDIO_ROUTER_LIFECYCLE__ = target.__STUDIO_ROUTER_LIFECYCLE__;
      const Wrapped = router.options[key];
      assert.equal(Wrapped.preload, Boundary.preload);
      assert.equal(renderToString(createElement(Wrapped, { message: 'Official boundary' })), renderToString(createElement(Boundary, { message: 'Official boundary' })));
      assert.equal(target.__STUDIO_ROUTER_LIFECYCLE__.status, 'hydrating', 'SSR must not signal client hydration');
      const pending = router.navigate({ href: '/ar' });
      rendered(); await Promise.resolve();
      assert.equal(navigations, 0, 'router render alone is insufficient');
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root.render(createElement(Wrapped, { message: 'Official boundary' })); });
      assert.equal(await pending, 'navigated');
      assert.equal(target.__STUDIO_ROUTER_LIFECYCLE__.status, 'ready');
      assert.equal(dom.window.document.querySelector('h1').textContent, 'Official boundary');
      assert.equal(navigations, 1); assert.equal(unsubscribed, 1);
      installStudioRouterLifecycle(router, target);
      assert.equal(router.options[key], Wrapped); assert.equal(updates, 1, 'no nested wrappers on reinstall');
    } finally {
      if (root) await act(async () => root.unmount());
      // Ensure cleanup even if a failed assertion leaves the readiness gate open.
      target.__STUDIO_ROUTER_LIFECYCLE__?.markHydrated();
      dom.window.close();
      if (old.window === undefined) delete globalThis.window; else globalThis.window = old.window;
      if (old.document === undefined) delete globalThis.document; else globalThis.document = old.document;
      if (old.act === undefined) delete globalThis.IS_REACT_ACT_ENVIRONMENT; else globalThis.IS_REACT_ACT_ENVIRONMENT = old.act;
    }
  });
}

test('a parent layout cannot acknowledge a still-unhydrated leaf page', async () => {
  const target = new EventTarget(); let rendered; let navigations = 0;
  const router = {
    state: { matches: [{ routeId: '__root__' }, { routeId: '/{-$locale}/products' }] },
    subscribe(name, fn) { rendered = fn; return () => {}; },
    async navigate() { navigations++; }, async invalidate() {},
  };
  installStudioRouterLifecycle(router, target);
  const pending = router.navigate(); rendered();
  target.__STUDIO_ROUTER_LIFECYCLE__.markHydrated('__root__');
  await Promise.resolve(); assert.equal(navigations, 0);
  assert.equal(target.__STUDIO_ROUTER_LIFECYCLE__.status, 'hydrating');
  target.__STUDIO_ROUTER_LIFECYCLE__.markHydrated('/{-$locale}/products');
  await pending; assert.equal(navigations, 1);
});
