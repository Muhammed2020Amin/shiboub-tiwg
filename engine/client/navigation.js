// Studio only: third-party store snippets can add links after SSR. Normalize only the
// selected storefront's anchors, sharing exactly the same URL policy as the API bridge.
import { localizeStorefrontLink } from './storefront-url.js';

export function installStudioNavigation({ target = window, getIdentity }) {
  const doc = target.document;
  const selector = 'a[href], area[href]';
  const rewrite = (anchor) => {
    const identity = getIdentity();
    if (!identity || anchor.hasAttribute('download')) return;
    const href = anchor.getAttribute('href');
    if (typeof href !== 'string') return;
    const local = localizeStorefrontLink(href, identity);
    if (local !== href) anchor.setAttribute('href', local);
  };
  const scan = (node) => {
    if (node.matches?.(selector)) rewrite(node);
    node.querySelectorAll?.(selector).forEach(rewrite);
  };
  const refresh = () => scan(doc);
  const observer = new target.MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') rewrite(record.target);
      else for (const node of record.addedNodes) scan(node);
    }
  });
  observer.observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
  // Also cover links inserted and immediately clicked in the same JavaScript task.
  const click = (event) => {
    const anchor = event.target?.closest?.(selector);
    if (anchor) rewrite(anchor);
  };
  doc.addEventListener('click', click, true);
  doc.addEventListener('auxclick', click, true);
  target.addEventListener('twilight::initiated', refresh);
  refresh();
  return () => {
    observer.disconnect();
    doc.removeEventListener('click', click, true);
    doc.removeEventListener('auxclick', click, true);
    target.removeEventListener('twilight::initiated', refresh);
  };
}
