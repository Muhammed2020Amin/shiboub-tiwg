// Captured, store-scoped simulation persistence. Never swap a global db after an await.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SECRETS_DIR, loadStudioConfig, writeJson } from '../config.mjs';
import { stateStoreId } from '../theme-state.mjs';

export const LEGACY_SIM_FILE = process.env.STUDIO_SIM_FILE || path.join(SECRETS_DIR, 'simulation.json');
const ROOT = path.join(path.dirname(LEGACY_SIM_FILE), path.basename(LEGACY_SIM_FILE, '.json') + '.stores');
export const SIM_MIGRATION_FILE = path.join(ROOT, 'migration.json');
const BOOT_STORE_ID = loadStudioConfig().storeId;
const context = new AsyncLocalStorage(), entries = new Map();
let migration;
const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const emptySimulation = () => ({ version: 1, secret: crypto.randomBytes(32).toString('hex'), seq: 900000001, sessions: {}, carts: {}, accounts: {}, orders: {} });
function validate(value) {
  if (!plain(value) || ![1, 2].includes(value.version) || typeof value.secret !== 'string' || value.secret.length < 16
    || !Number.isSafeInteger(value.seq) || value.seq < 0 || !['sessions', 'carts', 'accounts', 'orders'].every((key) => plain(value[key])))
    throw new Error('Invalid simulation state; original retained, refusing silent reset');
  return value;
}
function migrationPlan() {
  if (migration) return migration;
  if (fs.existsSync(SIM_MIGRATION_FILE)) {
    const plan = JSON.parse(fs.readFileSync(SIM_MIGRATION_FILE, 'utf8'));
    if (plan.version !== 1 || (plan.snapshot ? typeof plan.owner_store_id !== 'string' || !/^\d{1,20}$/.test(plan.owner_store_id) : plan.owner_store_id !== null))
      throw new Error('Invalid simulation migration owner');
    if (plan.snapshot) validate(plan.snapshot);
    return (migration = plan);
  }
  const snapshot = BOOT_STORE_ID && fs.existsSync(LEGACY_SIM_FILE) ? validate(JSON.parse(fs.readFileSync(LEGACY_SIM_FILE, 'utf8'))) : null;
  return (migration = { version: 1, owner_store_id: snapshot ? BOOT_STORE_ID : null, snapshot, created_at: new Date().toISOString() });
}
export const legacySimulationOwner = () => migrationPlan().owner_store_id;
export const simulationFileForStore = (storeId) => path.join(ROOT, stateStoreId(storeId) + '.json');
function secureRoot() { fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 }); fs.chmodSync(ROOT, 0o700); }
export function initializeSimulation() {
  if (!loadStudioConfig().storeId) return { owner_store_id: null };
  const plan = migrationPlan();
  secureRoot();
  if (!fs.existsSync(SIM_MIGRATION_FILE)) writeJson(SIM_MIGRATION_FILE, plan);
  if (plan.snapshot && !fs.existsSync(simulationFileForStore(plan.owner_store_id)))
    writeJson(simulationFileForStore(plan.owner_store_id), { ...plan.snapshot, version: 2, store_id: plan.owner_store_id });
  return { owner_store_id: plan.owner_store_id };
}
function entryFor(storeId) {
  if (entries.has(storeId)) { const entry = entries.get(storeId); entries.delete(storeId); entries.set(storeId, entry); return entry; }
  const file = simulationFileForStore(storeId);
  let db;
  if (fs.existsSync(file)) {
    db = validate(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (db.version !== 2 || db.store_id !== storeId) throw new Error('Simulation store identity mismatch');
  } else {
    const plan = migrationPlan();
    db = plan.owner_store_id === storeId ? structuredClone(plan.snapshot) : emptySimulation();
  }
  const entry = { storeId, db, products: new Map(), warmedAt: 0, active: 0 };
  entries.set(storeId, entry);
  return entry;
}
function trim() {
  for (const [id, entry] of entries) { if (entries.size <= 32) break; if (!entry.active) entries.delete(id); }
}
export function simulationStoreId() { return context.getStore()?.storeId || stateStoreId(); }
export function simulationEntry() { return context.getStore() || entryFor(simulationStoreId()); }
export function simulationDb() { return simulationEntry().db; }
export function withSimulationStore(storeId, action) {
  const id = stateStoreId(storeId ?? simulationStoreId());
  if (context.getStore()?.storeId === id) return action();
  const entry = entryFor(id); entry.active++;
  const release = () => { entry.active--; trim(); };
  try {
    const result = context.run(entry, action);
    if (result && typeof result.then === 'function') return result.finally(release);
    release(); return result;
  } catch (error) { release(); throw error; }
}
export function persistSimulation() {
  const entry = simulationEntry();
  initializeSimulation();
  writeJson(simulationFileForStore(entry.storeId), { ...entry.db, version: 2, store_id: entry.storeId });
}
