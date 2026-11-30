// Shared route contracts, never sample/store IDs. Canonical numeric routes avoid trusting catalog URLs.
export const previewEntityId = (value) => /^\d+$/.test(String(value ?? '')) && Number(value) > 0 ? String(value) : null;
export const catalogPreviewId = (type, row) => previewEntityId(type === 'category' ? row?.id_ ?? row?.id : row?.id);
export function entityPreviewPath(type, value) {
  const id = previewEntityId(value);
  if (!id) return null;
  switch (type) {
    case 'product': return `/x/p${id}`;
    case 'category': return `/x/c${id}`;
    case 'brand': return `/brands/${id}`;
    case 'article': return `/blog/-/a-${id}`;
    case 'author': return `/blog/author/${id}`;
    case 'page': return `/x/page-${id}`;
    default: return null; // Orders require explicit authorized context, not a fabricated ID.
  }
}
