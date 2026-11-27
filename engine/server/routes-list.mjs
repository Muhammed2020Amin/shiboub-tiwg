// قائمة مسارات الثيم المشتركة: فحص الزحف (scripts/crawl.mjs) والمزامنة الحية (live-sync.mjs).
// المسارات تستخدم معرّفات المتجر التجريبي (1510890315) — حدّثها إن تغيّر المتجر.
export function themeRoutes(L = 'ar') {
  return [
    ['home', `/${L}`],
    ['home-en', '/en'],
    ['product', `/${L}/${encodeURIComponent('كرسي-خشيي-حسب-الطلب-100')}/p677709975`],
    ['product-instock', `/${L}/x/p95914169`],
    ['product-options', `/${L}/x/p73203761`],
    ['category', `/${L}/${encodeURIComponent('اكسسورات')}/c1309167683`],
    ['cart', `/${L}/cart`],
    ['brands', `/${L}/brands`],
    ['brand', `/${L}/brands/1146128145`],
    ['brand-slug-redirect', `/${L}/x/brand-1146128145`],
    ['blog', `/${L}/blog`],
    ['blog-article', `/${L}/blog/-/a-1141563175`],
    ['blog-author', `/${L}/blog/author/830898378`],
    // صفحة تعريفية (pages/{id}) — بدونها لا تُسجَّل في المزامنة فتصبح 503 عند انقطاع سلة
    ['page', `/${L}/${encodeURIComponent('عن-المتجر')}/page-1061977328`],
    ['latest-products', `/${L}/latest-products`],
    ['most-sales', `/${L}/most-sales-products`],
    ['offers', `/${L}/offers`],
    ['products', `/${L}/products`],
    ['search', `/${L}/search?q=${encodeURIComponent('كرسي')}`],
    ['testimonials', `/${L}/testimonials`],
    ['reviews', `/${L}/reviews`],
    ['loyalty', `/${L}/loyalty`],
    ['account-orders(guest)', `/${L}/account/orders`],
    ['account-wishlist(guest)', `/${L}/account/wishlist`],
    ['thankyou(guest)', `/${L}/thankyou/123`],
    ['not-found', `/${L}/this-page-does-not-exist-xyz`],
  ];
}
