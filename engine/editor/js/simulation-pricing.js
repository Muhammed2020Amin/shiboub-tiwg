// Explicit local pricing assumptions, not Salla store settings or an upstream shipping quote.
import { h, ED, api, toast, rerender, frame } from './core.js';

export function pricingControls(profile, storeId) {
  const box = h('form', { id: 'sim-pricing-form', class: 'sim-pricing' });
  const fields = [
    ['currency', 'عملة الأسعار (ISO)', 'text'],
    ['tax_rate_percent', 'نسبة الضريبة % — اكتب 0 للإعفاء', 'number'],
    ['prices_include_tax', 'هل الأسعار تشمل الضريبة؟', 'boolean'],
    ['shipping_taxable', 'هل تُطبق الضريبة على أجرة الشحن؟', 'boolean'],
    ['shipping_cost', 'أجرة شحن ثابتة للمحاكاة فقط', 'number'],
    ['free_shipping_min', 'حد الشحن المجاني بعد الخصم — فارغ: لا حد مفترض', 'number'],
  ];
  box.append(h('h4', {}, 'تسعير المحاكاة لهذا المتجر'),
    h('p', { class: 'epanel__hint' }, 'تُستخدم بيانات المتجر المحفوظة حيث تتوفر. الفارغ يعيد القيمة التلقائية أو «غير متاح»، ولا يعني صفرًا. هذه افتراضات اختبار محلية؛ لا تغير متجر سلة ولا أسعار المنتجات ولا تنفذ تحويل عملات.'));
  const inputs = {};
  for (const [key, label, type] of fields) {
    const input = type === 'boolean'
      ? h('select', { class: 't-input', id: `sim-pricing-${key}` }, h('option', { value: '' }, 'تلقائي / غير متاح'), h('option', { value: 'true' }, 'نعم'), h('option', { value: 'false' }, 'لا'))
      : h('input', { type, class: 't-input', id: `sim-pricing-${key}`, ...(type === 'number' ? { min: 0, max: key === 'tax_rate_percent' ? 100 : 1e9, step: 'any' } : { pattern: '[A-Za-z]{3}', maxlength: 3 }) });
    const value = profile.overrides?.[key]; input.value = value == null ? '' : String(value);
    const current = profile[key] == null ? 'غير متاح' : String(profile[key]);
    if (type !== 'boolean') input.placeholder = current;
    inputs[key] = input;
    box.append(h('label', { for: input.id, style: { display: 'block', marginTop: '10px' } }, label), input,
      h('small', { class: 'epanel__hint' }, `الحالي: ${current} · المصدر: ${{ 'local-override': 'افتراض محلي صريح', 'store-fixture': 'بيانات المتجر المحفوظة', 'product-prices': 'عملة أسعار المنتجات', unavailable: 'غير متاح' }[profile.sources?.[key]] || 'غير متاح'}`));
  }
  const button = h('button', { class: 'btn btn--sm', type: 'submit', style: { marginTop: '12px' } }, 'حفظ افتراضات المحاكاة');
  box.append(button);
  box.onsubmit = async (event) => {
    event.preventDefault();
    if (ED.storeId !== storeId || !box.reportValidity()) return;
    const overrides = {};
    for (const [key, , type] of fields) {
      const raw = inputs[key].value.trim();
      if (raw !== '') overrides[key] = type === 'boolean' ? raw === 'true' : type === 'number' ? Number(raw) : raw.toUpperCase();
    }
    button.disabled = true;
    try {
      await api('/api-studio/sim/commerce', { method: 'POST', body: { overrides } });
      if (ED.storeId !== storeId) return;
      ED.sim = null; rerender('stats'); frame()?.contentWindow?.location.reload();
      toast('حُفظ تسعير المحاكاة محليًا لهذا المتجر فقط', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  };
  return box;
}
