import { useEffect, useState, type ScriptHTMLAttributes } from 'react';

// Only scripts emitted by the engine's SDK / scoped app-snippet components.
// No inline scripts, merchant customization, arbitrary DOM script activation,
// URL rewriting or eval. These nodes were mounted for the FIRST time by CSR
// after settings recovered; they were not parser-executed in the failed SSR.
export function recoveryScripts(document: Document): ScriptHTMLAttributes<HTMLScriptElement>[] {
  const seen = new Set<string>();
  return Array.from(document.querySelectorAll<HTMLScriptElement>(
    '#salla-sdk[src], #salla-ticketing-script[src], script[src][data-scope-id]'
  )).filter(script => {
    try {
      if (script.hasAttribute('async') || seen.has(script.src) || !['http:', 'https:'].includes(new URL(script.src).protocol)) return false;
      seen.add(script.src); return true;
    } catch { return false; }
  }).map(script => ({
    src: script.src,
    type: script.type || undefined,
    nonce: script.nonce || undefined,
    integrity: script.getAttribute('integrity') || undefined,
    crossOrigin: (script.crossOrigin || undefined) as 'anonymous' | 'use-credentials' | undefined,
    referrerPolicy: (script.getAttribute('referrerpolicy') || undefined) as ScriptHTMLAttributes<HTMLScriptElement>['referrerPolicy'],
    ...(script.hasAttribute('data-scope-id') ? { 'data-scope-id': script.getAttribute('data-scope-id')! } : {}),
    ...(script.hasAttribute('data-snippet-id') ? { 'data-snippet-id': script.getAttribute('data-snippet-id')! } : {}),
  }));
}

export function RecoveredScripts() {
  const [scripts, setScripts] = useState<ScriptHTMLAttributes<HTMLScriptElement>[]>([]);
  useEffect(() => { setScripts(recoveryScripts(document)); }, []);
  // React 19's supported async resource rendering executes scripts added after
  // hydration and de-duplicates by src, including StrictMode remounts. Do not
  // add onLoad/onError: those disable the resource's de-duplication behavior.
  return scripts.map(script => <script {...script} async key={script.src} />);
}
