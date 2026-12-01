// Standalone first-run page. No theme, Store API, sync or customer writes before selection.
const form = document.querySelector('#setup-form');
const input = document.querySelector('#setup-store');
const mode = document.querySelector('#setup-mode');
const button = document.querySelector('#setup-submit');
const error = document.querySelector('#setup-error');
let saving = false;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (saving) return;
  const storeId = input.value.trim();
  if (!/^\d{1,20}$/.test(storeId) || !/[1-9]/.test(storeId)) {
    error.textContent = 'أدخل معرّف متجر موجبًا من 1 إلى 20 خانة.'; input.focus(); return;
  }
  saving = true; button.disabled = true; error.textContent = '';
  try {
    // A second tab may already have completed setup. Never silently overwrite its choice.
    const statusResponse = await fetch('/api-studio/status', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const status = await statusResponse.json();
    if (!statusResponse.ok) throw new Error(status.error || 'تعذر قراءة إعدادات الاستوديو');
    if (status.store_id) { location.replace('/editor'); return; }
    const response = await fetch('/api-studio/mode', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ store_id: storeId, mode: mode.value, initial_setup: true }), signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    location.replace('/editor');
  } catch (err) {
    error.textContent = 'تعذر حفظ الإعداد: ' + err.message;
    saving = false; button.disabled = false;
  }
});
