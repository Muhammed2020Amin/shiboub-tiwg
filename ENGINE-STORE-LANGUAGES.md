# Store-derived languages and lossless editor links

## Completed in this batch

The editor no longer assumes every selected store supports only Arabic and English. This is a focused continuation of the dynamic-store audit, not a replacement of the official engine's routing/i18n providers.

### Data evidence and capability boundaries

Actual saved Salla settings return `data.languages` as a **keyed object**, for example `AR: { code, name, is_rtl, ... }`. The old editor accepted arrays only and therefore incorrectly fell back to `['ar', 'en']` even when real settings were present.

`engine/client/locales.js` now centralizes:

- Normalization of array/object language metadata, disabled flags, names and direction.
- The installed official engine's **39 supported route locales**. This is a service compatibility contract, not a merchant language list. A test compares it with `@salla.sa/twilight-theme-engine/i18n` so engine upgrades cannot silently diverge.
- Locale-prefix recognition and same-origin locale changes with query/hash preservation.
- Localized field-map resolution without replacing intentionally blank translations.

Unsupported store locales remain visible but disabled for preview, with an explicit message. They are not silently claimed to work in the engine. If metadata is unavailable, the editor shows the current route language with an unavailable-data explanation, not an invented two-language store configuration. Arabic remains the official engine's fallback only where no supported route language can be determined.

### Editor, state and API changes

- Preview language controls come from the selected store's `language_details`.
- Startup and store switches select an enabled supported locale before loading the preview. An already-valid selected locale is retained; otherwise the first supported locale from store metadata is used.
- Original store info/theme/menus requests carry captured `x-studio-store` and language headers. Returned identity is checked; late data from another store/language is ignored.
- Store info adds `store_id`, `identity`, `language_details` and `languages_available`; its existing `languages` field remains an array of codes.
- Menu state validation and normalization retain valid language keys beyond ar/en. Menu overlays use the actual request locale instead of folding everything except English into Arabic. Compatibility diagnostics inspect all stored menu languages.
- Multilingual field controls follow store metadata and show previously saved supported languages even if later disabled. Editing/clearing another translation does not discard or flatten the old map. Existing opaque unsupported-language entries are retained in the saved value.
- Entity cache keys now explicitly include store ID as well as kind/language; full pagination remains a separate item below.
- Page recognition, storefront identity discovery and the navigation bridge recognize all installed engine route locales. Service/media/cross-store URL exclusions remain intact.
- The small standalone mock checkout preserves the requested supported store route locale for cart links and thank-you redirects. Its own Studio-only UI text falls back to English for non-Arabic locales; this batch does not claim full translation of Studio's own checkout or Arabic editor chrome. Currency formatting uses the requested locale.
- The new shared browser module is explicitly allowlisted at `/__studio/client/locales.js`. No broad static filesystem route was introduced.

### Query/hash preservation and URL trust

Editor `localPath()` and language switching now retain the entire search string and fragment: product sources, search text, duplicate filters, encoded values, `intended_to`, and `#reviews` are not dropped. The requested route language changes; embedded destination values are deliberately not rewritten.

External links are localized only when they match the selected storefront identity. Another shop on a shared host, unrelated domains, protocol-relative external destinations, credentials and unsafe input are not converted into trusted editor paths. Developer store prefixes are removed using the existing route convention.

### Sync language selection

Default sync reads the selected store's language metadata instead of implicitly crawling ar+en. It crawls supported configured locales and reports unsupported ones in `unavailable`. `languages` and `languages_available` appear in progress metadata. If all reported languages are unsupported, sync fails explicitly. If no language metadata is available, use of the official fallback is marked by `languages_available: false` rather than claiming complete language coverage. Explicit internal language selection remains supported.

Only the language-selection part of synchronization changed here. Redirect following and precise partial/failure statuses are still pending and are **not** represented as completed.

## Validation

- **162/162 Node tests pass**, including 9 new locale tests: installed-engine contract parity, actual object metadata, unavailable/unsupported languages, RTL, lossless/safe links, field maps and explicit blanks, multilingual saved menus/overlays, captured-store requests, actual editor/JSDOM behavior and dynamic default sync locales.
- Disposable browser suite: **5 cases pass**, no page errors. Synthetic selected store A exposes French/Persian, B exposes English. Actual editor startup, controls, query/hash-preserving switches, separate draft menu overlays, A/B/A restoration and official storefront hydration in French and Persian (RTL) all pass.
- Existing disposable store-state regression passes: stale-tab writes rejected with 409, both drafts restored, reload recovery passes, saved states unchanged, no page errors or Salla customer writes.
- Read-only real live-editor smoke passes for the original selected store: actual Arabic/English metadata appears, no page errors/customer writes, and the saved state hash is unchanged. Its storefront iframe was intentionally skipped; this was not a full live-storefront/multi-tab rerun.
- Syntax checks, Python compilation and diff whitespace checks pass.
- Original user simulation files remain byte-identical. Browser writes were limited to a disposable copy and local drafts; no real sync or customer mutation was run for this validation.

Browser test (requires owned synthetic fixtures for at least two supported languages on A, a different language set on B):

```sh
python3 engine/scripts/store-locales-check.py \
  --base-url http://localhost:5182 \
  --other-store-id <second-test-store-id> \
  --disposable-studio
```

The script temporarily switches the disposable selected store and creates a draft; it restores the initial selected store and mock mode. It is not a production/read-only diagnostic.

## Still pending in the fixed-value audit

1. **Completed in the subsequent catalog batch:** entity-picker pagination follows `cursor.next` with strict fixture/context safety. See `ENGINE-CATALOG-PAGINATION.md` for behavior, limits and validation.
2. Safe bounded sync redirect handling, HTTP status classification and honest partial/failure reporting.
3. First-run/default-store presentation and configuration policy. The pre-existing demo bootstrap default has not been removed or claimed to be user-configured by this batch.
4. Screenshot tooling: remaining fixed product/category/brand/article IDs, counts and sample assumptions. The standalone screenshot/customer flow also needs the newer explicit estimate-consent semantics.

These are separate follow-up batches to preserve the requested stepwise review. The work here does not imply that all remaining audit items are finished.
