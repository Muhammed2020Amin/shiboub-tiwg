// Studio route chunks are reads, not mutations. One bounded recovery attempt,
// without letting a transient import failure trigger Router's document reload.
const missingModule = (e) => e instanceof TypeError && /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(e.message);
export async function retryStudioModule(importer, target = typeof window === 'undefined' ? null : window, timeoutMs = 15000) {
  try { return await importer(); }
  catch (error) {
    if (!target || !missingModule(error)) throw error;
    if (target.navigator.onLine === false) {
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); target.removeEventListener('online', finish); resolve(); };
        const timer = setTimeout(finish, timeoutMs);
        target.addEventListener('online', finish, { once: true });
        if (target.navigator.onLine !== false) finish();
      });
    }
    try {
      if (target.navigator.onLine === false) throw error;
      return await importer();
    } catch (cause) {
      // Intentionally not a module-not-found-shaped message: the connection UI,
      // not lazyRouteComponent's location.reload(), owns further user retries.
      throw Object.assign(new Error('The page module could not be loaded', { cause }), { name: 'StudioChunkLoadError' });
    }
  }
}
