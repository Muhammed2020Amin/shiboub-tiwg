/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ComponentType, ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { ThemeStylesheetProps } from '@salla.sa/twilight-theme-engine/tanstack';
import { HOME_ROUTE_ID, PRODUCT_ROUTE_ID } from '../../app/lib/routeIds';

const rendered = vi.hoisted(() => ({ stylesheet: null as ThemeStylesheetProps | null, providerMounts: 0,
  state: { location: { pathname: '/ar' }, matches: [{ status: 'success', context: { settings: {} } }] as { status: string; error?: unknown; context: { settings?: unknown } }[] }
}));
const testRouter = { options: {} };


vi.mock('@tanstack/react-router', () => ({
  Scripts: () => null,
  useRouter: () => testRouter,
  useRouterState: ({ select }: { select: (state: typeof rendered.state) => unknown }) => select(rendered.state),
  Outlet: () => null,
}));
vi.mock('@tanstack/react-router-devtools', () => ({ TanStackRouterDevtools: () => null }));
vi.mock('@salla.sa/twilight-theme-engine', () => ({
  TwilightProvider: ({ children }: { children?: unknown }) => { rendered.providerMounts++; return children; },
}));
vi.mock('@salla.sa/twilight-theme-engine/tanstack', () => ({
  createTwilightRootRoute: () => (options: Record<string, unknown>) => {
    const route = { options: { errorComponent: () => null, ...options }, update(next: object) { Object.assign(route.options, next); } };
    return route;
  },
  getTwilightContext: () => ({ locale: 'ar', dir: 'rtl' }),
  ThemeStylesheet: (props: ThemeStylesheetProps) => {
    rendered.stylesheet = props;
    return null;
  },
  ThemeHeadContent: () => null,
}));
vi.mock('../../app/lib/root-recovery', () => ({ recoveryRuntime: () => ({}), recoveryRuntimeScript: () => 'window.__SALLA_RUNTIME_ENV__={};' }));
vi.mock('virtual:twilight/theme-translations', () => ({ default: {} }));
vi.mock('virtual:twilight/schema', () => ({ default: {} }));
vi.mock('../../app/components/layout/ThemeLayout', () => ({ ThemeLayout: () => null }));
vi.mock('../../app/styles/app.css?url', () => ({ default: '/app.css' }));
vi.mock('../../app/styles/critical.scss?inline', () => ({ default: '.home{color:red}' }));
vi.mock('../../app/styles/critical-product.scss?inline', () => ({ default: '.pdp{color:blue}' }));

describe('root head', () => {
  it('paints the home and product pages from their own critical CSS', async () => {
    const { Route } = await import('../../app/routes/__root');
    const Shell = (Route as unknown as { options: { shellComponent: ComponentType } }).options.shellComponent;

    renderToString(<Shell />);

    expect(rendered.stylesheet?.href).toBe('/app.css');
    expect(rendered.stylesheet?.critical).toEqual({
      [HOME_ROUTE_ID]: '.home{color:red}',
      [PRODUCT_ROUTE_ID]: '.pdp{color:blue}',
    });
  });
});

afterEach(() => {
  rendered.state.matches = [{ status: 'success', context: { settings: {} } }]; rendered.providerMounts = 0;
});
it('renders supplied root error children without mounting settings-dependent providers', async () => {
  rendered.state.matches = [{ status: 'error', context: {}, error: { name: 'TimeoutError' } }];
  const { Route } = await import('../../app/routes/__root');
  const Shell = (Route as unknown as { options: { shellComponent: ComponentType<{ children: ReactNode }> } }).options.shellComponent;
  const html = renderToString(<Shell><section>root boundary, not Outlet</section></Shell>);
  expect(html).toContain('root boundary, not Outlet'); expect(html).toContain('<html'); expect(rendered.providerMounts).toBe(0);
});
it('does not nest the official full-document root fallback inside another document', async () => {
  rendered.state.matches = [{ status: 'error', context: {}, error: new SyntaxError('bad code') }];
  const { Route } = await import('../../app/routes/__root');
  const Shell = (Route as unknown as { options: { shellComponent: ComponentType<{ children: ReactNode }> } }).options.shellComponent;
  const html = renderToString(<Shell><html><head /><body>official failure</body></html></Shell>);
  expect(html.match(/<html/g)).toHaveLength(1); expect(html).toContain('official failure'); expect(rendered.providerMounts).toBe(0);
});
