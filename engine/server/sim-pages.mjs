import { routeLocale, FALLBACK_LOCALE } from '../client/locales.js';
// صفحات المحاكاة التي تحل محل خدمات سلة الخارجية — الوضع المحلي (mock) فقط:
//   /__studio/accounts  ← بديل accounts.salla.com داخل iframe نافذة الدخول (salla-login-modal):
//                         نفس بروتوكول postMessage (iframe::ready/height/authenticated، init).
//   /__studio/checkout  ← بديل صفحة الدفع: ملخص السلة + عنوان + طريقة دفع ← طلب محلي ← صفحة الشكر.
import { identityOf, cartForRequest, placeOrder, OTP_CODE, COUPONS } from './store-api/simulation.mjs';
import { publicOrigin } from './ssr-runtime.mjs';
import { loadStudioConfig } from './config.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const formatSimulationMoney = (n, lang, currency) => currency
  ? new Intl.NumberFormat(lang || FALLBACK_LOCALE, { style: 'currency', currency }).format(Number(n || 0))
  : `${Number(n || 0).toLocaleString(lang === 'en' ? 'en-US' : 'ar')} ${lang === 'en' ? '(currency unavailable)' : '(العملة غير متاحة)'}`;

/** الصفحات تُفتح بالتنقل (لا Authorization) — نقرأ JWT من كوكي token كما يفعل المحرك في SSR. */
function withCookieToken(req) {
  if (req.headers.authorization) return req;
  const m = /(?:^|;\s*)token=([^;]+)/.exec(req.headers.cookie || '');
  return m ? { headers: { ...req.headers, authorization: `Bearer ${decodeURIComponent(m[1])}` } } : req;
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw Object.assign(new Error('payload too large'), { statusCode: 413 });
    chunks.push(c);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || host === req.headers['x-forwarded-host'];
  } catch {
    return false;
  }
}

const BASE_CSS = `
*{box-sizing:border-box}body{margin:0;font:14px/1.6 system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;color:#1d2939;background:#fff}
h1{font-size:18px;margin:0 0 4px}p{margin:0 0 12px;color:#667085}
label{display:block;font-weight:600;margin:10px 0 4px}
input,select{width:100%;border:1px solid #d0d5dd;border-radius:10px;padding:10px 12px;font:inherit;background:#fff}
input:focus{outline:2px solid #ccfbf1;border-color:#0d9488}
button{width:100%;margin-top:14px;border:0;border-radius:10px;padding:11px;font:inherit;font-weight:700;background:#0d9488;color:#fff;cursor:pointer}
button.link{background:none;color:#0d9488;margin-top:8px;padding:4px;font-weight:500}
button:disabled{opacity:.6;cursor:default}
.row{display:flex;gap:8px}.row>*{flex:1}
.err{background:#fef3f2;color:#b42318;border-radius:10px;padding:8px 10px;margin:10px 0;display:none}
.hint{background:#f0fdfa;color:#0f766e;border:1px dashed #5eead4;border-radius:10px;padding:8px 10px;font-size:12.5px;margin-top:10px}
.tabs{display:flex;gap:6px;margin:12px 0}.tabs button{margin:0;background:#f2f4f7;color:#344054}.tabs button.on{background:#0d9488;color:#fff}
`;

// ───────────────────────── صفحة الحسابات (iframe الدخول) ─────────────────────────
function accountsPage(storeId) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>تسجيل الدخول — محاكاة</title><style>${BASE_CSS}body{padding:22px}</style></head><body>
<div id="app"></div>
<script>
const STORE_ID=${JSON.stringify(storeId)};
const OTP=${JSON.stringify(OTP_CODE)};
const T={ar:{title:'تسجيل الدخول',sub:'محاكاة محلية للاستوديو — لا يُرسل شيء إلى سلة.',mobile:'الجوال',email:'البريد',phone:'رقم الجوال',mail:'البريد الإلكتروني',send:'إرسال رمز التحقق',code:'رمز التحقق',verify:'تحقق',back:'تغيير',hint:'رمز المحاكاة: ',newTitle:'حساب جديد',newSub:'أكمل بياناتك لإنشاء حساب المحاكاة',first:'الاسم الأول',last:'اسم العائلة',create:'إنشاء الحساب',done:'تم تسجيل الدخول ✓',standalone:'هذه الصفحة تعمل داخل نافذة الدخول في المتجر.'},
en:{title:'Sign in',sub:'Local studio simulation — nothing is sent to Salla.',mobile:'Mobile',email:'Email',phone:'Mobile number',mail:'Email address',send:'Send code',code:'Verification code',verify:'Verify',back:'Change',hint:'Simulation code: ',newTitle:'New account',newSub:'Complete your details to create a simulated account',first:'First name',last:'Last name',create:'Create account',done:'Signed in ✓',standalone:'This page runs inside the store login modal.'}};
const S={vals:{},lang:'ar',api:location.origin+'/store/v1',type:'mobile',step:'start',phone:'',email:'',busy:false,err:''};
const t=k=>T[S.lang][k]||k;
const inFrame=window.parent!==window;
function post(type,message){ if(inFrame) parent.postMessage({source:'login',type:'iframe::'+type,message},'*'); }
function height(){ post('height',{height:Math.ceil(document.documentElement.scrollHeight)+4}); }
async function api(path,body){
  const r=await fetch(S.api+'/'+path,{method:'POST',credentials:'include',headers:{'x-studio-store':STORE_ID,'content-type':'application/json','accept-language':S.lang,'lang':S.lang},body:JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error((j&&j.error&&j.error.message)||('HTTP '+r.status));
  return j;
}
const ident=()=>S.type==='mobile'?{phone:S.phone,country_code:'SA',country_key:'+966'}:{email:S.email};
async function run(fn){ S.busy=true;S.err='';render(); try{await fn()}catch(e){S.err=e.message} S.busy=false;render(); }
function render(){
  document.documentElement.lang=S.lang;document.documentElement.dir=S.lang==='en'?'ltr':'rtl';
  const app=document.getElementById('app');let h='';
  if(S.step==='start'){
    h='<h1>'+t('title')+'</h1><p>'+t('sub')+'</p><div class="tabs"><button data-type="mobile" class="'+(S.type==='mobile'?'on':'')+'">'+t('mobile')+'</button><button data-type="email" class="'+(S.type==='email'?'on':'')+'">'+t('email')+'</button></div>'+
      (S.type==='mobile'?'<label>'+t('phone')+'</label><div class="row" dir="ltr"><input value="+966" disabled style="flex:0 0 84px"><input id="phone" inputmode="tel" placeholder="5XXXXXXXX" value="'+S.phone+'"></div>':'<label>'+t('mail')+'</label><input id="email" type="email" dir="ltr" value="'+S.email+'">')+
      '<div class="err" id="err"></div><button id="go">'+t('send')+'</button>';
  } else if(S.step==='code'){
    h='<h1>'+t('code')+'</h1><p dir="ltr" style="text-align:start">'+(S.type==='mobile'?'+966 '+S.phone:S.email)+' <button class="link" id="back" style="width:auto">'+t('back')+'</button></p><input id="code" inputmode="numeric" maxlength="6" dir="ltr" autocomplete="one-time-code"><div class="hint">'+t('hint')+'<b>'+OTP+'</b></div><div class="err" id="err"></div><button id="go">'+t('verify')+'</button>';
  } else if(S.step==='register'){
    h='<h1>'+t('newTitle')+'</h1><p>'+t('newSub')+'</p><div class="row"><div><label>'+t('first')+'</label><input id="first"></div><div><label>'+t('last')+'</label><input id="last"></div></div>'+(S.type==='mobile'?'<label>'+t('mail')+'</label><input id="email" type="email" dir="ltr">':'')+'<div class="err" id="err"></div><button id="go">'+t('create')+'</button>';
  } else h='<h1>'+t('done')+'</h1>';
  if(!inFrame) h+='<div class="hint">'+t('standalone')+'</div>';
  app.innerHTML=h;
  const err=document.getElementById('err'); if(err&&S.err){err.textContent=S.err;err.style.display='block'}
  const go=document.getElementById('go'); if(go){go.disabled=S.busy;go.onclick=submit}
  app.querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>{S.type=b.dataset.type;S.err='';render()});
  const back=document.getElementById('back'); if(back) back.onclick=()=>{S.step='start';S.err='';render()};
  app.querySelectorAll('input').forEach(i=>{ i.onkeydown=e=>{if(e.key==='Enter')submit()}; if(i.id&&S.vals) i.oninput=()=>{S.vals[i.id]=i.value}; if(i.id&&S.vals[i.id]!=null&&!i.disabled) i.value=S.vals[i.id]; });
  const first=app.querySelector('input:not([disabled])'); if(first&&!(document.activeElement&&document.activeElement.tagName==='INPUT')) first.focus();
  height();
}
function submit(){
  const v=id=>(document.getElementById(id)||{}).value||'';
  if(S.step==='start') return run(async()=>{ if(S.type==='mobile')S.phone=v('phone').trim(); else S.email=v('email').trim(); await api('auth/'+S.type+'/send_verification',ident()); S.step='code'; });
  if(S.step==='code') return run(async()=>{ S.code=v('code').trim(); const r=await api('auth/'+S.type+'/verify',{...ident(),code:S.code}); if(r.data&&r.data.case==='authenticated'){S.step='done';post('authenticated',r)} else S.step='register'; });
  if(S.step==='register') return run(async()=>{ const body={...ident(),code:S.code,first_name:v('first'),last_name:v('last')}; if(S.type==='mobile'&&v('email'))body.email=v('email'); const r=await api('auth/register',body); S.step='done'; post('authenticated',r); });
}
window.addEventListener('message',e=>{ if(e.source!==parent||!e.data||e.data.source!=='login')return; const d=e.data;
  if(d.type==='init'&&d.data){ const lang=d.data.lang==='en'?'en':'ar'; if(d.data.apiUrl) S.api=String(d.data.apiUrl).replace(/\\/+$/,''); if(lang!==S.lang){S.lang=lang;render();} } });
new ResizeObserver(height).observe(document.body);
render(); post('ready',{});
</script></body></html>`;
}

// ───────────────────────── صفحة الدفع ─────────────────────────
function checkoutPage({ lang, cart, account, error, storeId, form = {} }) {
  const en = lang !== 'ar';
  const money = (value) => esc(formatSimulationMoney(value, lang, cart?.currency));
  const pricing = cart?.pricing;
  const incomplete = pricing && !pricing.complete;
  const taxLabel = pricing?.tax.status === 'unavailable' ? (en ? 'Tax unavailable' : 'الضريبة غير متاحة')
    : pricing?.tax_rate_percent === 0 ? (en ? 'No tax configured' : 'الضريبة المضبوطة صفر')
    : pricing?.prices_include_tax === true ? (en ? 'Includes tax' : 'يشمل الضريبة') : (en ? 'Tax shown separately' : 'الضريبة محسوبة على حدة');
  const L = en
    ? { title: 'Checkout (simulation)', sub: 'Local studio checkout — no payment, nothing is sent to Salla.', items: 'Items', subtotal: 'Subtotal', discount: 'Discount', shipping: 'Shipping', free: 'Free', total: 'Total', address: 'Shipping address', city: 'City', street: 'Address', pay: 'Payment method', cod: 'Cash on delivery', bank: 'Bank transfer', card: 'Card (simulated)', place: 'Place order', back: 'Back to cart', empty: 'Your cart is empty.', login: 'Sign in from the store first to check out.' }
    : { title: 'إتمام الطلب (محاكاة)', sub: 'دفع محلي للاستوديو — لا دفع حقيقي ولا يُرسل شيء إلى سلة.', items: 'المنتجات', subtotal: 'المجموع الفرعي', discount: 'الخصم', shipping: 'الشحن', free: 'مجاني', total: 'الإجمالي', address: 'عنوان الشحن', city: 'المدينة', street: 'العنوان', pay: 'طريقة الدفع', cod: 'الدفع عند الاستلام', bank: 'تحويل بنكي', card: 'بطاقة (محاكاة)', place: 'تأكيد الطلب', back: 'العودة للسلة', empty: 'السلة فارغة.', login: 'سجّل الدخول من المتجر أولًا لإتمام الطلب.' };
  const body = !account
    ? `<p>${L.login}</p>`
    : !cart?.items?.length
      ? `<p>${L.empty}</p>`
      : `
  <div class="card"><h2>${L.items}</h2>
    ${cart.items.map((i) => `<div class="line"><img src="${esc(i.product_image)}" alt=""><div class="grow"><b>${esc(i.product_name)}</b><small>× ${i.quantity}</small></div><span>${money(i.total)}</span></div>`).join('')}
    <div class="sum"><span>${L.subtotal}</span><span>${money(cart.sub_total)}</span></div>
    ${cart.discount ? `<div class="sum"><span>${L.discount} (${esc(cart.coupon)})</span><span>− ${money(cart.discount)}</span></div>` : ''}
    <div class="sum"><span>${L.shipping}</span><span>${pricing?.shipping.status === 'unavailable' ? (en ? 'Unavailable — not assumed free' : 'غير متاح — لا يُفترض أنه مجاني') : cart.real_shipping_cost ? money(cart.real_shipping_cost) : L.free}</span></div>
    <div class="sum total"><span>${incomplete ? (en ? 'Estimated total' : 'إجمالي تقديري') : L.total} <small>${taxLabel}</small></span><span>${money(cart.total)}</span></div>
    <div class="sum"><span>${en ? 'Tax amount' : 'مبلغ الضريبة'}</span><span>${pricing?.tax.status === 'unavailable' ? (en ? 'Unavailable' : 'غير متاح') : money(cart.tax_amount)}</span></div>
    ${incomplete ? `<div class="hint" role="status">${en ? 'Incomplete local estimate. Unknown tax or shipping charges are not included. Configure mock pricing in the editor; no payment is processed.' : 'تقدير محلي غير مكتمل؛ الرسوم المجهولة غير مضافة. أكمل إعدادات تسعير المحاكاة في المحرر. لا توجد دفعة مالية حقيقية.'}</div>` : ''}
  </div>
  <form method="post" class="card"><input type="hidden" name="store_id" value="${esc(storeId)}">
    <h2>${L.address}</h2>
    <div class="row"><div><label>${L.city}</label><input name="city" required value="${esc(form.city || '')}"></div>
    <div><label>${L.street}</label><input name="street" required value="${esc(form.street || '')}"></div></div>
    <h2 style="margin-top:16px">${L.pay}</h2>
    ${['cod', 'bank', 'card'].map((p, i) => `<label class="radio"><input type="radio" name="payment" value="${p}" ${(form.payment || 'cod') === p || (!form.payment && i === 0) ? 'checked' : ''}> ${L[p]}</label>`).join('')}
    <input type="hidden" name="cart" value="${esc(cart.id)}"><input type="hidden" name="lang" value="${lang}">
    ${incomplete ? `<label class="radio"><input type="checkbox" name="allow_estimate" value="1" required> ${en ? 'I accept an incomplete local simulated estimate, not an actual quote.' : 'أوافق على طلب محاكاة تقديري غير مكتمل، وليس عرض سعر فعليًا.'}</label>` : ''}
    <button type="submit" ${!cart.currency || pricing?.warnings.some((warning) => ['product_currency_mismatch', 'product_currency_unavailable'].includes(warning)) ? 'disabled' : ''}>${L.place} — ${money(cart.total)}</button>
  </form>`;
  return `<!doctype html><html lang="${en ? 'en' : 'ar'}" dir="${en ? 'ltr' : 'rtl'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${L.title}</title><style>${BASE_CSS}
body{background:#f4f5f7;padding:24px}main{max-width:620px;margin:0 auto}.card{background:#fff;border-radius:14px;padding:16px 18px;margin-top:14px;box-shadow:0 1px 3px rgba(16,24,40,.08)}
h2{font-size:15px;margin:0 0 8px}.line{display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px dashed #e4e7ec}.line img{width:46px;height:46px;border-radius:8px;object-fit:cover;background:#f2f4f7}
.grow{flex:1}.grow small{display:block;color:#667085}.sum{display:flex;justify-content:space-between;padding:5px 0}.total{font-weight:700;font-size:16px;border-top:1px solid #e4e7ec;margin-top:6px;padding-top:10px}
.total small{font-weight:400;color:#667085;font-size:12px}.radio{display:flex;gap:8px;align-items:center;font-weight:500}.radio input{width:auto}
.badge{display:inline-block;background:#fef0c7;color:#b54708;border-radius:99px;padding:1px 10px;font-size:12px}.err{display:block}a{color:#0d9488}</style></head>
<body><main><span class="badge">${en ? 'Simulation' : 'محاكاة'}</span><h1 style="margin-top:8px">${L.title}</h1><p>${L.sub}</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}${body}
<p style="margin-top:14px"><a href="/${lang}/cart">${L.back}</a></p></main></body></html>`;
}

/** يخدم صفحات المحاكاة؛ يعيد true إن خدم الطلب. */
export async function handleSimPages(req, res, url) {
  const config = loadStudioConfig();
  const accountRoute = /^\/__studio\/accounts(?:\/(\d{1,20}))?(?:\/(logout))?\/?$/.exec(url.pathname);
  const expected = accountRoute?.[1] || url.searchParams.get('_store');
  if (/^\/__studio\/(accounts|checkout)(\/|$)/.test(url.pathname) && expected && expected !== config.storeId) {
    res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('Store context changed; reload the editor'); return true;
  }
  // الوضع الحي لا يحاكي شيئًا: الدخول عبر accounts.salla.com والدفع في صفحة سلة الحقيقية.
  if (config.mode !== 'mock' && /^\/__studio\/(accounts|checkout)(\/|$)/.test(url.pathname)) {
    res.writeHead(410, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('Simulation pages are available in local (mock) mode only. Live mode uses Salla itself (accounts.salla.com, Salla checkout).');
    return true;
  }
  // salla.auth.logout() يُلحق iframe مخفيًا بـ ${login.url}/logout وينتظر iframe::logged-out.
  if (accountRoute && accountRoute[2] === 'logout') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>logout</title><script>
fetch('/store/v1/auth/logout',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-studio-store':${JSON.stringify(config.storeId)}},body:'{}'})
  .catch(()=>{}).finally(()=>{ if(parent!==window) parent.postMessage({source:'login',type:'iframe::logged-out',message:{}},'*'); });
</script>`);
    return true;
  }
  if (accountRoute && !accountRoute[2]) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(accountsPage(config.storeId));
    return true;
  }
  if (url.pathname !== '/__studio/checkout') return false;
  const lang = routeLocale(url.searchParams.get('lang')) || FALLBACK_LOCALE;
  const authReq = withCookieToken(req);
  if (req.method === 'POST') {
    if (!sameOrigin(req)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('cross-origin');
      return true;
    }
    const form = await readForm(req);
    if (form.store_id !== config.storeId || loadStudioConfig().storeId !== config.storeId || loadStudioConfig().mode !== 'mock') {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Store context changed; reload checkout'); return true;
    }
    const formLang = routeLocale(form.lang) || lang;
    try {
      const ident = identityOf(authReq, { create: false, storeId: config.storeId });
      const order = await placeOrder(ident, { address: { city: form.city, street: form.street }, payment: form.payment, lang: formLang, origin: publicOrigin(req), allowEstimate: form.allow_estimate === '1' });
      res.writeHead(303, { location: `/${formLang}/thankyou/${order.id}` });
      res.end();
    } catch (err) {
      const { ident, cart } = await cartForRequest(authReq, formLang, config.storeId);
      res.writeHead(err.statusCode && err.statusCode < 500 ? err.statusCode : 500, { 'content-type': 'text/html; charset=utf-8' });
      res.end(checkoutPage({ storeId: config.storeId, lang: formLang, cart, account: ident.account, error: err.message, form }));
    }
    return true;
  }
  const { ident, cart } = await cartForRequest(authReq, lang, config.storeId);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(checkoutPage({ storeId: config.storeId, lang, cart, account: ident.account }));
  return true;
}

export const SIM_COUPONS = Object.keys(COUPONS);
