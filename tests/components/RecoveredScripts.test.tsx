import { StrictMode } from 'react';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RecoveredScripts, recoveryScripts } from '../../app/components/common/RecoveredScripts';

afterEach(() => { document.head.querySelectorAll('[data-recovery-fixture]').forEach(node => node.remove()); });
function fixture() {
  const doc = document.implementation.createHTMLDocument('fixture');
  doc.body.innerHTML = `<script id="salla-sdk" type="module" src="https://cdn.example/sdk.js" nonce="csp" integrity="sha384-example" crossorigin="anonymous"></script>
    <script src="https://cdn.example/app.js" data-scope-id="app-A" data-snippet-id="17" defer></script>
    <script src="https://cdn.example/other.js"></script><script>DO_NOT_EXECUTE()</script>`;
  return doc;
}
describe('scripts first mounted after initial-root recovery', () => {
  it('selects only engine SDK/scoped CDN scripts and preserves scope/security metadata', () => {
    const scripts = recoveryScripts(fixture());
    expect(scripts).toHaveLength(2);
    expect(scripts[0]).toMatchObject({ src: 'https://cdn.example/sdk.js', type: 'module', nonce: 'csp', integrity: 'sha384-example', crossOrigin: 'anonymous' });
    expect(scripts[1]).toMatchObject({ src: 'https://cdn.example/app.js', 'data-scope-id': 'app-A', 'data-snippet-id': '17' });
    expect(JSON.stringify(scripts)).not.toContain('other.js'); expect(JSON.stringify(scripts)).not.toContain('DO_NOT_EXECUTE');
  });
  it('rejects invalid/non-HTTP sources and ignores already-async or duplicate resources', () => {
    const doc = fixture();
    doc.body.insertAdjacentHTML('beforeend', `<script src="javascript:BAD()" data-scope-id="bad"></script><script src="http://[" data-scope-id="bad"></script><script src="https://cdn.example/app.js" data-scope-id="app-A"></script><script id="salla-ticketing-script" async src="https://cdn.example/already.js"></script>`);
    expect(recoveryScripts(doc)).toHaveLength(2);
  });
  it('opts into React async resource execution/de-duplication under StrictMode', async () => {
    const script = document.createElement('script'); script.id = 'salla-sdk'; script.src = 'https://cdn.example/recovered-sdk.js'; script.dataset.recoveryFixture = 'true';
    document.head.appendChild(script);
    const view = render(<StrictMode><RecoveredScripts /></StrictMode>);
    await waitFor(() => expect(document.querySelectorAll('script[async][src="https://cdn.example/recovered-sdk.js"]')).toHaveLength(1));
    view.rerender(<StrictMode><RecoveredScripts /></StrictMode>);
    expect(document.querySelectorAll('script[async][src="https://cdn.example/recovered-sdk.js"]')).toHaveLength(1);
    document.querySelectorAll('script[async][src="https://cdn.example/recovered-sdk.js"]').forEach(node => node.remove());
  });
});
