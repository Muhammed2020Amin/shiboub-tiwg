import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Scripts, useRouterState } from '@tanstack/react-router';
import { TwilightProvider } from '@salla.sa/twilight-theme-engine';
import {
  createTwilightRootRoute,
  getTwilightContext,
  ThemeHeadContent,
  ThemeStylesheet,
} from '@salla.sa/twilight-theme-engine/tanstack';
import { TanStackRouterDevtools } from '@tanstack/react-router-devtools';
import themeTranslations from 'virtual:twilight/theme-translations';
import devSchema from 'virtual:twilight/schema';
import { ThemeLayout } from '../components/layout/ThemeLayout';
import { StaleRefreshNotice } from '../components/common/StaleRefreshNotice';
import { RecoveredScripts } from '../components/common/RecoveredScripts';
import { RootLoadError, RootRecoveryDocument, RootRecoveryPending } from '../components/common/RootRecovery';
import { isTransientNetworkError } from '../lib/network-error';
import { HOME_ROUTE_ID, PRODUCT_ROUTE_ID } from '../lib/routeIds';
import appCssUrl from '../styles/app.css?url';
import homeCriticalCss from '../styles/critical.scss?inline';
import productCriticalCss from '../styles/critical-product.scss?inline';

// Dev-only: reads the theme's local twilight.json (settings + components),
// fills defaults, and lets you edit them live. Imported from the engine's `/dev`
// subpath under an import.meta.env.DEV gate so it is tree-shaken from prod builds.
const DevSettingsWidget = import.meta.env.DEV
  ? lazy(() =>
      import('@salla.sa/twilight-theme-engine/dev').then((m) => ({ default: m.DevSettingsWidget }))
    )
  : null;

export const Route = createTwilightRootRoute()({
  shellComponent: RootComponent,
  pendingComponent: RootRecoveryPending,
});

// Preserve the official error rendering for auth/missing/config/program errors.
const EngineRootError = Route.options.errorComponent;
if (EngineRootError) {
  Route.update({ errorComponent: (props) => <RootLoadError {...props} fallback={EngineRootError} /> });
}

// Server-only strings: the client bundle skips them; hydration adopts the inlined <style> by its href.
const CRITICAL_CSS = {
  [HOME_ROUTE_ID]: import.meta.env.SSR ? homeCriticalCss : '',
  [PRODUCT_ROUTE_ID]: import.meta.env.SSR ? productCriticalCss : '',
};

function RootComponent({ children }: { children: ReactNode }) {
  const phase = useRouterState({ select: (state) => {
    const root = state.matches[0];
    if (root?.status === 'error' && !isTransientNetworkError(root.error)) return 'official-error';
    return root?.context?.settings ? 'ready' : 'recovering';
  } });
  const [startedWithoutSettings] = useState(phase === 'recovering');
  // The root boundary is INSIDE its shell. Do not mount TwilightProvider here
  // until settings exist, and render the supplied boundary rather than Outlet
  // (which would bypass an error in the root's own beforeLoad).
  if (phase === 'official-error') return children;
  if (phase === 'recovering') return <RootRecoveryDocument>{children}</RootRecoveryDocument>;
  return <LoadedRootDocument recovered={startedWithoutSettings}>{children}</LoadedRootDocument>;
}

function LoadedRootDocument({ children, recovered }: { children: ReactNode; recovered: boolean }) {
  const ctx = getTwilightContext();
  return (
    <html lang={ctx.locale} dir={ctx.dir} suppressHydrationWarning>
      <head>
        <meta charSet="UTF-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* Home and product paint from inline critical CSS; `bootClient` adds the full sheet once
            their first screen has painted. Other routes: the full sheet blocks, as before. */}
        <ThemeStylesheet href={appCssUrl} critical={CRITICAL_CSS} />
        <ThemeHeadContent />
      </head>
      <body suppressHydrationWarning>
        <noscript>
          To get full functionality of this site you need to enable JavaScript.
          <a href="https://www.enable-javascript.com/" rel="noreferrer" target="_blank">
            To enable JavaScript on webpage
          </a>
          .
        </noscript>
        <TwilightProvider
          translations={themeTranslations}
          layout={ThemeLayout}
          toastMobilePosition="top-center"
        >
          <StaleRefreshNotice />
          {children}
        </TwilightProvider>
        {recovered && <RecoveredScripts />}
        <TanStackRouterDevtools position="bottom-right" />
        {DevSettingsWidget && (
          <Suspense fallback={null}>
            <DevSettingsWidget schema={devSchema} />
          </Suspense>
        )}
        <Scripts />
      </body>
    </html>
  );
}
