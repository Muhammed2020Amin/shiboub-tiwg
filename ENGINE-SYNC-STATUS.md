# Store-pinned synchronization: redirects and honest outcomes

Synchronization is **representative SSR route sampling**, not a complete export of every product, order, or customer. Editor catalog pagination is a separate feature; see `ENGINE-CATALOG-PAGINATION.md`.

## Redirect boundary

`engine/server/sync-crawl.mjs` follows 301/302/303/307/308 manually. Both the initial route and every redirect must resolve to the configured internal origin or the fixed synthetic preview alias. The alias is mapped back to the internal origin before issuing a request. External merchant URLs, other ports, credentials, malformed URLs, management/API/asset routes, language changes and traversal-like encoded paths are rejected. The sync token is never sent to an external redirect target.

Each route has a single 60-second deadline across redirects and body consumption, at most five redirects, loop detection (ignoring fragments and query ordering), and an 8 MiB final-body limit. Ordinary successful pages require a nonempty HTML response. Redirect chains and final paths are retained in results.

Only two planned exceptional outcomes are accepted:

- The explicitly named `not-found:<locale>` sample must return 404 (a soft 200 is not proof of correct behavior).
- Guest account samples may redirect to the same-language home/login entry only when `intended_to` points back to the requested account route. Other account errors/redirects and unexpected product/category-to-home redirects fail.

## States and counts

- `running / preparing`: resets old counters and reason immediately, probes the selected store, verifies store identity and discovers its languages/sample routes.
- `running / crawling`: captures store ID, source mode and a unique sync token; checks context before/after requests. Existing start/config/restore locks remain.
- `done`: a useful run finished with no recorded error or coverage warning. This means the **planned representative sample**, not the entire merchant catalog.
- `partial`: useful work exists, but discovery, SSR or Store API requests failed, languages could not be fully covered, or no new Store API responses were recorded.
- `failed`: no useful outcome, upstream interruption, changed store/mode, preparation error, or fixture reload failure. Data saved before failure remains; it is not silently rolled back.
- Persisted `running` status on process restart continues to become `interrupted`.

Progress exposes `results`, `errors`, `warnings`, `succeeded`, `expected`, `failed_routes`, `saved`, `skipped`, `unavailable`, phase and reason. Expected guest/404 checks are not counted as ordinary successful content pages. Deliberately unavailable routes (for example thank-you without an authorized order, or entity types absent from the discovered sample) are listed separately; they do not automatically imply a network failure. Discovery source errors do affect the outcome.

Store API failures are collected even when the enclosing SSR response is HTTP 200, including upstream unavailability followed by local fallback. Reports require the active token so a late/old request cannot contaminate another job. Only successful 2xx application responses count as saved during sync; error responses do not masquerade as saved data. Sync requests bypass mock commerce simulation and keep the existing public/read-only policy, so customer mutations are blocked rather than simulated or sent upstream. Existing safe read-only POST endpoints remain supported.

The editor shows preparation, partial and failure states, counters, errors, coverage limitations and page/redirect results. A saved status for another store is labeled as such; foreign-store SSE progress cannot replace current-store status. Partial completion uses a warning notification, never a success toast.

## Backups and persistence

The pre-crawl fixture backup and explicit restore flow remain. Failed preparation clears previous-run counts and cannot leave a starting lock. Failure writing the initial crawl status releases the unstarted active lock while retaining the safety backup. Final progress is persisted; the crawl lock is released even if final persistence fails. This is not a transactional full-store snapshot or a live customer-data export.

## Validation (local/disposable only)

```sh
PATH=/home/user/.local/node22/bin:$PATH node --test --test-timeout=30000 engine/tests/*.test.mjs
python3 engine/scripts/sync-status-check.py --base-url http://localhost:5182 --disposable-studio
```

`sync-crawl.test.mjs` covers unsafe redirects/token containment, limits/loops/timeouts, actual local HTTP redirect transport, expected negatives/guest login, status classification, real coordinator persistence/locks/context changes, preparation/discovery errors, simulated initial persistence failure, and the actual Store API handler reporting failures behind HTTP 200 while blocking customer writes. Coordinator tests use temporary server copies with stubbed upstream data; no merchant API calls.

The browser check refuses non-mock mode and requires explicit disposable confirmation. It intercepts synthetic status responses and SSE in the actual editor, checks six UI scenarios, blocks real sync/customer writes and verifies saved editor state is unchanged. It does not run a real synchronization or validate production Salla availability.
