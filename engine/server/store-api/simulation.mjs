// محاكاة الزائر المحلية (نظير dev/server/simulation.mjs في Twig) — سلة · دخول · مفضلة · طلبات.
//
// المبدأ كما في Twig: لا كتابة صاعدة أبدًا. كل ما يخص الزائر يُحفظ محليًا في
// engine/.secrets/simulation.stores/<store-id>.json (0600) في وضع mock فقط؛ الكتالوج وحده يأتي
// من البيانات (تجهيزات أو المتجر الحي).
//
// الهوية:
//   ضيف  ← كوكي studio_sim (HttpOnly) يُنشأ عند أول طلب Store API من المتصفح؛ SSR يمرّره
//          داخليًا في x-studio-sim (requestContext).
//   عميل ← JWT محلي (HS256، sub = رقم الحساب، exp) — SDK يفكّه ويقارن sub بـ user.id، والمحرك
//          يرسله Authorization: Bearer من كوكي token (يكتبه خادمنا عند التحقق لأن كوكي المحرك
//          Secure ويسقط على http).
//
// الدخول: صفحة الحسابات المحلية (/__studio/accounts) تحل محل iframe ‏accounts.salla.com
// (login.url) وتستدعي auth/{type}/send_verification ← verify ← register هنا. رمز التحقق: 1111.
import path from 'node:path';
import crypto from 'node:crypto';
import { API_PREFIX, INTERNAL_API_BASE, PORT } from '../config.mjs';
import { commerceProfile, calculateCartPricing, normalizeCommerceOverrides, roundMoney, productCurrency, currencyCode } from './simulation-commerce.mjs';
import { allFixtures } from './fixtures.mjs';
import { localOrderPage } from './order-list.mjs';
import { fixtureBelongsToStore } from '../store-resources.mjs';
import { simulationDb, simulationEntry, simulationStoreId, withSimulationStore, persistSimulation, emptySimulation, simulationFileForStore, legacySimulationOwner } from './simulation-state.mjs';
export { initializeSimulation } from './simulation-state.mjs';
import { simulationCookiePolicy } from '../cookie-policy.mjs';

export const SIM_COOKIE = 'studio_sim';
export const SIM_HEADER = 'x-studio-sim';
export const OTP_CODE = process.env.STUDIO_OTP_CODE || '1111';
export const COUPONS = { STUDIO10: { type: 'percentage', value: 10 }, FREESHIP: { type: 'free_shipping', value: 0 } };
const TOKEN_TTL_S = 30 * 24 * 3600;
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
// Guest access after local checkout is short-lived and bound to its HttpOnly session.
const THANK_YOU_TTL_MS = 10 * 60 * 1000;
const MAX_THANK_YOU_ORDERS = 20;
const MAX_SESSIONS = 2000;
const MAX_LINES = 100;
const SID_RE = /^[a-f0-9]{40}$/;

const save = persistSimulation;
const listeners = new Set();
export function onSimChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function changed(kind, detail = {}) {
  save();
  for (const fn of listeners) {
    try {
      fn({ kind, store_id: simulationStoreId(), ...detail });
    } catch {}
  }
}

const fail = (status, message, extra = {}) => {
  throw Object.assign(new Error(message), { statusCode: status, extra });
};
const clean = (v, max = 160) => String(v ?? '').trim().slice(0, max);
const storeIdNum = () => Number(simulationStoreId());
const roundPrice = (n) => roundMoney(Number(n) || 0, commerceProfile().currency);

// ───────────────────────── JWT محلي ─────────────────────────
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function signToken(accountId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: 'shiboub-studio', sub: String(accountId), store_id: simulationStoreId(), iat: now, exp: now + TOKEN_TTL_S, sim: true }));
  const sig = crypto.createHmac('sha256', simulationDb().secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const expect = crypto.createHmac('sha256', simulationDb().secret).update(`${parts[0]}.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (String(p.store_id) !== simulationStoreId() || !p.exp || p.exp < Date.now() / 1000) return null;
    return simulationDb().accounts[p.sub] ? p : null;
  } catch {
    return null;
  }
}

// ───────────────────────── الهوية ─────────────────────────
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {} }
  }
  return out;
}
export function simIdFromCookie(cookieHeader, storeId = simulationStoreId()) {
  const cookies = parseCookies(cookieHeader);
  const sid = cookies[`${SIM_COOKIE}_${storeId}`] || (legacySimulationOwner() === String(storeId) ? cookies[SIM_COOKIE] : null);
  return SID_RE.test(sid || '') ? sid : null;
}
/** هوية الطلب: { sid, session, account, setCookies[] } — تُنشئ جلسة ضيف للمتصفح عند الحاجة. */
function identify(req, { create = true } = {}) {
  const setCookies = [];
  const auth = String(req.headers.authorization || '');
  const claims = (auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim()) : null)
    || verifyToken(parseCookies(req.headers.cookie)[`studio_token_${simulationStoreId()}`]);
  const account = claims ? simulationDb().accounts[claims.sub] : null;
  let sid = (typeof req.headers[SIM_HEADER] === 'string' && SID_RE.test(req.headers[SIM_HEADER]) && req.headers[SIM_HEADER]) || simIdFromCookie(req.headers.cookie);
  let session = sid ? simulationDb().sessions[sid] : null;
  if (!session && create) {
    pruneSessions();
    sid = crypto.randomBytes(20).toString('hex');
    session = simulationDb().sessions[sid] = { created: Date.now(), touched: Date.now(), cartId: null };
    setCookies.push(`${SIM_COOKIE}_${simulationStoreId()}=${sid}; Path=/; HttpOnly; SameSite=${simulationCookiePolicy(req)}; Max-Age=${SESSION_TTL_MS / 1000}`);
    save();
  }
  if (session) session.touched = Date.now();
  return { storeId: simulationStoreId(), sid, session, account, claims, setCookies };
}
function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of Object.entries(simulationDb().sessions)) if (now - s.touched > SESSION_TTL_MS) delete simulationDb().sessions[id];
  const ids = Object.keys(simulationDb().sessions);
  if (ids.length >= MAX_SESSIONS) {
    ids.sort((a, b) => simulationDb().sessions[a].touched - simulationDb().sessions[b].touched);
    for (const id of ids.slice(0, ids.length - MAX_SESSIONS + 1)) delete simulationDb().sessions[id];
  }
}
function tokenCookie(req, token) {
  // نفس اسم كوكي المحرك (AUTH_TOKEN_COOKIE_NAME) — بلا HttpOnly لأن المحرك يقرؤه من document.cookie أيضًا.
  const suffix = `Path=/; SameSite=${simulationCookiePolicy(req)}; Max-Age=${token ? TOKEN_TTL_S : 0}`;
  return [`token=${token || ''}; ${suffix}`, `studio_token_${simulationStoreId()}=${token || ''}; HttpOnly; ${suffix}`];
}

/** Keep the SDK's single `token` cookie aligned with this store before mock SSR. Live never calls this. */
export function simulationAuthForPage(req, storeId) {
  return withSimulationStore(storeId, () => {
    const cookies = parseCookies(req.headers.cookie);
    const scoped = cookies[`studio_token_${simulationStoreId()}`];
    const token = verifyToken(scoped) ? scoped : verifyToken(cookies.token) ? cookies.token : null;
    const rest = String(req.headers.cookie || '').split(';').map((v) => v.trim()).filter((v) => v && !/^token=/.test(v));
    if (token) rest.push(`token=${token}`);
    return { cookie: rest.join('; '), setCookies: (cookies.token || null) !== token ? tokenCookie(req, token) : [] };
  });
}

// ───────────────────────── ذاكرة المنتجات (الكتالوج من الردود نفسها) ─────────────────────────
const productMemory = () => simulationEntry().products; // per-store, then currency, language and ID
const looksLikeProduct = (p) => p && typeof p === 'object' && p.id != null && typeof p.name === 'string' && ('price' in p || 'sale_price' in p);
/** يُستدعى لكل رد GET يمر عبر الـ Store API: يتذكر المنتجات لتسعير السلة والمفضلة. */
export function rememberProducts(lang, apiPath, body, storeId, currency) {
  return withSimulationStore(storeId, () => rememberProductsHere(lang, apiPath, body, currency));
}
function rememberProductsHere(lang, apiPath, body, currency) {
  if (!/^\/products(?:\/|$)/.test(apiPath)) return;
  const d = body?.data;
  const rows = Array.isArray(d) ? d : looksLikeProduct(d) ? [d] : [];
  for (const p of rows) {
    if (!looksLikeProduct(p)) continue;
    const code = productCurrency(p) || currencyCode(currency) || commerceProfile().currency || '?';
    const prev = productMemory().get(`${code}:${lang}:${p.id}`);
    // تفاصيل المنتج أغنى من صف القائمة — لا نستبدلها بصف أفقر.
    if (prev && prev.__details && !/\/details$/.test(apiPath)) continue;
    const entry = { ...p, __pricing_currency: code === '?' ? null : code, ...(/\/details$/.test(apiPath) ? { __details: true } : {}) };
    productMemory().set(`${code}:${lang}:${p.id}`, entry);
    productMemory().set(`${code}:*:${p.id}`, entry);
    while (productMemory().size > 2000) productMemory().delete(productMemory().keys().next().value);
  }
}
// عند أول إخفاق: نقرأ كل ردود GET المحفوظة (fixtures) مرة واحدة — المنتج قد يكون في قائمة فقط.
function warmFromFixtures() {
  if (Date.now() - simulationEntry().warmedAt < 30_000) return;
  simulationEntry().warmedAt = Date.now();
  for (const fx of allFixtures()) if (fx.request?.method === 'GET' && fx.status < 400 && fixtureBelongsToStore(fx, simulationStoreId(), { allowLegacy: true })) {
    let currency; try { currency = JSON.parse(fx.request.scope)[1]; } catch {}
    rememberProducts(fx.request.lang || 'ar', fx.request.path || '', fx.body, undefined, currency);
  }
}
async function getProduct(id, lang) {
  warmFromFixtures();
  const code = commerceProfile().currency || '?';
  const hit = productMemory().get(`${code}:${lang}:${id}`) || productMemory().get(`${code}:*:${id}`);
  if (hit) return hit;
  try {
    const r = await fetch(`${INTERNAL_API_BASE}/products/${encodeURIComponent(id)}/details`, { headers: { 'accept-language': lang, lang, 'x-studio-store': simulationStoreId(), ...(code !== '?' ? { currency: code } : {}) } });
    if (r.ok) {
      const j = await r.json();
      if (looksLikeProduct(j?.data)) { rememberProductsHere(lang, `/products/${id}/details`, j, code); return j.data; }
    }
  } catch {}
  return productMemory().get(`${code}:*:${id}`) || null;
}
const amountOf = (v) => (typeof v === 'object' && v ? Number(v.amount) : Number(v)) || 0;
// سعر البيع: sale_price صالح فقط إن كان > 0 وأقل من السعر (سلة ترسل 0 حين لا تخفيض).
const priceOf = (p) => {
  const base = amountOf(p?.price);
  const sale = amountOf(p?.sale_price);
  return roundPrice(sale > 0 && (!base || sale < base || p?.is_on_sale) ? sale : base);
};
const regularOf = (p) => {
  const reg = amountOf(p?.regular_price);
  return roundPrice(Math.max(reg, amountOf(p?.price), priceOf(p)));
};
const imageOf = (p) => p?.image?.url || (typeof p?.image === 'string' ? p.image : '') || p?.images?.[0]?.url || p?.thumbnail || '';
// quantity = -1 أو null ← غير محدود في سلة.
const stockOf = (p) => (p?.is_available === false || p?.is_out_of_stock ? 0 : p?.unlimited_quantity || p?.quantity == null || Number(p.quantity) < 0 ? 99 : Math.min(99, Number(p.quantity) || 0));
const maxQtyOf = (p) => Math.min(stockOf(p), Number(p?.max_quantity) > 0 ? Number(p.max_quantity) : 99);

// ───────────────────────── السلة ─────────────────────────
function newCartId() {
  // معرّف رقمي بطول معرّفات سلة (19 رقمًا) — SDK يخزّنه نصًا.
  return (3264000000000000000n + BigInt(`0x${crypto.randomBytes(7).toString('hex')}`) % 99999999999999n).toString();
}
function ownerCart(ident) {
  if (ident.account) {
    const a = ident.account;
    if (!a.cartId || !simulationDb().carts[a.cartId]) {
      a.cartId = newCartId();
      simulationDb().carts[a.cartId] = { id: a.cartId, owner: { account: a.id }, items: [], coupon: null, created: Date.now() };
      save();
    }
    return simulationDb().carts[a.cartId];
  }
  if (!ident.session) fail(401, 'No visitor session');
  const s = ident.session;
  if (!s.cartId || !simulationDb().carts[s.cartId]) {
    s.cartId = newCartId();
    simulationDb().carts[s.cartId] = { id: s.cartId, owner: { session: ident.sid }, items: [], coupon: null, created: Date.now() };
    save();
  }
  return simulationDb().carts[s.cartId];
}
function cartById(id, ident) {
  const c = simulationDb().carts[String(id)];
  // سلة غير موجودة أو لغير صاحب الطلب ← 404 cart_not_found (SDK يعيد ضبط السلة ويطلب latest كما في سلة).
  const mine = c && ident && ((c.owner.account && ident.account && String(c.owner.account) === String(ident.account.id)) || (c.owner.session && c.owner.session === ident.sid));
  if (!c || (ident && !mine)) fail(404, 'Cart not available', { code: 'cart_not_found' });
  return c;
}
/** طلب SSR داخلي بلا هوية (127.0.0.1 بلا كوكي محاكاة): لا ننشئ جلسة لكل صفحة. */
const isBareInternal = (req) => String(req.headers.host || '') === `127.0.0.1:${PORT}` && !req.headers['x-forwarded-host'] && !req.headers[SIM_HEADER];
const anonymous = (ident) => !ident.account && !ident.session;
function emptyCartView() {
  const quote = calculateCartPricing([], commerceProfile());
  return { id: null, user_id: null, store_id: storeIdNum(), count: 0, ...quote, total_discount: 0, coupon: null, items: [], options: [], service_fees: [], simulation: true };
}

async function cartView(cart, lang, { withItems = true } = {}) {
  const lines = [];
  for (const row of cart.items) {
    const p = await getProduct(row.product_id, lang);
    const unit = p ? priceOf(p) : row.unit ?? 0;
    const regular = p ? regularOf(p) : unit;
    lines.push({
      id: String(row.id),
      product_id: Number(row.product_id),
      product_name: p?.name || row.name || `#${row.product_id}`,
      product_image: p ? imageOf(p) : row.image || '',
      url: p?.url || `/p${row.product_id}`,
      quantity: row.quantity,
      max_quantity: p ? maxQtyOf(p) : 99,
      type: p?.type || 'product',
      price: unit,
      product_price: unit,
      original_price: regular,
      total: roundPrice(unit * row.quantity),
      total_special_price: roundPrice(unit * row.quantity),
      is_available: p ? p.is_available !== false && row.quantity <= stockOf(p) : false,
      is_hidden_quantity: false,
      is_on_sale: regular > unit,
      has_discount: regular > unit,
      can_add_note: p?.can_add_note ?? true,
      can_upload_file: false,
      notes: row.notes || '',
      options: row.options || [],
      attachments: [],
      detailed_offers: [],
      offer: null,
      requires_shipping: p?.is_require_shipping !== false,
      is_free_shipping: p?.is_free_shipping === true,
      is_taxable: typeof p?.is_taxable === 'boolean' ? p.is_taxable : null,
      currency: productCurrency(p) || row.currency || null,
    });
  }
  const policy = commerceProfile();
  const coupon = cart.coupon && COUPONS[cart.coupon] ? cart.coupon : null;
  const quote = calculateCartPricing(lines, policy, coupon ? COUPONS[coupon] : null);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const view = {
    id: cart.id,
    user_id: cart.owner.account ? Number(cart.owner.account) : null,
    store_id: storeIdNum(),
    count,
    ...Object.fromEntries(Object.entries(quote).filter(([key]) => key !== 'lines')),
    total_discount: quote.discount,
    coupon,
    options: [],
    options_total: 0,
    service_fees: [],
    loyalty: { prize: null, customer_points: null },
    gift: { enabled: false, text: '', type: 'digital' },
    should_refresh: false,
    simulation: true,
  };
  if (withItems) view.items = quote.lines;
  return view;
}

async function addToCart(cart, productId, { quantity = 1, notes, options } = {}, lang) {
  const p = await getProduct(productId, lang);
  if (!p) fail(404, 'المنتج غير موجود في بيانات المتجر');
  const currency = commerceProfile().currency;
  if (productCurrency(p) && currency && productCurrency(p) !== currency) fail(409, 'عملة سعر المنتج لا تطابق عملة المحاكاة؛ لا يُنفّذ تحويل عملات تخميني');
  if (stockOf(p) < 1) fail(422, 'هذا المنتج غير متوفر حاليًا');
  const q = Math.max(1, Math.floor(Number(quantity) || 1));
  const line = cart.items.find((r) => String(r.product_id) === String(productId) && JSON.stringify(r.options || []) === JSON.stringify(options || []));
  const nextQty = (line?.quantity || 0) + q;
  if (nextQty > maxQtyOf(p)) fail(422, `الحد الأقصى المتاح ${maxQtyOf(p)}`);
  if (line) {
    line.quantity = nextQty;
    if (notes != null) line.notes = clean(notes, 500);
  } else {
    if (cart.items.length >= MAX_LINES) fail(422, 'تجاوزت عدد بنود السلة');
    cart.items.push({ id: Date.now() * 10 + crypto.randomInt(10), product_id: Number(productId) || String(productId), quantity: q, notes: clean(notes, 500), options: Array.isArray(options) ? options : [], name: p.name, image: imageOf(p), unit: priceOf(p), currency: productCurrency(p) || currency });
  }
  cart.updated = Date.now();
}

// ───────────────────────── الحسابات ─────────────────────────
function findAccount({ phone, country_code, email }) {
  return Object.values(simulationDb().accounts).find((a) => (email && a.email === email) || (phone && a.phone?.number === phone && (a.phone?.country || 'SA') === (country_code || 'SA')));
}
function userPayload(a) {
  return {
    id: a.id,
    type: 'user',
    first_name: a.first_name,
    last_name: a.last_name,
    email: a.email || null,
    mobile: a.phone ? `${a.phone.code}${a.phone.number}` : null,
    phone: a.phone ? { code: a.phone.code, number: a.phone.number, country: a.phone.country } : null,
    avatar: 'https://cdn.assets.salla.network/prod/stores/themes/default/assets/images/avatar_male.png',
    country_code: a.phone?.country || 'SA',
    gender: a.gender || '',
    birthday: a.birthday || null,
    language: a.language || 'ar',
    currency: commerceProfile().currency,
    is_notifiable: typeof a.is_notifiable === 'boolean' ? a.is_notifiable : true,
    is_hidden_name: typeof a.is_hidden_name === 'boolean' ? a.is_hidden_name : false,
    pending_orders: (a.orders || []).filter((id) => simulationDb().orders[id]?.status?.slug === 'under_review').length,
    created_at: Math.floor((a.created || Date.now()) / 1000),
    preferences: {},
    social_accounts: [],
  };
}
/** قيمة user لـ store/settings (Salla.config.user) — نفس شكل رد المتجر للضيف لكن لعميل. */
export function configUser(a, base = {}, storeId) {
  return withSimulationStore(storeId, () => configUserHere(a, base));
}
function configUserHere(a, base) {
  const u = userPayload(a);
  return { ...base, id: u.id, type: 'user', email: u.email, mobile: u.mobile, first_name: u.first_name, last_name: u.last_name, avatar: u.avatar, language_code: base.language_code || u.language, currency_code: u.currency, country_code: u.country_code, is_notifiable: u.is_notifiable, is_hidden_name: u.is_hidden_name, can_comment: true };
}
function phoneFrom(body) {
  const number = clean(body.phone ?? body.mobile, 20).replace(/\D/g, '').replace(/^0+/, '');
  const country = clean(body.country_code || 'SA', 4).toUpperCase();
  // تنبيه: body.code هو رمز التحقق (OTP) وليس مفتاح الدولة.
  const code = clean(body.country_key || body.phone_code || (country === 'SA' ? '+966' : ''), 6) || '+966';
  return number ? { number, country, code: code.startsWith('+') ? code : `+${code}` } : null;
}

// ───────────────────────── بيانات الحساب المحلية ─────────────────────────
function currentAccount(ident) {
  const account = ident.account;
  if (!account || simulationDb().accounts[account.id] !== account) fail(401, 'Unauthenticated');
  return account;
}
function accountPaging(url, defaultSize) {
  const read = (name, fallback, max = Number.MAX_SAFE_INTEGER) => {
    const raw = url.searchParams.get(name);
    if (raw === null) return fallback;
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(422, `Invalid ${name}`);
    return value;
  };
  return { page: read('page', 1), perPage: read('per_page', defaultSize, 100) };
}
export function localLoyalty(account) {
  const loyalty = account.loyalty ?? { balance: 0, transactions: [] };
  if (!loyalty || typeof loyalty !== 'object' || Array.isArray(loyalty) || !Number.isFinite(loyalty.balance)
    || loyalty.balance < 0 || !Array.isArray(loyalty.transactions)
    || (loyalty.completed != null && (!Array.isArray(loyalty.completed) || !loyalty.completed.every(key => typeof key === 'string'))))
    fail(500, 'Invalid local loyalty state');
  return { balance: loyalty.balance, transactions: loyalty.transactions, completed: loyalty.completed ?? [] };
}
function accountNotifications(account) { return account.notifications || []; }
function notificationView(notification, lang) {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - notification.created_at) / 60));
  return { ...notification, time_ago: new Intl.RelativeTimeFormat(lang === 'ar' ? 'ar' : 'en', { numeric: 'auto' }).format(-minutes, 'minute') };
}
function markNotifications(account, id) {
  const previous = account.notifications, rows = accountNotifications(account);
  if (id != null && !rows.some(n => String(n.id) === id)) fail(404, 'الإشعار غير موجود');
  const updated = rows.map(n => (!n.is_read && (id == null || String(n.id) === id)) ? { ...n, is_read: true } : n);
  if (updated.every((n, i) => n === rows[i])) return;
  account.notifications = updated;
  try { changed('notifications', { id: account.id }); }
  catch (error) { account.notifications = previous; throw error; }
}
function deleteLocalAccount(ident) {
  const account = currentAccount(ident), entry = simulationEntry(), previous = entry.db;
  const owned = id => String(id) === String(account.id);
  const removedCarts = new Set(Object.entries(previous.carts).filter(([, c]) => owned(c.owner?.account)).map(([id]) => id));
  const removedOrders = new Set(Object.entries(previous.orders).filter(([, o]) => owned(o.customer?.id)).map(([id]) => id));
  const sessions = { ...previous.sessions };
  for (const [sid, session] of Object.entries(sessions)) {
    const grants = Object.entries(session.thankYouOrders || {});
    const remaining = grants.filter(([id, grant]) => !owned(grant?.accountId) && !removedOrders.has(id));
    if (removedCarts.has(String(session.cartId)) || remaining.length !== grants.length)
      sessions[sid] = { ...session, cartId: removedCarts.has(String(session.cartId)) ? null : session.cartId,
        thankYouOrders: Object.fromEntries(remaining) };
  }
  // Publish an account-scoped copy only after constructing it. A failed durable write restores
  // the original objects, including active sessions; never return a successful partial deletion.
  const accounts = { ...previous.accounts }; delete accounts[account.id];
  entry.db = { ...previous, accounts, sessions,
    carts: Object.fromEntries(Object.entries(previous.carts).filter(([id]) => !removedCarts.has(id))),
    orders: Object.fromEntries(Object.entries(previous.orders).filter(([id]) => !removedOrders.has(id))) };
  try { changed('account-deleted', { id: account.id }); }
  catch (error) { entry.db = previous; throw error; }
}

// ───────────────────────── الطلبات ─────────────────────────
const money = (amount, currency) => ({ amount: roundMoney(amount, currency), currency });
const orderDate = (ms) => ({ date: new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + '.000000', timezone_type: 3, timezone: 'Asia/Riyadh' });
export function placeOrder(ident, options = {}) {
  return withSimulationStore(ident.storeId, () => placeOrderHere({ ...ident,
    account: ident.account ? simulationDb().accounts[ident.account.id] : null,
    session: ident.sid ? simulationDb().sessions[ident.sid] : null }, options));
}
async function placeOrderHere(ident, { address = {}, payment = 'cod', lang = 'ar', origin = '', allowEstimate = false } = {}) {
  const a = ident.account;
  if (!a) fail(401, 'سجّل الدخول لإتمام الطلب (محاكاة)');
  const cart = ownerCart(ident);
  if (!cart.items.length) fail(422, 'السلة فارغة');
  if (!['cod', 'bank', 'card'].includes(payment)) fail(422, 'طريقة دفع غير معروفة');
  const city = clean(address.city, 80);
  const street = clean(address.street, 240);
  if (!city || !street) fail(422, 'المدينة والعنوان مطلوبان');
  const view = await cartView(cart, lang);
  currentAccount(ident); // Deletion may have completed while catalog/pricing was awaited.
  for (const l of view.items) if (!l.is_available) fail(422, `«${l.product_name}» غير متوفر بالكمية المطلوبة`);
  if (!view.currency || view.pricing.warnings.some((warning) => ['product_currency_mismatch', 'product_currency_unavailable'].includes(warning))) fail(422, 'عملة الأسعار غير متاحة أو غير متسقة؛ أكمل إعدادات المحاكاة');
  if (!view.pricing.complete && allowEstimate !== true) fail(422, 'الضريبة أو الشحن غير مكتملين؛ أكمل إعدادات المحاكاة أو وافق صراحة على طلب تقديري محلي');
  const currency = view.currency, moneyForOrder = (amount) => money(amount, currency);
  const id = simulationDb().seq++;
  const now = Date.now();
  const order = {
    id,
    reference_id: 10000 + (id % 90000),
    references: { checkout: null },
    type: 'order',
    features: { shippable: view.is_require_shipping, digitalable: false, multiple_shipments_supported: false, show_weight: false, is_read: true },
    actions: { cancellable: true, reorderable: true, payable: false, rateable: false, invoice_printable: false },
    customer: { id: a.id, first_name: a.first_name, last_name: a.last_name, name: `${a.first_name} ${a.last_name}`.trim(), mobile: a.phone?.number, mobile_code: a.phone?.code, email: a.email, country: null, country_code: a.phone?.country || null, city, currency },
    receiver: { name: `${a.first_name} ${a.last_name}`.trim(), phone: a.phone ? `${a.phone.code}${a.phone.number}` : '', email: a.email || '' },
    amounts: {
      sub_total: moneyForOrder(view.sub_total),
      shipping_cost: moneyForOrder(view.real_shipping_cost),
      cash_on_delivery: moneyForOrder(0),
      tax: { percent: view.pricing.tax_rate_percent === null ? null : String(view.pricing.tax_rate_percent), amount: moneyForOrder(view.tax_amount) },
      discounts: view.discount ? [{ title: view.coupon, code: view.coupon, discount: moneyForOrder(view.discount) }] : [],
      total: moneyForOrder(view.total),
    },
    exchange_rate: { base_currency: currency, exchange_currency: currency, rate: '1.00000000' },
    currency,
    urls: { customer: `${origin}/${lang}/account/orders/${id}`, rating: null, checkout: null, tracking: [], digital_content: null },
    status: { id: 566146469, name: lang !== 'ar' ? 'Under review (simulation)' : 'بإنتظار المراجعة (محاكاة)', slug: 'under_review', color: '#3b82f6', icon: 'sicon-time' },
    weight: null,
    tags: ['simulation'],
    payment: { status: payment === 'cod' ? 'pending' : 'paid', method: payment, reference_id: null, accepted_methods: ['cod', 'bank', 'card'] },
    source: { type: 'store', value: null, device: 'desktop', 'user-agent': 'shiboub-studio', utm_source: '', utm_campaign: '', utm_medium: '', utm_term: '', utm_content: '', ip: null },
    created_at: orderDate(now),
    items: view.items.map((l, i) => ({
      id: id * 100 + i,
      type: l.type,
      name: l.product_name,
      image: l.product_image,
      thumbnail: l.product_image,
      product_thumbnail: l.product_image,
      quantity: l.quantity,
      amounts: { amount: moneyForOrder(l.price), original_price: moneyForOrder(l.original_price), discount: moneyForOrder(l.discount), total: moneyForOrder(l.total_after_tax), tax: { percent: view.pricing.tax_rate_percent === null ? null : String(view.pricing.tax_rate_percent), amount: l.tax_amount === null ? null : moneyForOrder(l.tax_amount) } },
      product: { id: l.product_id, url: l.url, type: l.type },
      notes: l.notes,
      options: l.options,
      attachments: [],
    })),
    shipping: view.is_require_shipping ? { id: 1, name: lang !== 'ar' ? 'Standard shipping (simulation)' : 'شحن عادي (محاكاة)', cost: moneyForOrder(view.real_shipping_cost), recipient: { name: `${a.first_name} ${a.last_name}`.trim(), address: `${city} — ${street}` } } : undefined,
    shipments: [],
    ratings: [],
    email_sent: false,
    instructions: (view.pricing.complete ? '' : (lang !== 'ar' ? 'INCOMPLETE LOCAL ESTIMATE. ' : 'تقدير محلي غير مكتمل. ')) + (lang !== 'ar' ? 'This is a local simulated order — nothing was sent to Salla.' : 'طلب محاكاة محلي — لم يُرسل شيء إلى سلة.'),
    simulation: true,
    pricing: structuredClone(view.pricing),
  };
  simulationDb().orders[id] = order;
  a.orders = [id, ...(a.orders || [])].slice(0, 200);
  a.notifications = [{ id, title: lang === 'ar' ? 'طلب جديد (محاكاة)' : 'New order (simulation)',
    body: lang === 'ar' ? `تم تسجيل الطلب المحلي #${order.reference_id}` : `Local order #${order.reference_id} was placed`,
    color: '#3b82f6', icon: 'sicon-bell', url: `/${lang}/account/orders/${id}`,
    is_read: false, created_at: Math.floor(now / 1000) }, ...accountNotifications(a)].slice(0, 200);
  cart.items = [];
  cart.coupon = null;
  if (ident.session) {
    // Keep grants outside the order payload/snapshot; never expose them through a list or detail.
    const grants = Object.entries(ident.session.thankYouOrders || {})
      .filter(([, grant]) => grant.expires > now)
      .sort(([, a], [, b]) => b.expires - a.expires)
      .slice(0, MAX_THANK_YOU_ORDERS - 1);
    ident.session.thankYouOrders = Object.fromEntries([
      ...grants, [id, { accountId: a.id, expires: now + THANK_YOU_TTL_MS }],
    ]);
  }
  changed('order', { id });
  return order;
}
function ownedOrder(ident, id) {
  if (!ident.account) fail(400, 'token_not_provided');
  const account = currentAccount(ident), orders = simulationDb().orders;
  const order = Object.hasOwn(orders, id) ? orders[id] : null;
  if (!order || String(order.customer?.id) !== String(account.id)) fail(404, 'الطلب غير موجود');
  return order;
}
// Owners can always read their order; a signed-out checkout session gets only a brief grant.
// A different signed-in account must not inherit that session's previous customer's access.
function thankYouOrder(ident, id, unavailableStatus = 404) {
  const order = simulationDb().orders[id];
  const own = order && ident.account && String(order.customer.id) === String(ident.account.id);
  const grant = ident.session?.thankYouOrders?.[id];
  const guest = order && !ident.account && grant && grant.expires > Date.now()
    && String(grant.accountId) === String(order.customer.id);
  if (!own && !guest) fail(unavailableStatus, 'الطلب غير متاح');
  return order;
}
// شكل Twig للطلب (ما تعيده سلة لـ orders/{id} دون s-theme-type): مبالغ رقمية + عناصر بصيغة المكوّنات.
const twigOrder = (o) => ({
  id: o.id,
  reference_id: o.reference_id,
  status: o.status,
  currency: o.currency,
  pricing: o.pricing,
  created_at: o.created_at,
  sub_total: o.amounts.sub_total.amount,
  shipping_cost: o.amounts.shipping_cost.amount || null,
  cash_on_delivery: o.amounts.cash_on_delivery.amount || null,
  tax: { percent: o.amounts.tax.percent === null ? null : Number(o.amounts.tax.percent), amount: o.amounts.tax.amount.amount },
  discounts: o.amounts.discounts.length ? o.amounts.discounts.map((d) => ({ title: d.title, name: d.title, discount: d.discount.amount })) : null,
  total: o.amounts.total.amount,
  options: [],
  options_total: 0,
  items: o.items.map((it) => ({
    id: it.id,
    name: it.name,
    quantity: it.quantity,
    price: it.amounts.amount.amount,
    total: it.amounts.total.amount,
    currency: o.currency,
    image: it.image,
    url: it.product.url,
    product: { id: it.product.id, url: it.product.url, type: it.product.type, image: { url: it.image } },
    options: it.options || [],
    files: [],
    notes: it.notes || '',
  })),
  links: {},
  is_pickable: false,
  can_rate: false,
  rating: [],
  simulation: true,
});
const listItem = (o, withItems = false) => {
  const { customer, receiver, urls, tags, payment, source, shipping, shipments, ratings, instructions, email_sent, items, ...rest } = o;
  return withItems ? { ...rest, items: items ?? [] } : rest;
};

// ───────────────────────── قراءة الجسم ─────────────────────────
async function readBodyObject(req, raw) {
  if (!raw?.length) return {};
  const ct = String(req.headers['content-type'] || '');
  try {
    if (ct.includes('application/json')) return JSON.parse(raw.toString('utf8')) || {};
    if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
      const fd = await new Response(raw, { headers: { 'content-type': ct } }).formData();
      const out = {};
      for (const [k, v] of fd.entries()) {
        if (typeof v !== 'string') continue;
        const m = /^([^[]+)\[(.*)\]$/.exec(k);
        if (m) {
          out[m[1]] ??= {};
          if (typeof out[m[1]] === 'object') out[m[1]][m[2] || Object.keys(out[m[1]]).length] = v;
        } else out[k] = v;
      }
      return out;
    }
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return {};
  }
}

// ───────────────────────── المسارات ─────────────────────────
const ok = (data, extra = {}) => ({ status: 200, body: { status: 200, success: true, data, ...extra } });
const routes = [];
const route = (method, re, fn, opts = {}) => routes.push({ method, re, fn, ...opts });

// السلة
route('GET', /^\/cart\/latest$/, async ({ ident, lang }) => anonymous(ident) ? ok({ cart: emptyCartView(), googleTags: [] }) : ok({ cart: await cartView(ownerCart(ident), lang, { withItems: false }), googleTags: [] }));
route('GET', /^\/cart\/(\d+)$/, async ({ m, lang, ident }) => ok({ cart: await cartView(cartById(m[1], ident), lang), googleTags: [] }));
route('POST', /^\/cart\/(\d+)\/item\/([^/]+)\/(?:add|quick-add)$/, async ({ m, body, lang, ident }) => {
  const cart = cartById(m[1], ident);
  await addToCart(cart, m[2], { quantity: body.quantity ?? 1, notes: body.notes, options: body.options ? Object.entries(body.options).map(([id, value]) => ({ id: Number(id) || id, value })) : [] }, lang);
  changed('cart', { cartId: cart.id });
  return ok({ cart: await cartView(cart, lang), googleTags: [] });
});
route('POST', /^\/cart\/(\d+)\/item\/([^/]+)$/, async ({ m, body, lang, ident }) => {
  const cart = cartById(m[1], ident);
  const line = cart.items.find((r) => String(r.id) === m[2]);
  if (!line) fail(404, 'البند غير موجود في السلة');
  const q = Math.floor(Number(body.quantity));
  if (!Number.isFinite(q)) fail(422, 'كمية غير صالحة');
  if (q <= 0) cart.items = cart.items.filter((r) => r !== line);
  else {
    const p = await getProduct(line.product_id, lang);
    if (p && q > maxQtyOf(p)) fail(422, `الحد الأقصى المتاح ${maxQtyOf(p)}`);
    line.quantity = q;
  }
  if (body.notes != null) line.notes = clean(body.notes, 500);
  changed('cart', { cartId: cart.id });
  return ok({ cart: await cartView(cart, lang), googleTags: [] });
});
route('DELETE', /^\/cart\/(\d+)\/item\/([^/]+)$/, async ({ m, lang, ident }) => {
  const cart = cartById(m[1], ident);
  cart.items = cart.items.filter((r) => String(r.id) !== m[2]);
  changed('cart', { cartId: cart.id });
  return ok({ cart: await cartView(cart, lang), googleTags: [] });
});
route('POST', /^\/cart\/(\d+)\/coupon$/, async ({ m, body, lang, ident }) => {
  const cart = cartById(m[1], ident);
  const code = clean(body.coupon || body.code, 40).toUpperCase();
  if (!COUPONS[code]) fail(422, `كوبون غير صالح — للتجربة: ${Object.keys(COUPONS).join(' أو ')}`, { fields: { coupon: ['كوبون غير صالح'] } });
  cart.coupon = code;
  changed('cart', { cartId: cart.id });
  return ok({ cart: await cartView(cart, lang), googleTags: [] });
});
const dropCoupon = async ({ m, lang, ident }) => {
  const cart = cartById(m[1], ident);
  cart.coupon = null;
  changed('cart', { cartId: cart.id });
  return ok({ cart: await cartView(cart, lang), googleTags: [] });
};
route('PUT', /^\/cart\/(\d+)\/coupon$/, dropCoupon);
route('DELETE', /^\/cart\/(\d+)\/coupon(?:\/[^/]+)?$/, dropCoupon);
route('GET', /^\/cart\/(\d+)\/status$/, async ({ m, ident, origin, lang }) => {
  const cart = cartById(m[1], ident);
  if (!ident.account) return ok({ active: true, next_step: { to: 'login' } });
  if (!cart.items.length) return ok({ active: true, next_step: { to: 'refresh' } });
  return ok({ active: true, next_step: { to: 'checkout', url: `${origin}/__studio/checkout?_store=${simulationStoreId()}&cart=${cart.id}&lang=${lang}` } });
});
function mergeGuestCart(ident, account) {
  const guest = ident.session?.cartId ? simulationDb().carts[ident.session.cartId] : null;
  if (!guest || guest.owner.account || !guest.items.length) return;
  const current = account.cartId ? simulationDb().carts[account.cartId] : null;
  if (!current || !current.items.length) {
    // الحساب بلا سلة فعلية: تنتقل ملكية سلة الضيف نفسها (يبقى المعرّف المخزَّن في SDK صالحًا).
    if (current) delete simulationDb().carts[current.id];
    guest.owner = { account: account.id };
    account.cartId = guest.id;
    ident.session.cartId = null;
    changed('cart', { cartId: guest.id });
    return;
  }
  const mine = current;
  for (const row of guest.items) {
    const same = mine.items.find((r) => String(r.product_id) === String(row.product_id) && JSON.stringify(r.options || []) === JSON.stringify(row.options || []));
    if (same) same.quantity = Math.min(99, same.quantity + row.quantity);
    else mine.items.push(row);
  }
  if (!mine.coupon && guest.coupon) mine.coupon = guest.coupon;
  guest.items = [];
  ident.session.cartId = null;
  changed('cart', { cartId: mine.id });
}
route('POST', /^\/cart\/(\d+)\/assign$/, async ({ m, ident, lang }) => {
  // دمج سلة الضيف في سلة الحساب بعد الدخول (assign?merge=1).
  if (!ident.account) fail(401, 'Unauthenticated');
  const guest = simulationDb().carts[m[1]];
  const mine = ownerCart(ident);
  if (guest && guest !== mine && !guest.owner.account) {
    // نفس قاعدة mergeGuestCart: البند نفسه = المنتج نفسه بالخيارات نفسها (لون/مقاس مختلف = بند مستقل).
    for (const row of guest.items) {
      const same = mine.items.find((r) => String(r.product_id) === String(row.product_id) && JSON.stringify(r.options || []) === JSON.stringify(row.options || []));
      if (same) same.quantity = Math.min(99, same.quantity + row.quantity);
      else mine.items.push(row);
    }
    guest.items = [];
    if (ident.session) ident.session.cartId = null;
  }
  changed('cart', { cartId: mine.id });
  return ok({ cart_id: mine.id, cart: await cartView(mine, lang, { withItems: false }) });
});
route('GET', /^\/offers\/cart\/[^/]+$/, async () => ok([]));
// نقاط الولاء (PointBalanceResponse: balance في المستوى الأعلى) — العميل فقط، كسلة.
route('GET', /^\/balance\/points$/, async ({ ident, url }) => {
  if (!ident.account) fail(400, 'token_not_provided');
  const loyalty = localLoyalty(currentAccount(ident)), paging = new URL(url);
  if (paging.searchParams.has('cursor')) {
    const cursor = paging.searchParams.get('cursor');
    if (paging.searchParams.has('page') && paging.searchParams.get('page') !== cursor) fail(422, 'Conflicting points page and cursor');
    paging.searchParams.set('page', cursor);
  }
  const { page, perPage } = accountPaging(paging, 20);
  return ok(structuredClone(loyalty.transactions.slice((page - 1) * perPage, page * perPage)), {
    balance: loyalty.balance, cursor: { current: page, previous: page > 1 ? String(page - 1) : null,
      next: page * perPage < loyalty.transactions.length ? String(page + 1) : null, count: loyalty.transactions.length },
  });
});
// كوبونات الطلب القادم في صفحة الشكر (salla-next-order-coupon) — لا كوبونات في المحاكاة.
route('GET', /^\/coupons$/, async () => ok([]));
route('GET', /^\/carts\/bought-together$/, async () => ok([]));

// الدخول
route('POST', /^\/auth\/(mobile|email)\/send_verification$/, async ({ m, body }) => {
  if (m[1] === 'mobile' && !phoneFrom(body)) fail(422, 'رقم الجوال مطلوب', { fields: { phone: ['رقم الجوال مطلوب'] } });
  if (m[1] === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(body.email))) fail(422, 'بريد غير صالح', { fields: { email: ['بريد غير صالح'] } });
  return ok({ message: `أُرسل رمز التحقق (محاكاة: ${OTP_CODE})`, simulation_code: OTP_CODE });
});
route('POST', /^\/auth\/resend_verification$/, async () => ok({ message: `أُعيد الإرسال (محاكاة: ${OTP_CODE})` }));
route('POST', /^\/auth\/(mobile|email)\/verify$/, async ({ m, body, req, ident }) => {
  if (clean(body.code, 8) !== OTP_CODE) fail(422, 'رمز التحقق غير صحيح', { fields: { code: ['رمز التحقق غير صحيح'] } });
  const phone = m[1] === 'mobile' ? phoneFrom(body) : null;
  const email = m[1] === 'email' ? clean(body.email).toLowerCase() : null;
  const account = findAccount({ phone: phone?.number, country_code: phone?.country, email });
  if (!account) return ok({ case: 'new_customer', verification: { type: m[1] }, phone, email });
  return authenticated(account, req, ident, m[1]);
});
route('POST', /^\/auth\/register$/, async ({ body, req, ident }) => {
  if (body.code != null && clean(body.code, 8) !== OTP_CODE) fail(422, 'رمز التحقق غير صحيح');
  const phone = phoneFrom(body);
  const email = clean(body.email).toLowerCase() || null;
  const first = clean(body.first_name, 60);
  const last = clean(body.last_name, 60);
  if (!first) fail(422, 'الاسم الأول مطلوب', { fields: { first_name: ['مطلوب'] } });
  if (!phone && !email) fail(422, 'الجوال أو البريد مطلوب');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(422, 'بريد غير صالح', { fields: { email: ['بريد غير صالح'] } });
  if (findAccount({ phone: phone?.number, country_code: phone?.country, email })) fail(409, 'يوجد حساب بهذه البيانات — سجّل الدخول');
  const id = String(simulationDb().seq++);
  const account = (simulationDb().accounts[id] = { id: Number(id), first_name: first, last_name: last, email, phone, language: 'ar', created: Date.now(), wishlist: [], orders: [], cartId: null });
  changed('account', { id });
  return authenticated(account, req, ident, phone ? 'mobile' : 'email');
});
function authenticated(account, req, ident, type) {
  const token = signToken(account.id);
  // دمج سلة الضيف في سلة الحساب فورًا (سلة تفعل ذلك بالجلسة)؛ ‏SDK يستدعي بعدها cart/{id}/assign
  // فيجد سلة الضيف فارغة — العملية متساوية الأثر.
  mergeGuestCart(ident, account);
  return { ...ok({ case: 'authenticated', token, verification: { type }, user: userPayload(account) }), cookies: tokenCookie(req, token) };
}
route('GET', /^\/auth\/user$/, async ({ ident }) => {
  if (!ident.account) fail(401, 'Unauthenticated');
  return ok(userPayload(ident.account));
});
route('POST', /^\/auth\/refresh$/, async ({ ident, req }) => {
  if (!ident.account) fail(401, 'Unauthenticated');
  const token = signToken(ident.account.id);
  return { ...ok({ token }), cookies: tokenCookie(req, token) };
});
route('POST', /^\/auth\/logout$/, async ({ req }) => ({ ...ok({ message: 'logged out' }), cookies: tokenCookie(req, null) }));
route('POST', /^\/profile\/settings$/, async ({ ident, body }) => {
  if (!ident.account) fail(401, 'Unauthenticated');
  // Only known boolean preferences are modelled; never dynamically assign arbitrary account fields.
  const names = ['is_notifiable', 'is_hidden_name'];
  if (!names.includes(body?.name) || typeof body?.value !== 'boolean')
    fail(422, 'إعداد غير مدعوم أو قيمة غير منطقية', { fields: { settings: ['name/value غير صالحين'] } });
  ident.account[body.name] = body.value;
  changed('account', { id: ident.account.id });
  return ok(userPayload(ident.account));
});
route('POST', /^\/profile\/(?:update|contacts\/update)$/, async ({ ident, body }) => {
  if (!ident.account) fail(401, 'Unauthenticated');
  const a = ident.account;
  for (const k of ['first_name', 'last_name', 'gender', 'birthday']) if (body[k] != null) a[k] = clean(body[k], 60);
  if (body.email != null) a.email = clean(body.email).toLowerCase() || a.email;
  if (body.language) a.language = clean(body.language, 2);
  changed('account', { id: a.id });
  return ok(userPayload(a));
});
route('DELETE', /^\/profile$/, async ({ ident, req }) => {
  deleteLocalAccount(ident);
  // Account absence revokes every old local JWT, not just the current browser's cookies.
  return { ...ok({ message: 'حُذف الحساب المحلي' }), cookies: tokenCookie(req, null) };
});
route('GET', /^\/profile\/notifications\/unread$/, async ({ ident }) =>
  ok({ count: ident.account ? accountNotifications(currentAccount(ident)).filter(n => !n.is_read).length : 0 }));
route('GET', /^\/notifications$/, async ({ ident, url, lang }) => {
  const rows = accountNotifications(currentAccount(ident)), { page, perPage } = accountPaging(url, 20);
  return ok(rows.slice((page - 1) * perPage, page * perPage).map(n => notificationView(n, lang)),
    { cursor: { current: page, previous: page > 1 ? page - 1 : null, next: page * perPage < rows.length ? page + 1 : null, count: rows.length } });
});
route('PUT', /^\/notifications\/([^/]+)\/read$/, async ({ ident, m }) => {
  markNotifications(currentAccount(ident), m[1]); return ok({});
});
route('PUT', /^\/notifications\/read-all$/, async ({ ident }) => {
  markNotifications(currentAccount(ident)); return ok({});
});
route('GET', /^\/balance\/wallet$/, async ({ ident, req, url, origin }) => {
  const account = currentAccount(ident), { page, perPage } = accountPaging(url, 10);
  // Empty accounts have no funds. Never invent cashback, payments, exchange rates or transactions.
  const wallet = account.wallet || { balance: 0, transactions: [] };
  if (!Number.isFinite(wallet.balance) || !Array.isArray(wallet.transactions)) fail(500, 'Invalid local wallet state');
  const currency = wallet.currency || commerceProfile().currency;
  if (req.headers.currency && currency && req.headers.currency !== currency)
    fail(409, 'عملة المحفظة المحلية لا تطابق العملة المطلوبة', { code: 'MOCK_CURRENCY_UNAVAILABLE' });
  if (!currency && (wallet.balance !== 0 || wallet.transactions.length))
    fail(503, 'عملة المحفظة المحلية غير معروفة', { code: 'MOCK_WALLET_CURRENCY_UNAVAILABLE' });
  return ok({ balance: wallet.balance, transactions: {
    data: wallet.transactions.slice((page - 1) * perPage, page * perPage),
    next_page_url: page * perPage < wallet.transactions.length
      ? `${origin}${API_PREFIX}/balance/wallet?page=${page + 1}&per_page=${perPage}` : null,
  } });
});

// المفضلة
route('GET', /^\/products\/favorites$/, async ({ ident }) => {
  if (!ident.account) fail(401, 'Unauthenticated');
  return ok((ident.account.wishlist || []).map((id) => ({ id: Number(id) || id })));
});
route('POST', /^\/products\/favorites\/([^/]+)$/, async ({ m, ident, lang }) => {
  if (!ident.account) fail(401, 'يجب تسجيل الدخول أولًا');
  if (!(await getProduct(m[1], lang))) fail(404, 'المنتج غير موجود');
  const id = Number(m[1]) || m[1];
  ident.account.wishlist = [id, ...(ident.account.wishlist || []).filter((x) => String(x) !== String(id))].slice(0, 500);
  changed('wishlist', { id: ident.account.id });
  return ok({ message: 'أُضيف للمفضلة', id });
});
route('DELETE', /^\/products\/favorites\/([^/]+)$/, async ({ m, ident }) => {
  if (!ident.account) fail(401, 'يجب تسجيل الدخول أولًا');
  ident.account.wishlist = (ident.account.wishlist || []).filter((x) => String(x) !== String(m[1]));
  changed('wishlist', { id: ident.account.id });
  return ok({ message: 'أُزيل من المفضلة' });
});
route(
  'GET',
  /^\/products$/,
  async ({ ident, lang, url }) => {
    const ids = ident.account?.wishlist || [];
    const perPage = Math.min(50, Number(url.searchParams.get('per_page')) || 15);
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const rows = [];
    for (const id of ids.slice((page - 1) * perPage, page * perPage)) {
      const p = await getProduct(id, lang);
      if (p) {
        const { __details, ...row } = p;
        rows.push(row);
      }
    }
    const next = ids.length > page * perPage ? String(page + 1) : null;
    return ok(rows, { cursor: { current: String(page), previous: page > 1 ? String(page - 1) : null, next, count: ids.length } });
  },
  { when: (url) => url.searchParams.get('source') === 'wishlist' },
);

// الطلبات
route('GET', /^\/orders$/, async ({ ident, url }) => {
  const account = currentAccount(ident);
  const page = localOrderPage({ account, orders: simulationDb().orders, secret: simulationDb().secret, storeId: simulationStoreId(), url });
  return ok(structuredClone(page.orders.map(order => listItem(order, page.withItems))), { cursor: page.cursor });
});
route('GET', /^\/orders\/(\d+)$/, async ({ m, ident, req }) => {
  // كسلة: الزائر بلا توكن ← 400 token_not_provided أيًّا كان الطلب؛ طلب غير موجود أو لغيره ← 404.
  const o = ownedOrder(ident, m[1]);
  // كسلة: `data` هو الطلب نفسه. ثيمات React ترسل `s-theme-type` فتأخذ شكل Order (actions/amounts…)،
  // وبدونه (findForComponents في المحرّك) يُعاد شكل Twig الذي تقرؤه مكوّنات Twilight.
  return ok(req.headers['s-theme-type'] ? o : twigOrder(o));
});
// Private order reads never fall through to captured customer fixtures, even for a nonnumeric id.
route('GET', /^\/orders\/([^/]+)\/shipments$/, async ({ m, ident }) => {
  const shipments = ownedOrder(ident, m[1]).shipments ?? [];
  if (!Array.isArray(shipments)) fail(500, 'Invalid local order shipments');
  // Only explicit local fulfilment snapshots. Never borrow another customer's recorded shipment.
  return ok(structuredClone(shipments));
});
route('GET', /^\/orders\/([^/]+)\/ratings$/, async ({ m, ident }) => {
  const ratings = ownedOrder(ident, m[1]).ratings ?? [];
  if (!Array.isArray(ratings)) fail(500, 'Invalid local order ratings');
  return ok(structuredClone(ratings));
});
route('GET', /^\/orders\/(\d+)\/thank-you$/, async ({ m, ident, req }) => {
  const order = thankYouOrder(ident, m[1]);
  return ok(req.headers['s-theme-type'] ? order : twigOrder(order));
});
route('GET', /^\/checkout\/thank-you\/(\d+)$/, async ({ m, lang, ident }) => {
  // The legacy messages endpoint must not disclose another customer's order either.
  const o = thankYouOrder(ident, m[1], 410);
  const en = lang !== 'ar';
  return ok({
    thank_you_title: en ? 'Thank you! Your simulated order was placed 🎉' : 'شكرًا لك! تم تسجيل طلب المحاكاة 🎉',
    messages: [en ? `Order #${o.reference_id} — local simulation, nothing was charged.` : `الطلب رقم ${o.reference_id} — محاكاة محلية، لم يُخصم أي مبلغ.`],
    share_message: '',
    short_share_message: '',
  });
});
// طلبات المحاكاة ليست «استلام من الفرع»؛ salla-order-branch (صفحة الشكر) يسأل عنها دائمًا ← 404 كطلب غير قابل للاستلام.
route('GET', /^\/orders\/([^/]+)\/pickup$/, async ({ ident }) => {
  if (!ident.account) fail(400, 'token_not_provided');
  fail(404, 'الطلب ليس استلامًا من الفرع (محاكاة)');
});
route('POST', /^\/orders\/cancel\/(\d+)$/, async ({ m, ident }) => {
  const o = simulationDb().orders[m[1]];
  if (!o || !ident.account || Number(o.customer.id) !== Number(ident.account.id)) fail(404, 'الطلب غير موجود');
  o.status = { id: 2, name: 'ملغي (محاكاة)', slug: 'canceled', color: '#ef4444', icon: 'sicon-cancel' };
  o.actions = { ...o.actions, cancellable: false };
  changed('order', { id: o.id });
  return ok({ message: 'أُلغي الطلب' });
});

/** المسارات التي تخص الزائر ولا تُرسل صعودًا أبدًا حتى لو لم تُحاكَ هنا. */
export const USER_SCOPED = /^\/(cart|carts|checkout|auth|profile|orders|reorder|wishlist|products\/favorites|notifications|wallet|balance|account)(\/|$)/;

/**
 * يحاول خدمة طلب Store API من المحاكاة. يعيد { status, body, headers } أو null إن لم يكن من اختصاصها.
 */
export function handleSimulation(ctx) {
  return withSimulationStore(ctx.storeId, () => handleSimulationHere(ctx));
}
async function handleSimulationHere({ req, url, apiPath, lang, rawBody, origin }) {
  if (process.env.STUDIO_SIM_DISABLE === '1') return null;
  const r = routes.find((x) => x.method === req.method && x.re.test(apiPath) && (!x.when || x.when(url)));
  if (!r) return null;
  warmFromFixtures();
  const requested = req.headers.currency, baseCurrency = commerceProfile().currency;
  if (/^\/cart(?:\/|$)/.test(apiPath) && requested && baseCurrency && requested !== baseCurrency) return { status: 409, body: { status: 409, success: false, error: { code: 'MOCK_CURRENCY_UNAVAILABLE', message: `المحاكاة تستخدم ${baseCurrency}؛ لا تتوفر أسعار موثوقة للعملة المطلوبة` } } };
  const ident = identify(req, { create: !isBareInternal(req) });
  const headers = {};
  try {
    const body = req.method === 'GET' ? {} : await readBodyObject(req, rawBody);
    const out = await r.fn({ m: r.re.exec(apiPath), req, url, lang, body, ident, origin });
    const cookies = [...ident.setCookies, ...(out.cookies || [])];
    if (cookies.length) headers['set-cookie'] = cookies;
    return { status: out.status, body: out.body, headers };
  } catch (err) {
    const status = err.statusCode || 500;
    if (ident.setCookies.length) headers['set-cookie'] = ident.setCookies;
    if (status === 500) console.error('[sim]', err);
    return { status, body: { status, success: false, error: { message: err.message, code: err.extra?.code, fields: err.extra?.fields } }, headers };
  }
}

/** هوية وحساب الطلب (للطبقات وصفحات المحاكاة). */
export function identityOf(req, opts) {
  return withSimulationStore(opts?.storeId, () => identify(req, opts));
}
export function accountFromRequest(req, storeId) {
  return withSimulationStore(storeId, () => identify(req, { create: false }).account);
}
export function cartForRequest(req, lang = 'ar', storeId) {
  return withSimulationStore(storeId, () => cartForRequestHere(req, lang));
}
async function cartForRequestHere(req, lang) {
  const ident = identify(req, { create: false });
  if (!ident.account && !ident.session) return { ident, cart: null };
  return { ident, cart: await cartView(ownerCart(ident), lang) };
}

/** ملخص لحالة المحاكاة (تبويب البيانات في المحرر و/api-studio/sim). */
export function simSummary(storeId) {
  return withSimulationStore(storeId, simSummaryHere);
}
function simSummaryHere() {
  const accounts = Object.values(simulationDb().accounts);
  return {
    store_id: simulationStoreId(),
    file: path.relative(process.cwd(), simulationFileForStore(simulationStoreId())),
    commerce: commerceProfile(),
    otp_code: OTP_CODE,
    coupons: Object.keys(COUPONS),
    sessions: Object.keys(simulationDb().sessions).length,
    carts: Object.values(simulationDb().carts).filter((c) => c.items.length).length,
    accounts: accounts.map((a) => ({ id: a.id, name: `${a.first_name} ${a.last_name}`.trim(), phone: a.phone ? `${a.phone.code}${a.phone.number}` : null, email: a.email, wishlist: (a.wishlist || []).length, orders: (a.orders || []).length })),
    orders: Object.keys(simulationDb().orders).length,
    remembered_products: [...productMemory().keys()].filter((k) => k.includes(':*:')).length,
  };
}
export function resetSimulation({ keepAccounts = false, storeId } = {}) {
  return withSimulationStore(storeId, () => resetSimulationHere(keepAccounts));
}
function resetSimulationHere(keepAccounts) {
  const commerce_overrides = simulationDb().commerce_overrides;
  const secret = keepAccounts ? simulationDb().secret : emptySimulation().secret;
  const accounts = keepAccounts ? simulationDb().accounts : {};
  if (keepAccounts) for (const a of Object.values(accounts)) Object.assign(a, { wishlist: [], orders: [], cartId: null, notifications: [], wallet: { balance: 0, transactions: [] }, loyalty: { balance: 0, transactions: [] } });
  simulationEntry().db = { ...emptySimulation(), secret, accounts, commerce_overrides, seq: keepAccounts ? simulationDb().seq : 900000001 };
  changed('reset');
  return simSummary();
}

/** Explicit mock-only settings; does not modify Salla or past orders. */
export function configureCommerce(overrides, storeId) {
  return withSimulationStore(storeId, () => {
    const normalized = normalizeCommerceOverrides(overrides), entry = simulationEntry(), previous = entry.db;
    entry.db = { ...previous, commerce_overrides: normalized };
    try { changed('commerce'); } catch (error) { entry.db = previous; throw error; }
    return commerceProfile();
  });
}
