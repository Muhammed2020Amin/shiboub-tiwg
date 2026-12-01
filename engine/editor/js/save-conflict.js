// Read-only side-by-side snapshots. Resolving a conflict is always explicit;
// closing or pressing Escape never changes the working copy or its base revision.
import { ED, api, h, toast, discard } from './core.js';
import { confirmDialog } from './dialogs.js';

let reviewing = false;
export async function reviewSaveConflict() {
  if (reviewing) return;
  reviewing = true;
  const storeId = ED.storeId;
  let displayed = false;
  try {
    const latest = await api('/api-editor/state');
    if (storeId !== ED.storeId || latest.store_id !== storeId) return;
    const opener = document.activeElement;
    const dialog = h('dialog', { class: 'ed-confirm', 'aria-labelledby': 'save-conflict-title' });
    dialog.style.cssText = 'width:min(1100px,95vw);max-width:95vw';
    const close = h('button', { type: 'button', class: 'btn btn--sm', onclick: () => dialog.close() }, 'إغلاق والاحتفاظ بمسودتي');
    const columns = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: '12px' } });
    for (const [label, state] of [
      ['آخر محفوظ حمّله المحرر', ED.saved],
      [`المحفوظ الحالي — مراجعة ${latest.revision}`, latest.saved],
      ['نسخة العمل المحلية عند فتح المقارنة', ED.state],
    ]) {
      const area = h('textarea', { readOnly: true, dir: 'ltr', 'aria-label': label });
      area.value = JSON.stringify(state, null, 2);
      area.style.cssText = 'width:100%;height:45vh;font:12px monospace;resize:vertical';
      columns.append(h('label', {}, label, area));
    }
    const reload = h('button', { type: 'button', class: 'btn btn--sm btn--danger', onclick: async () => {
      if (ED.storeId !== storeId) { dialog.close(); return; }
      // Close first: do not stack an existing native modal beneath the confirmation.
      dialog.close();
      if (!(await confirmDialog('ستُلغى نسخة العمل الحالية ويُحمّل أحدث محفوظ. صدّر مسودتك أولًا إن أردت الاحتفاظ بها.', {
        title: 'تحميل المحفوظ بدل المسودة؟', confirmLabel: 'إلغاء المسودة وتحميل الأحدث', danger: true,
      }))) return;
      if (ED.storeId === storeId) await discard();
    } }, 'إلغاء المسودة وتحميل الأحدث');
    dialog.append(h('div', { class: 'ed-confirm__form' },
      h('h2', { id: 'save-conflict-title' }, 'تعارض الحفظ — مقارنة النسخ'),
      h('p', {}, 'لم تُدمج النسخ ولم تُستبدل مسودتك. يمكنك إغلاق المقارنة وتصدير نسخة العمل من قائمة المحرر، ثم تحميل المحفوظ الأحدث وإعادة تطبيق التغييرات المطلوبة. المقارنة لقطة عند الفتح وليست تحديثًا حيًا.'),
      columns, h('div', { class: 'ed-confirm__actions' }, close, reload)));
    dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
    dialog.addEventListener('close', () => { reviewing = false; dialog.remove(); if (opener?.isConnected) opener.focus(); }, { once: true });
    document.body.append(dialog); dialog.showModal(); displayed = true; close.focus();
  } catch (error) {
    toast('تعذرت مقارنة النسخ: ' + error.message, 'error');
  } finally { if (!displayed) reviewing = false; }
}
