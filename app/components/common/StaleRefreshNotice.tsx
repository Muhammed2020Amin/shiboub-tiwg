import { useSyncExternalStore } from 'react';
import { useRouterState } from '@tanstack/react-router';
import themeTranslations from 'virtual:twilight/theme-translations';
import { recoveryLocale } from './RootRecovery';
import type { StaleRefreshGuard } from '../../../engine/client/stale-refresh.js';

const EMPTY = Object.freeze({ stale: false, busy: false });
const serverSnapshot = () => EMPTY;

// Only Studio installs the guard. Production / first-load errors keep their
// existing rendering; no extra shell, snapshot tree or customer data is saved.
export function StaleRefreshNotice() {
  const guard = typeof window === 'undefined' ? undefined : window.__STUDIO_STALE_REFRESH__;
  return guard ? <Notice guard={guard} /> : null;
}

function Notice({ guard }: { guard: StaleRefreshGuard }) {
  // A failed refresh must not depend on the provider adopting a newly created
  // i18n instance. Match the canonical route, like the initial-recovery UI.
  const locale = useRouterState({ select: state => recoveryLocale(state.location.pathname) });
  const messages = themeTranslations[`${locale}.trans`] || {};
  const t = (key: string, fallback: string) => messages[key] || fallback;
  const state = useSyncExternalStore(guard.subscribe, guard.getSnapshot, serverSnapshot);
  if (!state.stale) return null;
  return (
    <aside role="status" aria-live="polite" lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'} data-testid="stale-refresh-notice"
      className="container my-4 rounded-lg border p-4 text-start"
      style={{ borderColor: '#b45309', backgroundColor: '#fffbeb', color: '#78350f' }}>
      <p>{t('network.stale_preview', 'تعذّر تحديث المعاينة. المعروض هو آخر محتوى متاح وقد لا يعكس أحدث التعديلات.')}</p>
      <button type="button" disabled={state.busy}
        className="mt-2 rounded border px-4 py-2 disabled:opacity-60"
        onClick={() => window.dispatchEvent(new Event('studio:retry-refresh'))}>
        {state.busy ? t('network.retrying', 'جارٍ إعادة المحاولة…') : t('network.retry', 'إعادة المحاولة')}
      </button>
    </aside>
  );
}
