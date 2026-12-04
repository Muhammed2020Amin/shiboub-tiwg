import { act, fireEvent, render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StaleRefreshNotice } from '../../app/components/common/StaleRefreshNotice';

const route = vi.hoisted(() => ({ pathname: '/ar' }));
vi.mock('@tanstack/react-router', () => ({ useRouterState: ({ select }: { select: (state: unknown) => unknown }) => select({ location: route }) }));
vi.mock('../../app/components/common/RootRecovery', () => ({ recoveryLocale: (p: string) => p.includes('/en') ? 'en' : 'ar' }));
vi.mock('virtual:twilight/theme-translations', () => ({ default: {
  'ar.trans': { 'network.stale_preview': 'المحتوى المعروض قديم', 'network.retry': 'إعادة المحاولة', 'network.retrying': 'جارٍ إعادة المحاولة…' },
  'en.trans': { 'network.stale_preview': 'Last available content', 'network.retry': 'Try again', 'network.retrying': 'Retrying…' },
} }));
function install(stale = true) {
  let state = { stale, busy: false };
  const listeners = new Set<() => void>();
  window.__STUDIO_STALE_REFRESH__ = {
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    getSnapshot: () => state, run: vi.fn(),
  };
  return { update(next: typeof state) { act(() => { state = next; listeners.forEach(fn => fn()); }); }, listeners };
}
afterEach(() => { cleanup(); delete window.__STUDIO_STALE_REFRESH__; route.pathname = '/ar'; vi.restoreAllMocks(); });
describe('Studio stale refresh notice', () => {
  it('does not add UI or dependencies on Studio to a normal page', () => {
    render(<StaleRefreshNotice />); expect(screen.queryByRole('status')).toBeNull();
  });
  it('remains absent for a successful view', () => {
    install(false); render(<StaleRefreshNotice />); expect(screen.queryByRole('status')).toBeNull();
  });
  it('shows accessible RTL localized warning and dispatches only a retry request', () => {
    install(); const retry = vi.fn(); window.addEventListener('studio:retry-refresh', retry);
    render(<StaleRefreshNotice />); expect(screen.getByRole('status').getAttribute('dir')).toBe('rtl');
    expect(screen.getByText('المحتوى المعروض قديم')).toBeTruthy(); fireEvent.click(screen.getByRole('button'));
    expect(retry).toHaveBeenCalledOnce(); window.removeEventListener('studio:retry-refresh', retry);
  });
  it('uses English / LTR from the canonical route even if a provider has stale translations', () => {
    route.pathname = '/dev-dynamic/en'; install(); render(<StaleRefreshNotice />);
    expect(screen.getByRole('status').getAttribute('dir')).toBe('ltr'); expect(screen.getByText('Last available content')).toBeTruthy();
    expect(screen.getByRole('button').textContent).toBe('Try again');
  });
  it('disables retry while running, then clears the notice on recovery or navigation', () => {
    const h = install(); render(<StaleRefreshNotice />); h.update({ stale: true, busy: true });
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button').textContent).toContain('جارٍ');
    h.update({ stale: false, busy: false }); expect(screen.queryByRole('status')).toBeNull();
  });
  it('unsubscribes UI listeners on unmount', () => {
    const h = install(); const view = render(<StaleRefreshNotice />); expect(h.listeners.size).toBe(1);
    view.unmount(); expect(h.listeners.size).toBe(0);
  });
});
