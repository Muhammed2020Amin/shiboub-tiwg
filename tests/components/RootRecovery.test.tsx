import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RootLoadError, RootRecoveryDocument, recoveryLocale } from '../../app/components/common/RootRecovery';

const { router } = vi.hoisted(() => ({ router: { options: {}, invalidate: vi.fn(), state: { location: { pathname: '/ar' }, matches: [] as { status: string }[] } } }));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => router,
  useRouterState: ({ select }: { select: (state: typeof router.state) => unknown }) => select(router.state),
  Scripts: () => <script data-start-hydration="retained" />,
}));
vi.mock('@salla.sa/twilight-theme-engine/i18n', () => ({ useTranslation: () => { throw new Error('i18n must not mount before settings'); } }));
vi.mock('../../app/lib/root-recovery', () => ({ recoveryRuntime: () => ({ storeIdentifier: 'dynamic-store', versionId: 'preview-version' }), recoveryRuntimeScript: () => 'window.__SALLA_RUNTIME_ENV__={"storeIdentifier":"dynamic-store","versionId":"preview-version"};' }));
const Fallback = () => <div>official root failure</div>;
const failure = () => new Error('The Salla API did not answer the settings request for store "dynamic-store" within 5000 ms.');
afterEach(() => { router.invalidate.mockReset(); router.state.matches = []; router.state.location.pathname = '/ar'; });

describe('root recovery without providers', () => {
  it('renders Arabic recovery and retries without i18n or store providers', async () => {
    router.invalidate.mockResolvedValue(undefined); const reset = vi.fn();
    render(<RootLoadError error={failure()} reset={reset} fallback={Fallback} />);
    expect(screen.getByText('تعذر الاتصال مؤقتًا')).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(reset).toHaveBeenCalledOnce());
    expect(router.invalidate).toHaveBeenCalledExactlyOnceWith({ sync: true });
  });
  it('uses English translations directly before the i18n instance exists', () => {
    router.state.location.pathname = '/en/products';
    render(<RootLoadError error={failure()} reset={vi.fn()} fallback={Fallback} />);
    expect(screen.getByText('Connection temporarily unavailable')).toBeTruthy();
    expect(screen.getByRole('button').textContent).toBe('Try again');
  });
  it.each([401, 403, 404, 410, 500])('preserves the engine fallback for settings HTTP %s', (status) => {
    render(<RootLoadError error={new Error(`The Salla API answered the settings request for store "dynamic-store" with HTTP ${status}.`)} reset={vi.fn()} fallback={Fallback} />);
    expect(screen.getByText('official root failure')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('emits a single complete document, public runtime and Start hydration scripts', () => {
    const markup = renderToStaticMarkup(<RootRecoveryDocument><div>error boundary child</div></RootRecoveryDocument>);
    expect(markup.match(/<html/g)).toHaveLength(1); expect(markup.match(/<body/g)).toHaveLength(1);
    expect(markup).toContain('dir="rtl"'); expect(markup).toContain('error boundary child');
    expect(markup).toContain('id="salla-runtime-env"'); expect(markup).toContain('data-start-hydration="retained"');
    expect(markup).not.toContain('twilight::initiated');
  });
  it('resolves only route language prefixes, not arbitrary English-looking slugs', () => {
    expect(recoveryLocale('/en')).toBe('en'); expect(recoveryLocale('/dev-shop/en/products')).toBe('en');
    expect(recoveryLocale('/ar/en')).toBe('ar'); expect(recoveryLocale('/enough')).toBe('ar');
  });
});
