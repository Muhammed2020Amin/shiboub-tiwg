import type { AnyRouter } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
export interface StaleRefreshGuard {
  subscribe(listener: () => void): () => void;
  getSnapshot(): { stale: boolean; busy: boolean };
  run(operation: (retaining: boolean) => Promise<void>, getSession?: () => string): Promise<void>;
}
export function createStaleRefreshGuard(options: {
  router: AnyRouter;
  queryClient: QueryClient;
  getIdentity: () => string;
  isTransient: (error: unknown) => boolean;
}): StaleRefreshGuard;
declare global {
  interface Window { __STUDIO_STALE_REFRESH__?: StaleRefreshGuard; }
}
