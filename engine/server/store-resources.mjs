// Store identity for editor media and old unscoped public fixtures. Originals are never moved.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, FIXTURES_DIR, loadStudioConfig, writeJson } from './config.mjs';
import { stateStoreId } from './theme-state.mjs';

export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const RESOURCE_MIGRATION_FILE = path.join(DATA_DIR, 'resource-migration.json');
const BOOT_STORE_ID = loadStudioConfig().storeId;
let plan;
function resourcePlan() {
  if (plan) return plan;
  if (fs.existsSync(RESOURCE_MIGRATION_FILE)) {
    const value = JSON.parse(fs.readFileSync(RESOURCE_MIGRATION_FILE, 'utf8'));
    if (value.version !== 1 || (value.owner_store_id !== null && (typeof value.owner_store_id !== 'string' || !/^\d{1,20}$/.test(value.owner_store_id)))
      || (value.legacy_fixture_store_id !== null && (typeof value.legacy_fixture_store_id !== 'string' || !/^\d{1,20}$/.test(value.legacy_fixture_store_id)))
      || !Array.isArray(value.legacy_uploads) || value.legacy_uploads.some((name) => typeof name !== 'string' || path.basename(name) !== name))
      throw new Error('Invalid resource migration record; refusing cross-store legacy fallback');
    return (plan = value);
  }
  const known = new Set();
  if (fs.existsSync(FIXTURES_DIR)) for (const file of fs.readdirSync(FIXTURES_DIR)) {
    if (!file.endsWith('.json')) continue;
    try {
      const fx = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8'));
      const id = String(fx.body?.data?.store?.id ?? '');
      if (!fx.request?.scope && fx.request?.path === '/store/settings' && /^\d{1,20}$/.test(id)) known.add(id);
    } catch { /* Invalid fixtures are not evidence of ownership. Originals remain untouched. */ }
  }
  const fixtureOwner = known.size === 1 ? [...known][0] : known.size > 1 ? null : BOOT_STORE_ID;
  return (plan = { version: 1, owner_store_id: BOOT_STORE_ID, legacy_fixture_store_id: fixtureOwner, created_at: new Date().toISOString(),
    legacy_uploads: fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name) : [] });
}
export function initializeStoreResources() {
  if (!loadStudioConfig().storeId) return { owner_store_id: null, legacy_fixture_store_id: null };
  const value = resourcePlan();
  if (!fs.existsSync(RESOURCE_MIGRATION_FILE)) writeJson(RESOURCE_MIGRATION_FILE, value);
  return value;
}
export function uploadsForStore(storeId) { return path.join(UPLOADS_DIR, stateStoreId(storeId)); }
export function legacyUploadsForStore(storeId) {
  const value = resourcePlan();
  return value.owner_store_id === stateStoreId(storeId) ? value.legacy_uploads : [];
}
/** Scope takes precedence. Malformed scope is never treated as an unscoped legacy fixture. */
export function fixtureBelongsToStore(fixture, storeId, { allowLegacy = false } = {}) {
  const id = stateStoreId(storeId), scope = fixture.request?.scope;
  if (scope) {
    try { const parts = JSON.parse(scope); return Array.isArray(parts) && String(parts[0]) === id; }
    catch { return false; }
  }
  // Explicit identity in old settings is better evidence than the boot-store claim.
  const recordedId = fixture.body?.data?.store?.id;
  if (recordedId != null) return String(recordedId) === id;
  return allowLegacy && resourcePlan().legacy_fixture_store_id === id;
}
