// Shared crawler route plan: public route contracts + samples discovered from the selected store.
// No sample catalog means entity routes are omitted, never replaced with demo IDs.
export function themeRoutes(lang = 'ar', catalog = { paths: {}, variants: {} }) {
  const paths = catalog.paths || {};
  const prefix = (p) => `/${lang}${p === '/' ? '' : p}`;
  const rows = [
    ['home', '/'], ['cart', '/cart'], ['brands', '/brands'], ['blog', '/blog'],
    ['products', '/products?source=latest'], ['latest-products', '/products?source=latest'],
    ['most-sales', '/products?source=sales'], ['offers', '/products?source=offers'],
    ['search', paths.search || '/search'], ['testimonials', '/testimonials'], ['reviews', '/reviews'],
    ['loyalty', '/loyalty'], ['account-orders(guest)', '/account/orders'], ['account-wishlist(guest)', '/account/wishlist'],
    ['not-found', '/this-page-does-not-exist-xyz'],
  ];
  for (const [key, name] of [['product', 'product'], ['category', 'category'], ['brand', 'brand'],
    ['article', 'blog-article'], ['author', 'blog-author'], ['page', 'page']]) {
    if (paths[key]) rows.push([name, paths[key]]);
  }
  for (const [name, route] of Object.entries(catalog.variants || {})) rows.push([name, route]);
  // Thank-you requires an explicitly authorized order; crawling must never guess one.
  return rows.map(([name, route]) => [name, prefix(route)]);
}

export function previewRoutePlan(catalogs) {
  const routes = [], seen = new Set(), skipped = [];
  for (const catalog of catalogs) {
    for (const [name, route] of themeRoutes(catalog.lang, catalog)) {
      if (seen.has(route)) continue;
      seen.add(route); routes.push([`${name}:${catalog.lang}`, route]);
    }
    for (const [type, reason] of Object.entries(catalog.reasons || {}))
      skipped.push({ type, lang: catalog.lang, reason });
  }
  return { routes, skipped };
}
