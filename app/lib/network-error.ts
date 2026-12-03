// Do not confuse a missing resource, authentication or a programming exception
// with a temporary connection failure. Cause chains include SettingsError.
export function isTransientNetworkError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object' && !seen.has(current); depth++) {
    seen.add(current);
    const e = current as { name?: string; message?: string; reason?: string; status?: number; response?: { status?: number }; cause?: unknown };
    const status = e.response?.status;
    if (status !== undefined) return [502, 503, 504].includes(status);
    if (['TimeoutError', 'CancelledError', 'AbortError', 'StudioRefreshBusy', 'StudioChunkLoadError'].includes(e.name || '')) return true;
    if (e.name === 'SettingsError') {
      if (e.reason === 'http') return [502, 503, 504].includes(e.status || 0);
      if (['timeout', 'network'].includes(e.reason || '')) return true;
      if (e.reason) return false; // Never reinterpret typed auth/missing/config errors.
    }
    // SettingsError details are stripped by the default SSR Error serializer.
    // Recognize only the installed engine's exact message formats, not generic
    // 'store unavailable' text or arbitrary HTTP error bodies.
    if (['Error', 'SettingsError'].includes(e.name || '') && (
      /^The Salla API did not answer the settings request for store "[^"\r\n]+" within \d+ ms\.$/.test(e.message || '') ||
      /^The Salla API could not be reached for the settings request for store "[^"\r\n]+"\.$/.test(e.message || '') ||
      /^The Salla API answered the settings request for store "[^"\r\n]+" with HTTP (502|503|504)(?:: [^\r\n]*)?\.$/.test(e.message || '')
    )) return true;
    // TanStack's SSR Error serializer preserves message but not subclass name.
    // Match only the API client's exact read-timeout format, not arbitrary text.
    if (e.name === 'Error' && /^Request timed out: (GET|HEAD) https?:\/\//.test(e.message || '')) return true;
    if (e.name === 'TypeError' && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource)/.test(e.message || '')) return true;
    current = e.cause;
  }
  return false;
}
