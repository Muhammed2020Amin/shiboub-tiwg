// إمكانية الوصول للحوارات (.compat-overlay[role=dialog][aria-modal=true]) — سلوك <dialog>.showModal() نفسه
// دون تغيير عقد DOM (تُفتح/تُغلق بإضافة/إزالة الصنف hidden كما هي):
//   • الخلفية (الشريط العلوي + منطقة التحرير + الحوارات الأدنى) تصبح inert ⇐ لا تركيز ولا نقر خارج الحوار.
//   • عند الفتح ينتقل التركيز إلى داخل الحوار (إن لم تنقله الوحدة نفسها، مثل حقل البحث في المعرض).
//   • عند الإغلاق يعود التركيز إلى العنصر الذي فتحه.
const SEL = '.compat-overlay[role="dialog"][aria-modal="true"]';
const FOCUSABLE = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
const stack = []; // [{ ov, ret }] بترتيب الفتح — الأخير هو الأعلى

const isOpen = (ov) => !ov.classList.contains('hidden') && !ov.classList.contains('sidebar-page');
const background = () => [document.querySelector('.topbar'), document.querySelector('.editor-layout')].filter(Boolean);

function focusInto(ov) {
  if (ov.contains(document.activeElement)) return;
  const first = [...ov.querySelectorAll(FOCUSABLE)].find((el) => el.getClientRects().length && !el.closest('[inert]'));
  (first || ov).focus({ preventScroll: true });
}

function sync() {
  const open = new Set([...document.querySelectorAll(SEL)].filter(isOpen));
  // أُغلقت — نجمع أهداف إعادة التركيز ونطبّقها بعد رفع inert عن الخلفية
  let restore = null;
  for (let i = stack.length - 1; i >= 0; i--) {
    const { ov, ret } = stack[i];
    if (open.has(ov)) continue;
    stack.splice(i, 1);
    ov.inert = false;
    const lost = !document.activeElement || document.activeElement === document.body || ov.contains(document.activeElement);
    if (lost && ret?.isConnected) restore = ret;
  }
  // فُتحت
  for (const ov of open) {
    if (stack.some((s) => s.ov === ov)) continue;
    stack.push({ ov, ret: document.activeElement });
    if (!ov.hasAttribute('tabindex')) ov.tabIndex = -1; // هدف تركيز احتياطي
    setTimeout(() => isOpen(ov) && stack.at(-1)?.ov === ov && focusInto(ov), 80); // بعد تركيز الوحدة الخاص (30–60ms)
  }
  const top = stack.at(-1)?.ov;
  for (const el of background()) el.inert = !!top;
  for (const { ov } of stack) ov.inert = ov !== top;
  if (restore && !restore.closest('[inert]')) restore.focus({ preventScroll: true });
}

export function wireDialogs() {
  const mo = new MutationObserver(sync);
  document.querySelectorAll(SEL).forEach((ov) => mo.observe(ov, { attributes: true, attributeFilter: ['class'] }));
  sync();
}

// ───────────────────────── حوار التأكيد (بديل confirm() الأصلي) ─────────────────────────
// confirm() يحجب الخيط الرئيسي، ولا يتبع سمة المحرر (فاتح/داكن) ولا اتجاهه، ولا يمكن تنسيقه.
// البديل: <dialog> أصلي + showModal() ⇐ طبقة علوية، خلفية خاملة، حصر التركيز وEscape مدمجة في المتصفح.
//   • role=alertdialog مع aria-labelledby/-describedby.
//   • للإجراءات الهدّامة يبدأ التركيز على «إلغاء» (الأقل ضررًا — WAI-ARIA APG)، وإلا على زر التأكيد.
//   • النقر على الخلفية أو Escape = إلغاء. يعيد Promise<boolean>، ويعود التركيز لعنصر الفتح.
let confirmEl = null;
function confirmShell() {
  if (confirmEl) return confirmEl;
  confirmEl = document.createElement('dialog');
  confirmEl.className = 'ed-confirm';
  confirmEl.setAttribute('role', 'alertdialog');
  confirmEl.setAttribute('aria-labelledby', 'ed-confirm-title');
  confirmEl.setAttribute('aria-describedby', 'ed-confirm-msg');
  confirmEl.innerHTML = `
    <form method="dialog" class="ed-confirm__form">
      <h2 id="ed-confirm-title" class="ed-confirm__title"><span class="ed-confirm__icon" aria-hidden="true"><i class="sicon-alert" aria-hidden="true"></i></span><span class="ed-confirm__text"></span></h2>
      <p id="ed-confirm-msg" class="ed-confirm__msg"></p>
      <div class="ed-confirm__actions">
        <button type="submit" value="cancel" class="btn btn--sm ed-confirm__cancel">إلغاء</button>
        <button type="submit" value="ok" class="btn btn--sm btn--primary ed-confirm__ok">تأكيد</button>
      </div>
    </form>`;
  // النقر على ::backdrop يصل للعنصر dialog نفسه (المحتوى داخل form)
  confirmEl.addEventListener('click', (e) => { if (e.target === confirmEl) confirmEl.close('cancel'); });
  // Escape هنا يخص الحوار وحده: نوقف انتشاره (بلا preventDefault فيبقى الإلغاء الأصلي) كي لا تلتقطه معالجات
  // document العامة فتغلق ما تحته أيضًا — صفحة الشريط الجانبي (محرر العنصر/الصفحات) أو نافذة API (استرجاع نسخة).
  confirmEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  document.body.append(confirmEl);
  return confirmEl;
}

/** @returns {Promise<boolean>} */
export function confirmDialog(message, { title = 'تأكيد الإجراء', confirmLabel = 'تأكيد', danger = false } = {}) {
  const d = confirmShell();
  if (d.open) d.close('cancel');
  d.classList.toggle('is-danger', danger);
  d.querySelector('.ed-confirm__text').textContent = title;
  d.querySelector('.ed-confirm__msg').textContent = message;
  const ok = d.querySelector('.ed-confirm__ok');
  ok.textContent = confirmLabel;
  ok.classList.toggle('btn--primary', !danger);
  ok.classList.toggle('btn--danger', danger);
  const opener = document.activeElement;
  d.returnValue = '';
  d.showModal();
  (danger ? d.querySelector('.ed-confirm__cancel') : ok).focus();
  return new Promise((resolve) => {
    d.addEventListener('close', () => {
      resolve(d.returnValue === 'ok');
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
    }, { once: true });
  });
}
