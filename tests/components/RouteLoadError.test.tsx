import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteLoadError } from '../../app/components/common/RouteLoadError';

const { router } = vi.hoisted(() => ({ router: { invalidate: vi.fn(), state: { matches: [] as { status: string }[] } } }));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => router }));
vi.mock('@salla.sa/twilight-theme-engine/i18n', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));
const Fallback = () => <div>official engine error</div>;
function mount(error: Error = Object.assign(new Error('timeout'), { name: 'TimeoutError' })) {
  const reset = vi.fn();
  render(<RouteLoadError error={error} reset={reset} fallback={Fallback} />);
  return reset;
}
afterEach(() => { delete window.__STUDIO_ROUTER_LIFECYCLE__; vi.restoreAllMocks(); router.invalidate.mockReset(); router.state.matches = []; });

describe('route connection recovery', () => {
  it('acknowledges initial error-boundary hydration so Studio can retry', () => {
    const markHydrated = vi.fn();
    window.__STUDIO_ROUTER_LIFECYCLE__ = { markHydrated } as unknown as NonNullable<Window['__STUDIO_ROUTER_LIFECYCLE__']>;
    mount(); expect(markHydrated).toHaveBeenCalledOnce();
  });
  it('retains the original error boundary for non-network failures', () => {
    mount(new SyntaxError('bad module'));
    expect(screen.getByText('official engine error')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('retries read-only route loading once and resets only after success', async () => {
    router.invalidate.mockResolvedValue(undefined);
    const reset = mount(); fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(reset).toHaveBeenCalledOnce());
    expect(router.invalidate).toHaveBeenCalledExactlyOnceWith({ sync: true });
  });
  it('does not loop or reset a still-failed route', async () => {
    router.state.matches = [{ status: 'error' }]; router.invalidate.mockResolvedValue(undefined);
    const reset = mount(); fireEvent(window, new Event('online'));
    await waitFor(() => expect(router.invalidate).toHaveBeenCalledOnce());
    expect(reset).not.toHaveBeenCalled();
  });
  it('deduplicates concurrent manual/online retries and recovers from rejection', async () => {
    let reject!: (error: Error) => void;
    router.invalidate.mockImplementationOnce(() => new Promise((_resolve, r) => { reject = r; }));
    const reset = mount(); fireEvent.click(screen.getByRole('button')); fireEvent(window, new Event('online'));
    expect(router.invalidate).toHaveBeenCalledOnce(); reject(new Error('still offline'));
    await waitFor(() => expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false));
    expect(reset).not.toHaveBeenCalled();
    router.invalidate.mockResolvedValue(undefined); fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(reset).toHaveBeenCalledOnce());
  });
  it('does not fetch while offline and unsubscribes online on unmount', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const view = render(<RouteLoadError error={Object.assign(new Error(), { name: 'TimeoutError' })} reset={vi.fn()} fallback={Fallback} />);
    fireEvent.click(screen.getByRole('button')); expect(router.invalidate).not.toHaveBeenCalled();
    view.unmount(); fireEvent(window, new Event('online')); expect(router.invalidate).not.toHaveBeenCalled();
  });
});
