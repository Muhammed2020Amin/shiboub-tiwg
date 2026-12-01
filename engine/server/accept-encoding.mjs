// Negotiation for Studio's two encoders, not an HTTP header/body sanitizer.
// Absent/empty headers keep identity for backwards compatibility. An implicit
// identity is a fallback, while an explicit identity participates in weighting.
export function negotiateEncoding(header) {
  const qualities = new Map();
  for (const item of String(header ?? '').split(',')) {
    if (!item.trim()) continue;
    const [rawToken, ...parameters] = item.split(';');
    const token = rawToken.trim().toLowerCase();
    if (!/^(?:[!#$%&'*+.^_`|~\da-z-]+)$/.test(token)) continue;
    let quality = 1;
    if (parameters.length) {
      // Do not accept parseFloat('0garbage'), out-of-range or duplicate q values.
      const match = parameters.length === 1 && /^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/i.exec(parameters[0]);
      quality = match ? Number(match[1]) : 0;
    }
    // Repeated tokens have no useful preference ordering. Conservatively keep
    // their lowest quality so a repeated positive entry cannot undo q=0.
    qualities.set(token, Math.min(qualities.get(token) ?? 1, quality));
  }
  const qualityOf = (coding) => qualities.get(coding) ?? qualities.get('*') ?? 0;
  const candidates = ['br', 'gzip'].map((coding) => ({ coding, quality: qualityOf(coding) }));
  if (qualities.has('identity')) candidates.push({ coding: 'identity', quality: qualities.get('identity') });
  // Stable sort keeps our server preference br > gzip > explicit identity on ties.
  candidates.sort((a, b) => b.quality - a.quality);
  if (candidates[0].quality > 0) return candidates[0].coding;
  if (!qualities.has('identity') && qualities.get('*') !== 0) return 'identity';
  return null; // No supported representation is acceptable: eligible text gets 406.
}
