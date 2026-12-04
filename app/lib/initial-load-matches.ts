export interface InitialLoadMatch {
  status: string;
  error?: unknown;
}

// A fresh QueryClient identifies one SSR router/request. Weak keys avoid holding
// abandoned requests alive. No process-wide status flag, settings or tokens.
const pending = new WeakMap<object, () => readonly InitialLoadMatch[]>();

export function registerInitialLoadMatches(client: object, read: () => readonly InitialLoadMatch[]) {
  pending.set(client, read);
}

export function takeInitialLoadMatches(client: object): readonly InitialLoadMatch[] {
  const read = pending.get(client);
  pending.delete(client);
  return read?.() || [];
}
