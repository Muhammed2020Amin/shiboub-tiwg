// Read-only catalog traversal. Never fetch a pagination URL supplied by upstream directly.
const ORIGIN = 'https://api.salla.dev';
const PREFIX = '/store/v1/';
export function catalogRoute(value, current) {
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f\\]/.test(value)) throw new Error('رابط صفحة كتالوج غير صالح');
  const base = new URL(current, ORIGIN + PREFIX);
  const next = new URL(value, base);
  if (next.origin !== ORIGIN || next.username || next.password || next.hash || next.pathname !== base.pathname || !next.pathname.startsWith(PREFIX))
    throw new Error('رابط الصفحة التالية خارج نقطة الكتالوج الموثوقة');
  return next.pathname.slice(PREFIX.length) + next.search;
}
const canonical = (route) => {
  const url = new URL(route, ORIGIN + PREFIX); url.searchParams.sort(); return url.pathname + url.search;
};
export function catalogRows(payload, kind) {
  const data = payload?.data;
  const rows = Array.isArray(data) ? data : data?.[kind] ?? data?.data;
  if (!Array.isArray(rows)) throw new Error('شكل بيانات الكتالوج غير صالح');
  const flatten = (list, depth = 0) => {
    if (!Array.isArray(list) || depth > 20) throw new Error('شجرة تصنيفات غير صالحة أو عميقة جدًا');
    return list.flatMap((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('عنصر كتالوج غير صالح');
      return [row, ...(kind === 'categories' ? flatten(row.sub_categories || row.children || [], depth + 1) : [])];
    });
  };
  return flatten(rows);
}
function nextRoute(payload, current) {
  // Salla's recorded cursor.next is an absolute URL; null means terminal.
  const pag = payload?.pagination || payload?.meta?.pagination;
  const owner = payload?.cursor && Object.hasOwn(payload.cursor, 'next') ? payload.cursor
    : payload?.links && Object.hasOwn(payload.links, 'next') ? payload.links : null;
  if (owner) return owner.next == null || owner.next === '' ? null : catalogRoute(owner.next, current);
  if (pag) {
    const page = Number(pag.current_page), last = Number(pag.total_pages ?? pag.last_page);
    if (!Number.isSafeInteger(page) || !Number.isSafeInteger(last) || page < 1 || last < page) throw new Error('بيانات ترقيم الكتالوج غير صالحة');
    if (page === last) return null;
    const url = new URL(current, ORIGIN + PREFIX); url.searchParams.set('page', String(page + 1));
    return catalogRoute(url.href, current);
  }
  const size = Number(new URL(current, ORIGIN + PREFIX).searchParams.get('per_page'));
  const data = payload?.data;
  const rows = Array.isArray(data) ? data : data?.data;
  if (size > 0 && Array.isArray(rows) && rows.length >= size) throw new Error('بيانات الصفحة التالية غير متاحة؛ لا يمكن تأكيد اكتمال الكتالوج');
  // Unpaginated tree/list endpoints legitimately omit pagination metadata.
  return null;
}
export async function collectCatalogPages({ route, kind, read, assertCurrent = () => {}, onProgress = () => {}, lang, maxPages = 1000, maxItems = 100000 }) {
  const seen = new Set(), rows = new Map();
  let current = route, pages = 0;
  while (current) {
    assertCurrent();
    const nextLang = new URL(current, ORIGIN + PREFIX).searchParams.get('lang');
    if (lang && nextLang && nextLang !== lang) throw new Error('رابط الصفحة التالية يغيّر لغة الكتالوج');
    const key = canonical(current);
    if (seen.has(key)) throw new Error('تكررت الصفحة التالية؛ لم يكتمل تحميل الكتالوج');
    if (pages >= maxPages) throw new Error('تجاوز الكتالوج حد صفحات الأمان؛ لا تُعرض قائمة ناقصة');
    seen.add(key);
    const payload = await read(current);
    assertCurrent();
    if (payload?.success === false || Number(payload?.status) >= 400) throw new Error('تعذر إكمال جلب الكتالوج');
    for (const row of catalogRows(payload, kind)) {
      const id = kind === 'categories' ? row.id_ ?? row.id : row.id;
      if (id == null || !['number', 'string'].includes(typeof id) || !String(id).trim()) throw new Error('عنصر كتالوج بلا معرّف صالح');
      const key = String(id);
      rows.set(key, { ...row, id, name: row.name || row.title || key });
      if (rows.size > maxItems) throw new Error('تجاوز الكتالوج حد عناصر الأمان؛ لا تُعرض قائمة ناقصة');
    }
    pages++;
    current = nextRoute(payload, current);
    onProgress({ pages, count: rows.size, hasNext: !!current });
  }
  return [...rows.values()];
}
