import type { ComponentType, ReactNode } from 'react';
import { Scripts, useRouter, useRouterState, type ErrorComponentProps } from '@tanstack/react-router';
import themeTranslations from 'virtual:twilight/theme-translations';
import { recoveryRuntime, recoveryRuntimeScript } from '../../lib/root-recovery';
import { isTransientNetworkError } from '../../lib/network-error';
import { ConnectionRetry } from './RouteLoadError';

// Router's pathname has already had the dynamic store base stripped by rewrite.
export function recoveryLocale(pathname: string): 'ar' | 'en' {
  return /^\/(?:dev-[^/]+\/)?en(?:\/|$)/.test(pathname) ? 'en' : 'ar';
}

function useRecoveryText() {
  const locale = useRouterState({ select: (state) => recoveryLocale(state.location.pathname) });
  const messages = themeTranslations[`${locale}.trans`] || {};
  return { locale, t: (key: string, fallback: string) => messages[key] || fallback };
}

export function RootLoadError({ fallback: Fallback, ...props }: ErrorComponentProps & {
  fallback: ComponentType<ErrorComponentProps>;
}) {
  if (!isTransientNetworkError(props.error)) return <Fallback {...props} />;
  return <RootConnectionRetry {...props} />;
}

function RootConnectionRetry(props: ErrorComponentProps) {
  const { t } = useRecoveryText();
  return <ConnectionRetry {...props} translate={t} />;
}

// The failure is before settings and i18n are ready: no store head, SDK, layout,
// merchant snippets or provider hooks may be mounted here. Scripts is essential
// for Start to hydrate this error document and retry in the same document.
export function RootRecoveryDocument({ children }: { children: ReactNode }) {
  const { locale, t } = useRecoveryText();
  const nonce = useRouter().options.ssr?.nonce;
  return (
    <html lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'} suppressHydrationWarning>
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{t('network.unavailable_title', 'تعذر الاتصال مؤقتًا')}</title>
        <script nonce={nonce} id="salla-runtime-env" dangerouslySetInnerHTML={{ __html: recoveryRuntimeScript(recoveryRuntime()) }} />
        <style nonce={nonce}>{`
          body { margin: 0; font-family: system-ui, sans-serif; color: #111827; background: #f9fafb; }
          [data-testid="connection-retry"] { max-width: 36rem; margin: 15vh auto; padding: 2rem; text-align: center; }
          [data-testid="connection-retry"] h1 { font-size: 1.5rem; }
          [data-testid="connection-retry"] p { line-height: 1.8; }
          [data-testid="connection-retry"] button { margin-top: 1rem; padding: .75rem 1.5rem; border: 0; border-radius: .5rem; font: inherit; cursor: pointer; --color-primary: #111827; }
          [data-testid="connection-retry"] button:disabled { opacity: .6; cursor: wait; }
        `}</style>
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

export function RootRecoveryPending() {
  const { t } = useRecoveryText();
  return <p role="status" style={{ textAlign: 'center', padding: '3rem' }}>{t('network.retrying', 'جارٍ إعادة المحاولة…')}</p>;
}
