// لوحة «قوائم المتجر» — القائمة الرئيسية (menus/header) وروابط التذييل (menus/footer) بنفس صفوف محرر Twig.
// state.menus[type][lang] = عناصر محلية تطغى على قائمة سلة في المعاينة (menusOverlay)؛ بلا قيمة = قائمة المتجر.
import { $, h, ED, toast, commit, clone, api, renderers, undo } from './core.js';
import { makeSortable } from './sortable.js';

const MENUS = [
  { type: 'header', box: '#menu-editor-main', title: 'القائمة الرئيسية (الهيدر)' },
  { type: 'footer', box: '#menu-editor-footer', title: 'قائمة روابط الفوتر' },
];
let loadingLang = null;
export async function loadStoreMenus(force = false) {
  const lang = ED.lang, storeId = ED.storeId, key = `${storeId}:${lang}`;
  if (!force && ED.storeMenus[lang]) return ED.storeMenus[lang];
  if (loadingLang === key) return null;
  loadingLang = key;
  try {
    const menus = await api(`/api-editor/store-menus?lang=${lang}`);
    if (ED.storeId !== storeId || (menus.store_id && menus.store_id !== storeId)) return;
    ED.storeMenus[lang] = menus;
  } catch (err) {
    if (ED.storeId !== storeId) return;
    ED.storeMenus[lang] = { header: [], footer: [] };
    toast('تعذر تحميل قوائم المتجر: ' + err.message, 'error');
  } finally {
    if (loadingLang === key) loadingLang = null;
  }
  renderMenus();
  return ED.storeMenus[lang];
}

const ownItems = (type) => ED.state.menus?.[type]?.[ED.lang];
function itemsOf(type) {
  const own = ownItems(type);
  if (Array.isArray(own)) return { items: own, local: true };
  return { items: ED.storeMenus[ED.lang]?.[type] || [], local: false };
}
/** تعديل قائمة: أول تعديل ينسخ قائمة المتجر إلى طبقة محلية. path = فهارس [i] أو [i, ci]. */
function mutate(type, fn, { key = null, render = true } = {}) {
  const base = clone(itemsOf(type).items);
  commit((s) => {
    s.menus ||= { header: {}, footer: {} };
    s.menus[type] ||= {};
    const list = Array.isArray(s.menus[type][ED.lang]) ? s.menus[type][ED.lang] : base;
    fn(list);
    s.menus[type][ED.lang] = list;
  }, { key, render: render ? ['menus'] : [] });
}

const collapsedMenus = new Set(); // مفاتيح العناصر الأب المطوية (تبقى عبر إعادة الرسم)
const nodeKey = (type, item, i) => `${type}:${ED.lang}:${item.id || 'i' + i}`;
const newId = () => `mi-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function menuItemsEditor(type) {
  const wrap = h('div', { class: 'menu-tree-wrap' });
  const { items, local } = itemsOf(type);

  /** صف عنصر واحد. path = [i] للمستوى الأول أو [i, ci] للفرعي. */
  const row = (item, path, siblings, parentTitle) => {
    const isChild = path.length === 2;
    const i = path[path.length - 1];
    const at = (list) => (isChild ? list[path[0]].children : list);
    const kids = item.children || [];
    const key = nodeKey(type, item, path[0]);
    const isCol = !isChild && kids.length > 0 && collapsedMenus.has(key);
    const name = item.title || (isChild ? 'عنصر فرعي' : 'رابط');
    const r = h('div', { class: 'menu-item-row' + (isChild ? ' is-child' : '') + (kids.length ? ' has-children' : '') });

    const handle = h('button', { type: 'button', class: 'sort-handle', title: 'اسحب للترتيب', 'aria-label': `إعادة ترتيب «${name}» — الموضع ${i + 1} من ${siblings.length}${isChild ? ` داخل «${parentTitle}»` : ''}` },
      h('i', { class: 'sicon-menu-vertical', 'aria-hidden': 'true' }));
    const icon = h('span', { class: 'mi-icon', 'aria-hidden': 'true' }, h('i', { class: kids.length ? (isCol ? 'sicon-folder' : 'sicon-folder-open') : 'sicon-link' }));

    const title = h('input', { class: 't-input mi-title', placeholder: isChild ? 'عنصر فرعي' : 'العنوان', 'aria-label': `${isChild ? 'عنوان العنصر الفرعي' : 'عنوان الرابط'} ${i + 1}` });
    title.value = item.title || '';
    const url = h('input', { class: 't-input mi-url', dir: 'ltr', placeholder: '/رابط', spellcheck: false, 'aria-label': `${isChild ? 'مسار العنصر الفرعي' : 'مسار الرابط'} ${i + 1}` });
    url.value = item.url || '';
    title.oninput = () => mutate(type, (l) => { at(l)[i].title = title.value; }, { key: `menu:${type}:${path}:t`, render: false });
    url.oninput = () => mutate(type, (l) => { at(l)[i].url = url.value; }, { key: `menu:${type}:${path}:u`, render: false });
    const fields = h('div', { class: 'mi-fields' }, title, h('label', { class: 'mi-url-wrap' }, h('i', { class: 'sicon-link', 'aria-hidden': 'true' }), url));

    const actions = h('span', { class: 'mi-actions' });
    if (!isChild) {
      actions.append(h('button', { type: 'button', class: 'mi-act', title: 'إضافة عنصر فرعي', 'aria-label': 'إضافة عنصر فرعي', onclick: () => {
        collapsedMenus.delete(key);
        mutate(type, (l) => { (l[i].children ||= []).push({ id: newId(), title: 'رابط فرعي', url: '/', children: [] }); });
        focusLast(type, i);
      } }, h('i', { class: 'sicon-add', 'aria-hidden': 'true' })));
      if (i > 0 && !kids.length) {
        actions.append(h('button', { type: 'button', class: 'mi-act', title: `جعله فرعيًا تحت «${siblings[i - 1].title || 'السابق'}»`, 'aria-label': `جعل «${name}» عنصرًا فرعيًا تحت «${siblings[i - 1].title || 'العنصر السابق'}»`, onclick: () => {
          collapsedMenus.delete(nodeKey(type, siblings[i - 1], i - 1));
          mutate(type, (l) => { const [m] = l.splice(i, 1); (l[i - 1].children ||= []).push({ ...m, children: [] }); });
          toast(`أصبح «${name}» عنصرًا فرعيًا`, '', { action: { label: 'تراجع', run: undo } });
        } }, h('i', { class: 'sicon-indent', 'aria-hidden': 'true' })));
      }
    } else {
      actions.append(h('button', { type: 'button', class: 'mi-act', title: 'نقله للمستوى الأول', 'aria-label': `نقل «${name}» للمستوى الأول`, onclick: () => {
        mutate(type, (l) => { const [m] = l[path[0]].children.splice(i, 1); l.splice(path[0] + 1, 0, { ...m, children: m.children || [] }); });
        toast(`نُقل «${name}» للمستوى الأول`, '', { action: { label: 'تراجع', run: undo } });
      } }, h('i', { class: 'sicon-indent-decrease', 'aria-hidden': 'true' })));
    }
    actions.append(h('button', { type: 'button', class: 'mi-act mi-act--danger', title: 'حذف', 'aria-label': `حذف «${name}»`, onclick: () => {
      mutate(type, (l) => at(l).splice(i, 1));
      toast(kids.length ? `حُذف «${name}» مع ${kids.length} عناصر فرعية` : `حُذف «${name}»`, '', { action: { label: 'تراجع', run: undo } });
    } }, h('i', { class: 'sicon-trash', 'aria-hidden': 'true' })));

    r.append(handle, icon, fields, actions);
    if (kids.length) {
      r.append(h('button', { type: 'button', class: 'mi-toggle', 'aria-expanded': String(!isCol), title: isCol ? 'إظهار العناصر الفرعية' : 'طي العناصر الفرعية', 'aria-label': `${isCol ? 'إظهار' : 'طي'} ${kids.length} عناصر فرعية لـ«${name}»`, onclick: () => {
        isCol ? collapsedMenus.delete(key) : collapsedMenus.add(key);
        renderMenus();
      } }, h('span', { class: 'mi-toggle__n' }, String(kids.length)), h('i', { class: 'sicon-keyboard_arrow_down', 'aria-hidden': 'true' })));
    }
    return r;
  };

  const tree = h('div', { class: 'menu-tree', role: 'list', 'aria-label': type === 'header' ? 'عناصر القائمة الرئيسية' : 'روابط الفوتر' });
  items.forEach((item, i) => {
    const node = h('div', { class: 'menu-node', role: 'listitem' }, row(item, [i], items));
    const kids = item.children || [];
    if (kids.length) {
      const sub = h('div', { class: 'menu-children', role: 'list', 'aria-label': `عناصر «${item.title || 'رابط'}» الفرعية`, hidden: collapsedMenus.has(nodeKey(type, item, i)) });
      kids.forEach((child, ci) => sub.append(h('div', { class: 'menu-node is-child-node', role: 'listitem' }, row(child, [i, ci], kids, item.title || 'رابط'))));
      node.append(sub);
      if (kids.length > 1) {
        makeSortable(sub, { group: `menu:${type}:${ED.lang}:${item.id || i}`, item: '.menu-node', handle: '.sort-handle', label: (k) => kids[k]?.title || `عنصر ${k + 1}`,
          onMove: (from, to) => mutate(type, (l) => { const a = l[i].children; const [m] = a.splice(from, 1); a.splice(to, 0, m); }) });
      }
    }
    tree.append(node);
  });
  if (items.length > 1) {
    makeSortable(tree, { group: `menu:${type}:${ED.lang}`, item: '.menu-node', handle: '.sort-handle', label: (k) => items[k]?.title || `رابط ${k + 1}`,
      onMove: (from, to) => mutate(type, (l) => { const [m] = l.splice(from, 1); l.splice(to, 0, m); }) });
  }
  wrap.append(tree);
  if (!items.length) {
    wrap.append(h('div', { class: 'menu-empty' }, h('i', { class: ED.storeMenus[ED.lang] ? 'sicon-list' : 'sicon-spinner', 'aria-hidden': 'true' }),
      ED.storeMenus[ED.lang] ? 'القائمة فارغة — أضف أول رابط.' : 'جارٍ تحميل قائمة المتجر…'));
  }
  wrap.append(h('button', { type: 'button', class: 'btn-add-menu', html: '<i class="sicon-add" aria-hidden="true"></i> إضافة رابط', onclick: () => {
    mutate(type, (l) => l.push({ id: newId(), title: 'رابط جديد', url: `/${ED.lang}`, children: [] }));
    focusLast(type);
  } }));
  if (local) {
    wrap.append(h('button', { type: 'button', class: 'btn btn--sm btn-store-restore', html: '<i class="sicon-history" aria-hidden="true"></i> استعادة قائمة المتجر', onclick: () => {
      commit((s) => { delete s.menus[type][ED.lang]; }, { render: ['menus'] });
      toast('عادت القائمة لما يرسله المتجر', '', { action: { label: 'تراجع', run: undo } });
    } }));
  }
  return { el: wrap, local };
}

/** بعد الإضافة: تركيز عنوان العنصر الجديد وتحديده لكتابة الاسم فورًا. */
function focusLast(type, parentIdx = null) {
  requestAnimationFrame(() => {
    const box = $(MENUS.find((m) => m.type === type).box);
    const scope = parentIdx == null ? box.querySelector('.menu-tree') : box.querySelectorAll('.menu-tree > .menu-node')[parentIdx]?.querySelector('.menu-children');
    const nodes = scope ? scope.querySelectorAll(':scope > .menu-node') : [];
    const input = nodes[nodes.length - 1]?.querySelector('.mi-title');
    if (input) { input.focus(); input.select(); input.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  });
}

export function renderMenus() {
  if (!ED.storeMenus[ED.lang]) loadStoreMenus();
  for (const m of MENUS) {
    const box = $(m.box);
    const { el, local } = menuItemsEditor(m.type);
    box.replaceChildren(
      h('div', { class: 'menu-editor__title' }, h('i', { class: 'sicon-list' }), ` ${m.title} `,
        h('span', { class: 'menu-src' + (local ? ' is-local' : '') }, local ? 'محلي' : 'من المتجر'), h('span', { class: 'menu-lang' }, ED.lang.toUpperCase())),
      el);
  }
}
renderers.menus = renderMenus;
