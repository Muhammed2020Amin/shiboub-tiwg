// Runs as a classic head script BEFORE the SDK. Mock visitor keys only; live storage is untouched.
export function installSimulationStorage(runtime, host = globalThis) {
  if (runtime.mode !== 'mock' || !/^\d{1,20}$/.test(String(runtime.storeId)) || host.__STUDIO_SIM_STORAGE__) return;
  const keys = new Set(['token', 'user', 'cart', 'salla::wishlist', 'salla::wishlist-hydrated-user', 'salla::availability']);
  try {
    const local = host.localStorage, session = host.sessionStorage, proto = host.Storage.prototype;
    const originals = { getItem: proto.getItem, setItem: proto.setItem, removeItem: proto.removeItem };
    const nameFor = (storage, name) => (storage === local || storage === session) && keys.has(String(name))
      ? `studio:sim:${runtime.storeId}:${name}` : name;
    for (const method of Object.keys(originals)) proto[method] = function (key, ...args) {
      return originals[method].call(this, nameFor(this, key), ...args);
    };
    host.__STUDIO_SIM_STORAGE__ = { storeId: String(runtime.storeId) };
    // Store2 expects JSON values, whereas the engine's compatibility cookie is a raw JWT.
    const raw = host.document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('token='))?.slice(6);
    let token = null;
    try {
      const value = decodeURIComponent(raw || ''), part = value.split('.')[1];
      const claims = JSON.parse(host.atob(part.replace(/-/g, '+').replace(/_/g, '/')));
      if (claims.sim === true && String(claims.store_id) === String(runtime.storeId)) token = value;
    } catch {}
    if (token) local.setItem('token', JSON.stringify(token));
    else { local.removeItem('token'); local.removeItem('user'); }
  } catch { /* Private browsing/storage denial: server-side store/cookie isolation still applies. */ }
}
