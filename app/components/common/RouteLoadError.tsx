import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useTranslation } from '@salla.sa/twilight-theme-engine/i18n';
import { isTransientNetworkError } from '../../lib/network-error';

// Keep the engine's existing rendering for genuine 404/auth/programming errors.
export function RouteLoadError({ fallback: Fallback, ...props }: ErrorComponentProps & {
  fallback: ComponentType<ErrorComponentProps>;
}) {
  if (!isTransientNetworkError(props.error)) return <Fallback {...props} />;
  return <TranslatedConnectionRetry {...props} />;
}

function TranslatedConnectionRetry(props: ErrorComponentProps) {
  const { t } = useTranslation();
  return <ConnectionRetry {...props} translate={t} />;
}

// Also usable before TwilightProvider/i18n exist (initial settings failure).
export function ConnectionRetry({ reset, translate: t }: ErrorComponentProps & {
  translate: (key: string, fallback: string) => string;
}) {
  const router = useRouter();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const retry = useCallback(async () => {
    if (running.current || navigator.onLine === false) return;
    running.current = true; setBusy(true);
    try {
      // Read-only route loading, never replay a cart/order/account mutation.
      await router.invalidate({ sync: true });
      if (!router.state.matches.some(m => m.status === 'error')) reset();
    } catch { /* Keep the connection state visible; no recursive retry loop. */ }
    finally { running.current = false; setBusy(false); }
  }, [router, reset]);
  useEffect(() => {
    // An initially failed SSR route hydrates this boundary rather than its page.
    // Acknowledge that committed render too, so Studio retries are not blocked
    // forever waiting for a successful page that cannot mount until the retry.
    window.__STUDIO_ROUTER_LIFECYCLE__?.markHydrated();
  }, []);
  useEffect(() => {
    const online = () => { void retry(); };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [retry]);
  return (
    <section className="container py-16 text-center" role="status" aria-live="polite" data-testid="connection-retry">
      <h1 className="mb-4 text-2xl font-semibold">{t('network.unavailable_title', 'تعذر الاتصال مؤقتًا')}</h1>
      <p className="mb-6">{t('network.unavailable_description', 'تعذر تحميل بيانات الصفحة. تحقق من الاتصال ثم أعد المحاولة.')}</p>
      <button type="button" onClick={() => void retry()} disabled={busy}
        className="rounded-lg px-6 py-3 disabled:opacity-60"
        style={{ backgroundColor: 'var(--color-primary)', color: 'var(--color-primary-reverse, #fff)' }}>
        {busy ? t('network.retrying', 'جارٍ إعادة المحاولة…') : t('network.retry', 'إعادة المحاولة')}
      </button>
    </section>
  );
}
