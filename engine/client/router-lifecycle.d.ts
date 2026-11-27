import type { AnyRouter } from '@tanstack/react-router';

export interface StudioRouterLifecycle {
  router: AnyRouter;
  ready: Promise<void>;
  markHydrated(routeId?: string): void;
  status: 'hydrating' | 'ready' | 'failed';
}

declare global {
  interface Window {
    __STUDIO_ROUTER_LIFECYCLE__?: StudioRouterLifecycle;
  }
}

export function installStudioRouterLifecycle<T extends AnyRouter>(router: T, target?: Window): T;



export function withStudioPageHydration<T>(component: T, routeId: string): T;
