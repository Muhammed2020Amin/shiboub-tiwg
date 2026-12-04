// Local order pagination only. Tokens are not Salla cursors and never leave the mock path.
import crypto from 'node:crypto';

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (message, code = 'LOCAL_CURSOR_INVALID', statusCode = 422) => {
  throw Object.assign(new Error(message), { statusCode, extra: { code } });
};
const integer = (value, fallback, max = Number.MAX_SAFE_INTEGER) => {
  if (value == null) return fallback;
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < 1 || number > max) invalid('Invalid order pagination', 'INVALID_ORDER_PAGING');
  return number;
};
const flag = value => {
  if (value == null || value === '' || value === '0' || value === 'false') return false;
  if (value === '1' || value === 'true') return true;
  invalid('Invalid with_items', 'INVALID_ORDER_ITEMS_FLAG');
};
const text = value => {
  if ((value || '').length > 120) invalid('Invalid order filter', 'INVALID_ORDER_FILTER');
  return value || '';
};
const signature = (secret, encoded) => crypto.createHmac('sha256', secret).update(`studio-order-cursor-v1\0${encoded}`).digest();
function decode(token, secret) {
  if (token.length > 4096) invalid('Invalid local order cursor');
  const parts = token.split('.');
  if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) invalid('Invalid local order cursor');
  const sig = Buffer.from(parts[1], 'base64url'), expected = signature(secret, parts[0]);
  if (sig.toString('base64url') !== parts[1] || sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) invalid('Invalid local order cursor');
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { invalid('Invalid local order cursor'); }
  const o = payload?.options;
  if (payload?.v !== 1 || !Number.isSafeInteger(payload.page) || payload.page < 1
    || !/^[a-f0-9]{64}$/.test(payload.context || '') || !/^[a-f0-9]{64}$/.test(payload.revision || '')
    || !o || !Number.isSafeInteger(o.size) || o.size < 1 || o.size > 100 || typeof o.withItems !== 'boolean'
    || typeof o.status !== 'string' || o.status.length > 120 || typeof o.feedback !== 'string' || o.feedback.length > 120)
    invalid('Invalid local order cursor');
  return payload;
}

export function localOrderPage({ account, orders, secret, storeId, url }) {
  const q = url.searchParams, cursor = q.has('cursor') ? decode(q.get('cursor'), secret) : null;
  const options = {
    size: integer(q.get('per_page'), cursor?.options.size ?? 15, 100),
    status: q.has('status') ? text(q.get('status')) : cursor?.options.status ?? '',
    feedback: q.has('feedback_status') ? text(q.get('feedback_status')) : cursor?.options.feedback ?? '',
    withItems: q.has('with_items') ? flag(q.get('with_items')) : cursor?.options.withItems ?? false,
  };
  const page = integer(q.get('page'), cursor?.page ?? 1);
  if (!Number.isSafeInteger((page - 1) * options.size)) invalid('Invalid order page', 'INVALID_ORDER_PAGING');
  const context = hash([String(storeId), String(account.id)]);
  if (cursor && (cursor.context !== context || JSON.stringify(cursor.options) !== JSON.stringify(options) || cursor.page !== page))
    invalid('Cursor does not match the account or filters', 'LOCAL_CURSOR_CONTEXT_MISMATCH');
  if (!Array.isArray(account.orders ?? [])) invalid('Invalid local account orders', 'INVALID_LOCAL_ORDERS', 500);
  const seen = new Set(), owned = [];
  for (const key of account.orders || []) {
    const id = String(key);
    if (seen.has(id) || !Object.hasOwn(orders, id)) continue;
    seen.add(id);
    const order = orders[id];
    if (order && String(order.customer?.id) === String(account.id)) owned.push(order);
  }
  const filtered = owned.filter(order => (!options.status
    || (order.status?.slug != null && String(order.status.slug) === options.status)
    || (order.status?.id != null && String(order.status.id) === options.status))
    && (!options.feedback || (order.feedback_status != null && String(order.feedback_status) === options.feedback)));
  const revision = hash(filtered.map(o => [o.id, o.status?.id, o.status?.slug, o.feedback_status]));
  if (cursor && cursor.revision !== revision) invalid('Order list changed; restart pagination', 'LOCAL_CURSOR_STALE', 409);
  const encode = page => {
    const encoded = Buffer.from(JSON.stringify({ v: 1, context, revision, options, page })).toString('base64url');
    return `${encoded}.${signature(secret, encoded).toString('base64url')}`;
  };
  return { orders: filtered.slice((page - 1) * options.size, page * options.size), withItems: options.withItems,
    cursor: { current: page, previous: page > 1 ? encode(page - 1) : null,
      next: page * options.size < filtered.length ? encode(page + 1) : null, count: filtered.length } };
}
