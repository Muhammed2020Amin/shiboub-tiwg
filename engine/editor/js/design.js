// لوحة «خيارات التصميم» — الهوية (store) · الألوان (theme.color) · الخطوط (theme.font) · إعدادات twilight.json،
// ونافذة إعدادات المجموعة (ترويسة/تذييل/صفحة المنتج) — بنفس بنية محرر shiboub-twig.
// كل شيء يمر عبر المسودة (commit) فتتحدّث المعاينة في مكانها؛ «حفظ» يكتبه في dev/data.
import { $, h, esc, ED, toast, commit, isPlain, stripHtml, tr, debounce, renderers, save, conditionsMet, labelRow } from './core.js';
import { renderField, colorControl, imageCard } from './fields.js';

// ───────────────────────── مجموعات الإعدادات (من عناوين twilight.json) ─────────────────────────
export function settingsGroups() {
  const byId = new Map((ED.schema?.settings || []).map((f) => [f.id, f]));
  const groups = [];
  let cur = null;
  const start = (title, icon) => { cur = { title, icon: icon || 'sicon-settings', fields: [] }; groups.push(cur); };
  for (const raw of ED.settingsRaw || []) {
    if (raw.type === 'static') {
      if (raw.format === 'title') start(stripHtml(tr(raw.value ?? raw.label, 'ar')) || 'خيارات', raw.icon);
      else if (raw.format === 'line') start(null, null);
      continue;
    }
    const f = byId.get(raw.id);
    if (!f) continue;
    if (!cur) start(null, null);
    cur.fields.push({ ...f, icon: raw.icon });
  }
  // مجموعة بلا عنوان بعد فاصل = تكملة لما قبلها في twilight.json؛ نسمّيها بما يدل على محتواها
  return groups.filter((g) => g.fields.length).map((g) => ({ ...g, title: g.title || 'خيارات عامة' }));
}
const effSettings = () => ({ ...(ED.schema?.settingsDefaults || {}), ...(ED.storeTheme?.settings || {}), ...(ED.state.settings || {}) });
function settingsCtx() {
  return {
    overridden: (id) => Object.hasOwn(ED.state.settings || {}, id),
    revert: (id) => commit((s) => { delete s.settings[id]; }, { render: ['design', 'groupSettings'] }),
  };
}
function settingsPatch(patch, o) {
  commit((s) => {
    s.settings ||= {};
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete s.settings[k]; else s.settings[k] = v; }
  }, { key: 'settings:' + Object.keys(patch).join(','), render: o?.rerender ? ['design', 'groupSettings'] : [] });
}
function settingRows(fields) {
  const values = effSettings();
  const ctx = settingsCtx();
  const valueOf = (id) => values[id];
  // نفس مقيّم الشروط في حقول المكوّنات (core.conditionsMet) — قيم الخيارات {value,label} والمصفوفات تُطبَّع بالطريقة نفسها
  return fields
    .filter((f) => conditionsMet(f, valueOf))
    .map((f) => renderField(f, values, settingsPatch, ctx))
    .filter(Boolean);
}

function renderSettings() {
  const box = $('#design-settings');
  box.replaceChildren();
  for (const g of settingsGroups()) {
    const group = h('div', { class: 'setting-group', 'data-group': g.title });
    group.append(h('div', { class: 'setting-group__title' }, h('i', { class: g.icon }), ' ', g.title));
    group.append(...settingRows(g.fields));
    box.append(group);
  }
}

// ───────────────────────── نافذة إعدادات المجموعة ─────────────────────────
let openGroup = null; // عنوان المجموعة المعروضة (لإعادة الرسم بعد كل تعديل بنيوي)
export function openGroupSettings(titleRe, fallbackTitle) {
  const groups = settingsGroups();
  const grp = groups.find((g) => titleRe.test(g.title || ''));
  renderGroupSettings(grp, groups, fallbackTitle);
}
function renderGroupSettings(grp, all, fallbackTitle) {
  const ov = $('#group-settings-overlay');
  const body = $('#gs-body');
  body.replaceChildren();
  ov.classList.remove('hidden');
  $('#gs-close').onclick = () => { ov.classList.add('hidden'); openGroup = null; };
  ov.onclick = (e) => { if (e.target === ov) { ov.classList.add('hidden'); openGroup = null; } };
  if (!grp) {
    openGroup = null;
    $('#gs-title').innerHTML = `<i class="sicon-settings" aria-hidden="true"></i> ${esc(fallbackTitle)} <small class="font-normal text-ed-text-3">(${all.length} مجموعة)</small>`;
    if (!all.length) body.innerHTML = '<p class="epanel__hint">لا مجموعات إعدادات في twilight.json لهذا الثيم.</p>';
    for (const g of all) {
      body.append(h('button', { type: 'button', class: 'structure__item', style: { width: '100%' }, onclick: () => renderGroupSettings(g, all, g.title) },
        h('i', { class: g.icon }), ` ${g.title} `, h('small', { style: { opacity: '.6', fontWeight: '400' } }, `(${g.fields.length})`), h('i', { class: 'sgo sicon-arrow-left' })));
    }
    return;
  }
  openGroup = grp.title;
  $('#gs-title').innerHTML = `<i class="sicon-settings" aria-hidden="true"></i> ${esc(grp.title)} <small class="font-normal text-ed-text-3">(${grp.fields.length} خيارًا)</small>`;
  body.append(...settingRows(grp.fields));
}
renderers.groupSettings = () => {
  if (!openGroup || $('#group-settings-overlay').classList.contains('hidden')) return;
  const all = settingsGroups();
  const g = all.find((x) => x.title === openGroup);
  if (g) { const sc = $('#gs-body').scrollTop; renderGroupSettings(g, all, g.title); $('#gs-body').scrollTop = sc; }
};

// ───────────────────────── الهوية (store) ─────────────────────────
const SOCIAL_KEYS = [['instagram', 'إنستغرام'], ['twitter', 'إكس/تويتر'], ['tiktok', 'تيك توك'], ['snapchat', 'سناب شات'], ['youtube', 'يوتيوب'], ['facebook', 'فيسبوك'], ['pinterest', 'بنترست'], ['whatsapp', 'واتساب']];
const CONTACT_KEYS = [['mobile', 'الجوال'], ['phone', 'الهاتف'], ['email', 'البريد الإلكتروني'], ['whatsapp', 'واتساب'], ['telegram', 'تيليجرام']];
const storeVal = (k) => (ED.state.store && Object.hasOwn(ED.state.store, k) ? ED.state.store[k] : ED.storeInfo?.[k]) ?? '';
const storeSub = (group, k) => {
  const own = ED.state.store?.[group];
  if (isPlain(own) && Object.hasOwn(own, k)) return own[k];
  return ED.storeInfo?.[group]?.[k] ?? '';
};
function storePatch(key, value, sub) {
  commit((s) => {
    s.store ||= {};
    if (sub) {
      const base = { ...(ED.storeInfo?.[sub] || {}), ...(s.store[sub] || {}) };
      base[key] = value;
      s.store[sub] = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, String(v ?? '')]));
    } else s.store[key] = value;
  }, { key: `store:${sub || ''}:${key}`, render: ['brandingMeta'] });
}
function themePrimary() { return ED.state.color?.primary || ED.storeTheme?.color?.primary || '#21636d'; }
const BRAND_SWATCHES = () => [...new Set([ED.storeTheme?.color?.primary || '#ed1c24', '#21636d', '#1d7d8a', '#004e5c', '#b8862e', '#7c3aed', '#db2777', '#111827'].map((c) => c.toLowerCase()))];

function renderBranding() {
  const box = $('#branding-box');
  box.replaceChildren();
  if (!ED.storeInfo) {
    box.append(h('div', { class: 'setting-group' }, h('div', { class: 'setting-group__title' }, h('i', { class: 'sicon-store' }), ' تفاصيل المتجر والهوية — جارٍ التحميل…')));
    return;
  }
  const g = h('div', { class: 'setting-group branding' });
  const overridden = Object.keys(ED.state.store || {}).length > 0;
  g.append(h('div', { class: 'setting-group__title' }, h('i', { class: 'sicon-store' }), ' تفاصيل المتجر والهوية', overridden ? h('span', { class: 'ovr-dot', title: 'معدّلة محليًا عن بيانات المتجر' }) : null));

  const name = h('input', { class: 't-input', placeholder: 'اسم المتجر *' });
  name.value = storeVal('name');
  name.oninput = () => storePatch('name', name.value);
  g.append(labelRow(h('div', { class: 'setting-row', style: { flexWrap: 'wrap' } }, h('div', { class: 'setting-row__label' }, 'اسم المتجر ', h('b', { class: 'req' }, '*')), h('div', { style: { width: '100%' } }, name))));
  const desc = h('textarea', { class: 't-textarea', placeholder: 'وصف قصير يظهر في التذييل ونتائج البحث' });
  // وصف سلة HTML (ql-editor) — يُعرض نصًا؛ ما يُكتب هنا يصبح وصفًا نصيًا في طبقة الاستوديو
  desc.value = Object.hasOwn(ED.state.store || {}, 'description') ? ED.state.store.description : stripHtml(storeVal('description'));
  desc.oninput = () => storePatch('description', desc.value);
  g.append(labelRow(h('div', { class: 'setting-row', style: { flexWrap: 'wrap' } }, h('div', { class: 'setting-row__label' }, 'وصف المتجر'), h('div', { style: { width: '100%' } }, desc))));
  const img = (label, key, hint) => h('div', { class: 'setting-row field-image-row' }, h('div', { class: 'setting-row__label' }, label), h('small', { class: 'field-hint' }, hint), imageCard(storeVal(key), (url) => storePatch(key, url)));
  g.append(img('شعار المتجر (Logo)', 'logo', 'مقترح: 260×260 بكسل — PNG أو SVG بخلفية شفافة'));
  g.append(img('أيقونة المتجر (Favicon)', 'icon', 'JPG، PNG، WEBP — مقترح 32×32 بكسل'));

  // اللون الأساسي (نفس theme.color.primary في لوحة الألوان)
  const colorRow = h('div', { class: 'setting-row field-color-row' }, h('div', { class: 'setting-row__label' }, 'لون المتجر الأساسي'));
  const sw = h('div', { class: 'brand-swatches' });
  const cc = colorControl(themePrimary(), (v) => setPrimary(v, false));
  const paintSw = () => {
    sw.replaceChildren(...BRAND_SWATCHES().map((c) => h('button', { type: 'button', class: 'brand-swatch' + (themePrimary().toLowerCase() === c ? ' is-active' : ''), style: { background: c }, title: c, 'aria-label': 'اختيار اللون ' + c,
      onclick: () => { setPrimary(c, true); cc.setValue(c); paintSw(); } })));
  };
  paintSw();
  colorRow.append(h('div', { class: 'brand-color-full' }, sw, cc));
  g.append(labelRow(colorRow));

  const grid = (id, title, keys, group, type) => {
    const wrap = h('div', { class: 'setting-row field-social', id }, h('div', { class: 'setting-row__label' }, title));
    const gridEl = h('div', { class: 'social-grid' });
    for (const [key, label] of keys) {
      const inp = h('input', { class: 't-input', type, dir: 'ltr', placeholder: type === 'url' ? 'https://…' : '', 'aria-label': label });
      inp.value = storeSub(group, key);
      inp.oninput = debounce(() => storePatch(key, inp.value.trim(), group), 250);
      gridEl.append(h('div', { class: 'social-row' }, h('small', {}, label), inp));
    }
    wrap.append(gridEl);
    return wrap;
  };
  g.append(grid('branding-social', 'حسابات التواصل الاجتماعي (تظهر في التذييل)', SOCIAL_KEYS, 'social', 'url'));
  g.append(grid('branding-contacts', 'قنوات دعم العملاء (store.contacts)', CONTACT_KEYS, 'contacts', 'text'));

  const actions = h('div', { class: 'branding-actions' },
    h('button', { type: 'button', class: 'btn btn--primary branding-save', html: '<i class="sicon-floppy-disk" aria-hidden="true"></i> حفظ الهوية', onclick: () => {
      if (!String(storeVal('name')).trim()) { toast('اسم المتجر مطلوب', 'error'); return; }
      save();
    } }),
    overridden ? h('button', { type: 'button', class: 'btn', html: '<i class="sicon-history" aria-hidden="true"></i> بيانات المتجر الأصلية', onclick: () => {
      commit((s) => { s.store = {}; }, { render: ['design'] });
      toast('عادت الهوية لبيانات المتجر من سلة');
    } }) : null);
  g.append(actions);
  g.append(h('p', { class: 'epanel__hint' }, 'طبقة محلية فوق store/settings (dev/data/store-overrides.json) — لا تُرسل إلى سلة أبدًا. الهوية الحقيقية تُدار من لوحة تحكم المتجر.'));
  box.append(g);
}
renderers.brandingMeta = () => {
  // تحديث خفيف بعد الكتابة (دون إعادة بناء الحقول وفقد التركيز): نقطة «معدّل» فقط
  const title = $('#branding-box .setting-group__title');
  if (title && !title.querySelector('.ovr-dot') && Object.keys(ED.state.store || {}).length) title.append(h('span', { class: 'ovr-dot', title: 'معدّلة محليًا عن بيانات المتجر' }));
};

// ───────────────────────── الألوان ─────────────────────────
function setPrimary(v, rerenderAll) {
  commit((s) => { s.color = { ...(s.color || {}), primary: v }; }, { key: 'color:primary', render: rerenderAll ? ['design'] : [] });
}
const PALETTES = [
  { label: 'رمال الدهناء', primary: '#b8862e' }, { label: 'زمردي', primary: '#0f766e' }, { label: 'نيلي', primary: '#3730a3' },
  { label: 'عنابي', primary: '#9f1239' }, { label: 'فحمي', primary: '#1f2937' }, { label: 'أصل المتجر', primary: null },
];
function renderColors() {
  const box = $('#design-colors');
  box.replaceChildren();
  const store = ED.storeTheme?.color || {};
  const color = ED.state.color || {};
  const g = h('div', { class: 'setting-group' });
  g.append(h('div', { class: 'setting-group__title' }, h('i', { class: 'sicon-art-palette' }), ' الألوان الأساسية'));
  const colorRow = (key, label, small) => {
    const row = h('div', { class: 'setting-row' + (color[key] ? ' setting-row--ovr' : '') });
    const lab = h('div', { class: 'setting-row__label' }, label, small ? h('small', {}, small) : null);
    if (color[key]) lab.append(h('button', { type: 'button', class: 'ovr-reset', title: 'استرجاع لون المتجر', 'aria-label': 'استرجاع لون المتجر', onclick: () => commit((s) => { delete s.color[key]; }, { render: ['design'] }) }, h('i', { class: 'sicon-rotate' })));
    row.append(lab, colorControl(color[key] || store[key] || '', (v) => commit((s) => { s.color = { ...(s.color || {}), [key]: v }; }, { key: 'color:' + key })));
    return labelRow(row);
  };
  g.append(colorRow('primary', 'اللون الرئيسي', 'يُطبق على الأزرار والروابط والعناصر البارزة (--color-primary)'));
  g.append(h('div', { class: 'setting-group__title', style: { marginTop: '12px' } }, h('i', { class: 'sicon-star' }), ' لوحات ألوان جاهزة'));
  const presets = h('div', { class: 'color-presets' });
  for (const p of PALETTES) {
    const c = p.primary || store.primary || '#ed1c24';
    presets.append(h('button', { type: 'button', class: 'color-preset', onclick: () => {
      commit((s) => { s.color = { ...(s.color || {}) }; if (p.primary) s.color.primary = p.primary; else delete s.color.primary; delete s.color.reverse_primary; }, { render: ['design'] });
      toast(`تم تطبيق لوحة "${p.label}" ✓`);
    } }, h('span', { class: 'color-preset__dot', style: { background: c } }), h('strong', {}, p.label)));
  }
  g.append(presets);
  const dark = h('input', { type: 'checkbox', role: 'switch', onchange: () => commit((s) => { s.color = { ...(s.color || {}), is_dark: dark.checked }; }, { render: ['design'] }) });
  dark.checked = color.is_dark ?? store.is_dark ?? false;
  g.append(h('div', { class: 'setting-row field-toggle-row' + (typeof color.is_dark === 'boolean' ? ' setting-row--ovr' : '') },
    h('div', { class: 'setting-row__label' }, 'الوضع الليلي للثيم', h('small', {}, 'color.is_dark — المحرك يضيف color-mode-dark للصفحة (قيمة دائمة؛ زر 🌙 في الشريط معاينة سريعة فقط)')),
    h('label', { class: 'ed-switch', 'aria-label': 'الوضع الليلي للثيم' }, dark, h('span'))));
  const adv = h('details', {}, h('summary', { class: 'setting-group__title', style: { cursor: 'pointer' } }, h('i', { class: 'sicon-settings' }), ' ألوان متقدمة (عكسية ونص)'));
  const advBox = h('div', { class: 'adv-vars' },
    colorRow('text', 'لون النص', '--color-text'),
    colorRow('reverse_primary', 'اللون الرئيسي العكسي', 'يُشتق تلقائيًا في سلة — يمكن تجاوزه للمعاينة'),
    colorRow('reverse_text', 'لون النص العكسي', 'نص فوق الخلفيات الملونة'));
  adv.append(advBox);
  g.append(adv);
  box.append(g);
}

// ───────────────────────── الخطوط ─────────────────────────
export const FONTS = [
  { name: 'Dubai', url: 'https://cdn.salla.network/fonts/dubai.css?v=2.0.5', family_name: 'Dubai' },
  { name: 'Cairo', url: 'https://fonts.googleapis.com/css2?family=Cairo:wght@300;400;500;700', family_name: 'Cairo' },
  { name: 'Tajawal', url: 'https://fonts.googleapis.com/css2?family=Tajawal:wght@300;400;500;700', family_name: 'Tajawal' },
  { name: 'Almarai', url: 'https://fonts.googleapis.com/css2?family=Almarai:wght@300;400;700', family_name: 'Almarai' },
  { name: 'IBM Plex Sans Arabic', url: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@300;400;500;700', family_name: 'IBM Plex Sans Arabic' },
  { name: 'Noto Kufi Arabic', url: 'https://fonts.googleapis.com/css2?family=Noto+Kufi+Arabic:wght@300;400;500;700', family_name: 'Noto Kufi Arabic' },
  { name: 'Readex Pro', url: 'https://fonts.googleapis.com/css2?family=Readex+Pro:wght@300;400;500;700', family_name: 'Readex Pro' },
  { name: 'El Messiri', url: 'https://fonts.googleapis.com/css2?family=El+Messiri:wght@400;500;700', family_name: 'El Messiri' },
];
const loadedFonts = new Set();
function ensureFontCss(url) {
  if (!url || loadedFonts.has(url)) return;
  loadedFonts.add(url);
  document.head.append(h('link', { rel: 'stylesheet', href: url }));
}
function renderFonts() {
  const box = $('#design-fonts');
  box.replaceChildren();
  const store = ED.storeTheme?.font || null;
  const cur = ED.state.font || null;
  const g = h('div', { class: 'setting-group' });
  g.append(h('div', { class: 'setting-group__title' }, h('i', { class: 'sicon-format-text' }), ' الخطوط'));
  const sel = h('select', { class: 't-select', onchange: () => {
    const v = sel.value;
    if (!v) commit((s) => { s.font = null; }, { render: ['design'] });
    else { const f = FONTS.find((x) => x.name === v); if (f) commit((s) => { s.font = { ...f }; }, { render: ['design'] }); }
  } }, h('option', { value: '' }, `خط المتجر (${store?.name || 'افتراضي'})`), FONTS.map((f) => h('option', { value: f.name, selected: cur?.name === f.name }, f.name)));
  g.append(labelRow(h('div', { class: 'setting-row' + (cur ? ' setting-row--ovr' : ''), style: { flexWrap: 'wrap' } }, h('div', { class: 'setting-row__label' }, 'خط المتجر', h('small', {}, 'theme.font — المحرك يحقن ملف الخط ويضبط --font-main')), h('div', { style: { width: '100%' } }, sel))));
  const custom = h('input', { class: 't-input t-input--narrow', dir: 'ltr', placeholder: 'Readex Pro', style: { width: '100%' } });
  custom.value = cur && !FONTS.some((f) => f.name === cur.name) ? cur.name : '';
  custom.oninput = debounce(() => {
    const name = custom.value.trim();
    if (!name) return;
    commit((s) => { s.font = { name, family_name: name, url: `https://fonts.googleapis.com/css2?family=${name.replace(/\s+/g, '+')}:wght@400;500;700&display=swap` }; }, { key: 'font:custom' });
    renderFontPreview();
  }, 600);
  g.append(labelRow(h('div', { class: 'setting-row', style: { flexWrap: 'wrap' } }, h('div', { class: 'setting-row__label' }, 'اسم خط مخصص', h('small', {}, 'من Google Fonts — مثال: Readex Pro أو El Messiri')), h('div', { style: { width: '100%' } }, custom))));
  g.append(h('div', { class: 'font-preview', id: 'font-preview' }));
  box.append(g);
  renderFontPreview();
}
function renderFontPreview() {
  const box = $('#font-preview');
  if (!box) return;
  const f = ED.state.font || ED.storeTheme?.font || {};
  const fam = f.family_name || f.name || 'Dubai';
  ensureFontCss(f.url);
  const name = tr(ED.theme?.name, 'ar') || 'نص تجريبي';
  box.innerHTML = `<div class="fp-sample" style="font-family:'${esc(fam)}',sans-serif">${esc(name)} — معاينة الخط ١٢٣</div><div class="fp-sub">الخط الحالي: ${esc(fam)}</div>`;
}

renderers.design = () => { renderBranding(); renderColors(); renderFonts(); renderSettings(); };
