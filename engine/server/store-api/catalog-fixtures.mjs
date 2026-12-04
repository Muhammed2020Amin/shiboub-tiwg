// Mock-only partial category inventory, derived from recorded category details.
// This never records new fixtures, substitutes another store/scope/locale, or runs in live fallback.
import { allFixtures } from './fixtures.mjs';
import { fixtureBelongsToStore } from '../store-resources.mjs';

const idValue = value => (typeof value === 'string' && value.trim().length > 0)
  || (Number.isSafeInteger(value) && value > 0);
const keyOf = node => String(idValue(node.id_) ? node.id_ : node.id);
const validNode = node => node && typeof node === 'object' && !Array.isArray(node)
  && idValue(node.id) && typeof node.name === 'string' && typeof node.url === 'string' && node.url.trim().length > 0;

function categoryNode(node, ancestors = new Set(), depth = 0, overrides = null) {
  if (!validNode(node)) return null;
  node = overrides?.get(keyOf(node))?.node || node;
  if (ancestors.has(keyOf(node))) return null;
  const next = new Set(ancestors).add(keyOf(node)), copy = { ...node };
  for (const field of ['sub_categories', 'items']) if (Array.isArray(node[field])) {
    const seen = new Set();
    copy[field] = depth >= 12 ? [] : node[field].map(child => categoryNode(child, next, depth + 1, overrides))
      .filter(child => {
        if (!child || seen.has(keyOf(child))) return false;
        seen.add(keyOf(child)); return true;
      });
  }
  if (node.sub_categories != null && !Array.isArray(node.sub_categories)) copy.sub_categories = [];
  if (node.items != null && !Array.isArray(node.items)) copy.items = null;
  return copy;
}

export function findCategoryListFixture(req, { strictCatalog = false } = {}) {
  if (strictCatalog || req.method !== 'GET' || req.path !== '/categories') return null;
  let parts;
  try { parts = JSON.parse(req.scope); } catch { return null; }
  if (!Array.isArray(parts) || parts.length !== 7 || !parts.every(p => typeof p === 'string')
    || !/^\d{1,20}$/.test(parts[0])) return null;
  // The documented list has no filters/paging. Do not fake semantics for unknown parameters.
  for (const [name, value] of new URLSearchParams(req.query || ''))
    if (name !== 'lang' || value !== req.lang) return null;
  const legacyAllowed = parts.slice(1, 6).every(p => p === '') && parts[6] === 'engine';
  const candidates = new Map();
  for (const fixture of allFixtures()) {
    const r = fixture.request, match = /^\/categories\/([A-Za-z0-9_-]+)$/.exec(r?.path || '');
    if (r?.method !== 'GET' || !match || r.lang !== req.lang || !Number.isInteger(fixture.status) || fixture.status < 200 || fixture.status >= 300
      || fixture.body?.success === false) continue;
    const scoped = r.scope === req.scope;
    if (!scoped && (r.scope || !legacyAllowed || !fixtureBelongsToStore(fixture, parts[0], { allowLegacy: true }))) continue;
    const node = categoryNode(fixture.body?.data);
    if (!node || ![String(node.id), String(node.id_)].includes(match[1])) continue;
    const key = keyOf(node), previous = candidates.get(key);
    const candidate = { node, rank: scoped ? 1 : 0, at: Date.parse(fixture.recorded_at) || 0,
      path: `${r.path}?${r.query || ''}` };
    if (!previous || candidate.rank > previous.rank || (candidate.rank === previous.rank
      && (candidate.at > previous.at || (candidate.at === previous.at && candidate.path < previous.path))))
      candidates.set(key, candidate);
  }
  const rows = [...candidates.values()].map(c => categoryNode(c.node, new Set(), 0, candidates)).sort((a, b) => keyOf(a).localeCompare(keyOf(b), 'en', { numeric: true }));
  const children = new Set();
  const visit = node => {
    for (const field of ['sub_categories', 'items']) for (const child of Array.isArray(node[field]) ? node[field] : []) {
      if (!validNode(child)) continue;
      children.add(keyOf(child)); visit(child);
    }
  };
  // categoryNode has already bounded depth and removed ancestor-id cycles.
  for (const row of rows) visit(row);
  const roots = rows.filter(row => !children.has(keyOf(row)));
  return { kind: 'derived', approximate: true, fixture: { request: { ...req }, status: 200,
    body: { status: 200, success: true, data: structuredClone(roots.length ? roots : rows),
      simulation: { partial: true, source: 'category-detail-fixtures' } } } };
}
