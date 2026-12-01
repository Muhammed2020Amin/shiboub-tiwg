// Publication diagnostics only: inspect stored values without serializing them
// (JSON escaping used to hide CSS/JS URLs and scoped upload paths).
// This is not a sanitizer, a resource existence check, or a JavaScript evaluator.
const UPLOAD = /\/__studio\/uploads\/[^\s"'`<>(){}\\]+/g;
const URL_REFERENCE = /(?:https?:)?\/\/[^\s"'`<>(){}\\]+/gi;
const loopback = (host) => host === 'localhost' || host.endsWith('.localhost')
  || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);

export function localAssetReferences(value) {
  const found = new Set(), seen = new Set(), pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      for (const match of item.matchAll(UPLOAD)) found.add(match[0]);
      for (const match of item.matchAll(URL_REFERENCE)) {
        try {
          const url = new URL(match[0], 'https://studio-reference.invalid');
          if (loopback(url.hostname)) found.add(match[0]);
        } catch { /* Not a URL; do not evaluate code or guess its destination. */ }
      }
    } else if (item && typeof item === 'object' && !seen.has(item)) {
      seen.add(item);
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return [...found].sort();
}
