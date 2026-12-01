# Complete editor catalog pagination

## Scope

This batch fixes the editor's product/category/brand/blog-article/blog-category selection catalogs. Previously `loadEntities()` made a single request (products/articles used `per_page=30`) and exposed that first response as the whole searchable list. This is not a wholesale change to the official storefront's own pagination, nor a full-store export/sync crawler.

## Traversal and UI

`engine/client/catalog-pages.js` provides a pure shared traversal utility; `fields.js` uses it through the existing local Store API proxy.

- Follow the **actual recorded Salla `cursor.next` URL** until null/empty, rather than guessing the number of pages.
- Also support explicit `links.next`, and validated numeric `pagination.current_page` + `total_pages`/`last_page` (including `meta.pagination`). Do not infer numeric page counts from row counts.
- Retain encoded cursor values and query parameters exactly as supplied by the next link. Requests always go to the local proxy, not directly to a returned remote URL.
- Flatten category trees, retain canonical `id_` category IDs when present, and deduplicate by ID across pages. A duplicate's later representation replaces its earlier one without changing first-seen ordering.
- Unpaginated arrays/trees and explicit terminal pagination can legitimately finish. If an explicitly size-limited response is full but lacks next-page metadata, reject it as unverifiably complete instead of silently claiming the first page is the full catalog.
- Malformed row shapes/IDs, malformed pagination, missing later recordings, HTTP errors, loops and safety-limit breaches **reject the whole load**. Partial results are not installed or cached as a successful catalog.
- The picker displays page/item loading progress. Selection/apply remains blocked while loading or on error; the existing retry button restarts a failed traversal. Search covers the complete successfully loaded catalog. Rendering still uses the existing 100-card display batches; this is separate from network pagination.
- Informational pages continue to be discovered from store menus; no invented public `/pages` endpoint was added.

## URL and context safety

Only HTTPS `https://api.salla.dev` links for the **same exact `/store/v1/<catalog endpoint>`** are accepted. Protocol-relative URLs are accepted only for that same origin and endpoint after URL resolution. Another host/port, credentials, fragments, unsafe characters, or another endpoint (including customer/auth/detail endpoints) is rejected before fetching. Query-only and same-endpoint relative links are resolved against the current page. A next link cannot change the captured language.

Every page request pins `x-studio-store`, `lang` and `accept-language` to the starting editor context, plus the existing engine response-shape headers. Store/language checks run before and after each request. Cache invalidation increments a generation; an old result is rejected even if the user has returned to a similarly named context. Late failures remove their cache entry only if that entry is still the same promise, so they cannot evict a newer successful traversal.

Page requests have a 30-second browser timeout. Loop detection canonicalizes query-key order. Defensive ceilings are 1,000 pages and 100,000 unique items; hitting either produces an explicit error, never silent truncation. These are resource-safety limits, not merchant data defaults. Closing a picker invalidates its UI result token; a pending traversal may finish warming the context's cache, but cannot populate a closed/replaced picker. Changing the store/invalidation rejects its traversal.

## Fixture integrity

The existing preview mock intentionally permits approximate query/language fallbacks. That policy could replay page one for a missing page-two cursor, creating duplicates or a false complete result.

Editor catalog requests now carry `x-studio-catalog: 1`. For these requests only, fixture lookup requires:

- The same complete store/engine/currency/branch/version scope.
- The same language.
- The same normalized query, including cursor/page/filters/page size. A redundant `lang` query parameter can be omitted only when the recorded language already matches the requested language.
- No unscoped legacy fallback.

A missing recorded catalog page returns unavailable/404 rather than a different recorded page. Live public-read outage fallback uses the same strict catalog policy. Ordinary non-catalog preview fixture behavior is unchanged. The new marker is stripped by the existing upstream `x-studio-*` header exclusion and is not forwarded to Salla.

Consequently a mock editor with only old/partial/version-mismatched recordings can now show an explicit catalog error instead of an unreliable first-page list. This is intentional; obtain matching recordings or use live read mode when available. The implementation does not claim to reconstruct unrecorded data.

## Tests and validation

- **178/178 Node tests pass** (16 new pagination test cases).
- Tests cover multi-page cursor collection, encoded cursor preservation, deduplication, nested/category shapes, numeric metadata, malicious hosts/ports/credentials/paths/fragments, language changes, loop detection, page/item limits, full-page missing metadata, failed pages, stale context, strict fixture matching, pinned actual editor headers, cache reuse, retry, and the late-old-promise/new-cache race.
- Disposable browser test uses a real local synthetic **65-product / 3-page** fixture catalog. All **6 cases pass**, no page errors: item beyond first 30 selectable; cache reuse; page-two failure blocks partial selection and retry recovers; malicious next URL rejected; invalidated pending results rejected; missing page 404; saved theme state unchanged.
- Destructive/customer operations were not used. The browser test only opens the picker and intercepts selected read responses for failure/security scenarios; it never saves theme state or creates accounts/orders.
- Read-only real live-editor smoke passes: the editor and new shared catalog module load, no page errors/customer writes, saved state hash unchanged. The storefront iframe was skipped and the full live catalog was deliberately not requested; exhaustive traversal was verified with disposable fixtures, not claimed as a live merchant-catalog audit.
- Syntax checks, Python compilation and diff whitespace checks pass. Original saved user simulation files remain byte-identical.

Run only on a disposable mock Studio with exact owned scoped fixtures for all pages, including a synthetic 31–100-row catalog:

```sh
python3 engine/scripts/catalog-pages-check.py \
  --base-url http://localhost:5182 \
  --disposable-studio
```

This script deliberately intercepts selected requests to simulate an outage/malicious response and invalidates its in-memory catalog cache. It does not alter merchant data or persist selections. Larger catalogs are supported by the application but this browser fixture setup keeps all cards in one display batch for reproducible assertions.

## Remaining audit work

The locale and editor catalog-pagination items are complete. Remaining independent batches:

1. Safe bounded synchronization redirect handling and honest full/partial/failure classification.
2. First-run/default-store presentation and configuration policy.
3. Screenshot tooling's remaining fixed entity IDs and outdated sample/checkout assumptions.

The preview catalog used to choose one representative route remains intentionally a sampler; this batch does not turn synchronization into an exhaustive merchant-catalog crawler.
