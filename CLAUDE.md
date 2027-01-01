# CLAUDE.md

MCP server for EU law via the EUR-Lex **Cellar** API (SPARQL + REST). Exposes
**13 read-only tools**, one guide prompt and short server `instructions` over two transports: **stdio** and
**Streamable HTTP**. No API key — Cellar is a public endpoint.

## Quick Start

```bash
pnpm install
pnpm run build
```

## Development Commands

```bash
pnpm run dev             # Start with tsx (hot reload, stdio)
pnpm run dev:http        # Start HTTP server with tsx (hot reload)
pnpm run build           # Compile TypeScript (prebuild runs typecheck)
pnpm start               # Run compiled version (stdio)
pnpm run start:http      # Run HTTP server (Streamable HTTP transport)
pnpm run check           # typecheck + typecheck:tests + lint + format:check + test
pnpm run inspect         # Manual testing via MCP Inspector
```

`check` is the gate CI runs — it must be green before a PR merges or a release
tags. It bundles **five** steps: `typecheck` (src), `typecheck:tests` (tests, via
`tsconfig.test.json`), `lint`, `format:check`, and the unit `test` run.

## Testing

```bash
pnpm test                # Unit tests (vitest run) — fetch is mocked, no network
pnpm run test:watch      # Unit tests in watch mode
pnpm run test:coverage   # Unit tests with V8 coverage report
pnpm run benchmark       # Offline cache benchmark (7 samples per scenario)
pnpm run benchmark:live  # Same scenarios against Cellar (1 sample)
pnpm run test:integration # Live Cellar tests (network-dependent, separate config)
pnpm run test:audit       # Weekly live subset, serial, JUnit in coverage/cellar-audit.xml
pnpm run test:integration tests/integration/<file>  # one live file — never insert "--": vitest then runs the whole suite
```

- **Unit tests** (`tests/*.test.ts`) mock `fetch` — they never touch the
  network and run in `pnpm run check`. `vitest.config.ts` excludes
  `tests/integration/**` and `tests/eval/**`.
- **Integration + eval tests** (`tests/integration/`, `tests/eval/`) hit the
  **live** Cellar endpoint and are network-dependent. Both `test:integration`
  and `test:audit` use `vitest.integration.config.ts`. CI's `check` runs offline.
- **Coverage floor** (`vitest.config.ts`): 94% statements/lines, 95% functions,
  88% branches — set ~5 points below the actual run so a PR can't silently erode
  it. `src/index.ts`, `src/http.ts`, and `src/types.ts` are excluded.

## Code Quality

```bash
pnpm run typecheck       # TypeScript strict mode (src)
pnpm run typecheck:tests # TypeScript strict mode (tests, tsconfig.test.json)
pnpm run lint            # ESLint (typescript-eslint + import-x)
pnpm run lint:fix        # ESLint with auto-fix
pnpm run format          # Prettier format (src/)
pnpm run format:check    # Prettier check (src/)
```

Pre-commit hooks (Husky) run `lint-staged` (`prettier --write` + `eslint --fix`
on staged `src/**/*.ts`); a `commit-msg` hook runs commitlint. Commits must
follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`,
`fix:`, `chore:`, …).

## Code Architecture

```
src/
├── index.ts              # Entry point (stdio transport)
├── http.ts               # Entry point (Streamable HTTP, Express, stateless + legacy sessions)
├── server.ts             # createServer(): server instructions + registers 13 tools + the guide prompt
├── instructions.ts       # SERVER_INSTRUCTIONS sent on initialize (< 2048 chars, Claude Code truncates)
├── version.ts            # Shared VERSION constant (from package.json)
├── constants.ts          # Endpoints, timeouts, cache TTLs, CELEX_REGEX / DOCUMENT_CELEX_REGEX, RESOURCE_TYPES, SPARQL limits
├── languages.ts          # EU_LANGUAGES (24) — single source of truth; LANGUAGE_ENUM, LANGUAGE_ISO_MAP, DEFAULT_LANGUAGE
├── countries.ts          # EU member states (27) — single source of truth; alpha2↔alpha3, COUNTRY_ENUM
├── types.ts              # ToolResult<T> + per-tool output/param types
├── utils.ts              # processContent / stripHtml / parseOutline / sortDedupSlice / toolError
├── services/
│   ├── caseNumber.ts     # Pure: CJEU case-number parser & sector-6 CELEX candidate expansion (#97)
│   ├── cellarClient.ts   # ALL SPARQL + REST: CellarClient class, withRetry, TTL caches, escapeSparqlString
│   ├── cellarParts.ts    # Pure parser for numbered items in Cellar HTTP 300 responses
│   ├── cellarNotice.ts   # Pure parser: typed effect dates (EV/MA) from the Cellar REST object notice
│   ├── effectDates.ts    # Pure: entry-into-force heuristic + merge of typed notice dates into MetadataResult
│   ├── identifiers.ts    # Pure (network-free) ELI / OJ-ref → canonical-URI normalization
│   ├── provision.ts      # Pure: provision parser, Cellar code regex, and citing-paragraph parser (#89)
│   └── ttlCache.ts       # TtlCache: read-only expiry, no timers, caches null ("not found")
├── schemas/               # One Zod file per tool: strict input schema + output schema
│   ├── searchSchema.ts    # searchResultSchema is shared by search + eurovoc
│   ├── fetchSchema.ts     # superRefine XOR (celex/eli/oj_ref); handler re-.parse()s to enforce it
│   └── …Schema.ts
├── tools/                 # Thin handlers — one file per tool
│   ├── search.ts          # handleEurlexSearch + registerSearchTool(server)
│   └── …
└── prompts/
    └── guide.ts           # GUIDE_TEXT + `eurlex_guide` prompt: CDM cheat sheet + tool overview + search strategy
                           # (src/tools/guide.ts serves it, minus the tool overview, as the `eurlex_guide` tool)
```

**The layering that matters:** `src/tools/*` are *thin* — they validate input,
call one or two `sharedCellarClient` methods, and shape the result. All
network I/O, SPARQL construction, retry, and caching live in
**`src/services/cellarClient.ts`**. `languages.ts` and `countries.ts` are the
**single sources of truth** for the language and member-state code lists; never
hardcode a language/country list anywhere else — import from them.

## Key Patterns

### Adding / modifying a tool

Follow the schema → tool → client → registration chain:

1. **Schema** (`src/schemas/<name>Schema.ts`): a `.strict()` Zod input schema
   and an output schema. Use the shared **`LANGUAGE_ENUM`** for any `language`
   field (`.default(DEFAULT_LANGUAGE)`) and `COUNTRY_ENUM` for member-state
   filters — do not re-declare these enums. **`DEFAULT_LANGUAGE`** (exported from
   `languages.ts`) is resolved once at startup from the `EURLEX_DEFAULT_LANGUAGE`
   env var, falling back to `ENG`; never hardcode a default language literal. Object-level invariants like "exactly one of
   celex_id / eli / oj_ref" go in a `superRefine` (register the strict base schema with the SDK,
   then call `.parse()` with the refined schema in the handler).
2. **Client method** (`cellarClient.ts`): build the SPARQL/REST call here. Every
   user-supplied string interpolated into SPARQL goes through
   **`escapeSparqlString`** (and `escapeRegexMetachars` first when it lands
   inside a `REGEX(...)`). Values that become URI *path segments* (language
   codes, country codes, CELEX) must be validated by an enum/regex. Build
   Cellar REST URLs with `cellarDocumentUrl` so treaty IDs like `12016E/TXT`
   remain one path segment. Keep the original CELEX in SPARQL and results.
3. **Handler** (`src/tools/<name>.ts`): export `handleEurlexX(input)` returning a
   `ToolResult<T>`, and `registerXTool(server)`. Route errors through `toolError(...)`.
4. **Registration**: `server.registerTool(name, { description, inputSchema,
   outputSchema, annotations }, handler)`.
   Passing only the input shape would silently drop unknown arguments. Wrap
   network calls with `runWithSignal(mcpReq.signal, ...)` to propagate cancellation.
   `annotations` carries the display `title` plus `readOnlyHint: true`,
   `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true` (the
   tools are read-only against an external API; only `eurlex_guide`, a static
   text, has `openWorldHint: false`). Add the `register…` call to
   `createServer()` in `src/server.ts`.
5. **Sync docs**: tool `description`s are **self-contained** (an LLM picks a tool
   from the description alone). When tools change, update the
   `eurlex_guide` prompt (`src/prompts/guide.ts`), the server instructions
   (`src/instructions.ts`, routing only, keep under 2048 chars) and `README.md` —
   they are kept in sync by hand. `tests/instructions.test.ts` fails if a
   registered tool is missing from the instructions. Adding or removing a tool
   also changes the tool count in `tests/smoke.test.ts` and the "13 tools"
   mentions in this file.

### CellarClient internals

- **Retry** (`withRetry`): retries on network errors (`TypeError`), timeouts
  (`AbortError`/`TimeoutError`), HTTP 5xx, HTTP 202, empty renditions and
  invalid SPARQL JSON (`UnusableBodyError`). HTTP 4xx fails immediately.
  Backoff delays are `[500, 1500]ms`
  (`RETRY_DELAYS_MS`, with `MAX_RETRIES` derived from its length).
  Each in-flight cache load has one retry budget. A reader joining during
  backoff shares only the remaining attempts. After a failed load, the next
  request starts with a fresh budget. Cancellation ends that reader's wait.
  A shared download stops only when the last reader leaves.
- **Timeout**: 30s per request (`AbortSignal.timeout(REQUEST_TIMEOUT_MS)`); a
  timeout surfaces as an error suggesting the user narrow the query.
- **TTL caches** (`TtlCache`, expiry checked on read, no timers): EuroVoc labels
  (24h / 500), consolidated-CELEX lookups (6h / 500), metadata (6h / 200),
  judgment details by CELEX and reference mode (6h / 200), notice effect dates
  (6h / 200), canonical ELI and OJ mappings (24h / 500
  combined), and documents (10 min / 20 / 32 MiB estimated string payload).
  Each document key includes the full CELEX and language. Derive plain text
  lazily on the same entry so outline offsets match the text sliced by
  `eurlex_fetch` and `eurlex_consolidated`. Use `getOrLoad` to share in-flight
  loads including retries. Copy mutable results before returning them.
  A legitimate `null` is cached. Errors and unresolved ELI/OJ inputs are not.
- **`sharedCellarClient`** is the process-wide singleton the tools import.

## Conventions

- **English only** — tool descriptions, `.describe()` text, and user-facing error
  strings are all English (this server has no localized user output).
- **TDD** — write the reproducing/covering test first, then implement. Unit tests
  mock `fetch`; only `tests/integration/` and `tests/eval/` may hit the network.
- **ESM** — `"type": "module"`, `.js` extensions on relative imports, `Node16`
  module resolution. Use `type` imports; no explicit `any`; unused vars prefixed
  `_`. Import order is enforced by `eslint-plugin-import-x`.
- **Prettier**: single quotes, trailing commas (`all`), `printWidth` 100,
  semicolons, 2-space indent.

## CI/CD

GitHub Actions workflows:

- **CI** (`ci.yml`) on pushes and PRs to `main`: matrix Node 20 + 22 → `pnpm run check`; Node 22 also uploads
  a coverage artifact.
- **Cellar live audit** (`cellar-audit.yml`) runs `pnpm run test:audit` on Node 22
  Tuesdays at 05:17 UTC or via `workflow_dispatch`. Vitest stops early on repeated
  failures (`--bail=3`). The 15-minute test step leaves time in the 20-minute job
  to upload the log and any JUnit results for 30 days. Slow successful lookups
  and searches emit warnings.
- **Release** (`release.yml`): triggered by a `v*` tag.
- **Deploy** (`deploy.yml`): called by `release.yml`, and runnable manually.

### Release Flow

```
version-bump PR → merge to main → git tag v2.x.x → push tag
  → GitHub Release + npm publish (OIDC) + Docker build → ECR → gateway deploy (verified)
```

PRs are squash-merged with a Conventional Commit title that names the issue
(`feat(case-law): … (#89)`). Feature/fix PRs carry no version bump, so several
can ship in one release. The version bump goes through a PR like any other
change. Pushing the `v*` tag then drives `release.yml`:

- **GitHub Release** via `softprops/action-gh-release` (auto-generated notes).
- **npm publish** using **npm Trusted Publishing (OIDC)** — there is **no
  `NPM_TOKEN`**. Trusted publishing requires **npm CLI ≥ 11.5.1**, so the
  workflow installs `npm@latest` first (Node 22 ships npm 10). Publish is
  `--provenance --access public` and is skipped idempotently if that version is
  already on the registry, so re-running a tag is safe.
- **Docker image** built and pushed to a private **ECR** registry
  (`:<version>` + `:latest`).

### Deployment

- **Automatic**: every `v*` tag builds the image and `deploy.yml` re-points
  `:latest` at that tag and switches the gateway container. A verify step polls
  the live `initialize` response and **fails the run** if the reported version
  doesn't match a semver tag. That only checks the version: after a release
  that changes a Cellar query, call each affected tool once against the live
  server.
- **Rollback**: run the **Deploy Gateway** workflow manually
  (`workflow_dispatch`) with any existing ECR tag (e.g. `2.0.0`) — no rebuild,
  just a re-point + container switch.
- Deploy targets (registry, instance, verify URL, compose dir) live in GitHub
  repo **Variables** (Settings → Secrets and variables → Actions), **not** in the
  YAML — this repo is **public**. Never commit instance names, IPs, server
  paths, or the registry hostname.

### Dependency security fixes

- **Check the chain first:** `pnpm why <pkg>` (and `--prod`). Dev-only fixes need
  no release (npm ships only `dist/`, Docker installs `--prod`); runtime fixes
  need a version-bump PR + `v*` tag.
- **Regular transitive dep** whose parent range already allows the fix → no
  override. **Range excludes the fix** → raise a floor in `pnpm.overrides`.
  **Auto-installed peer** (e.g. vite via vitest) → `pnpm update` won't move it;
  `pnpm add -D <pkg>@~X && pnpm remove <pkg>` re-resolves it.
- **Keep the lockfile diff minimal:** `pnpm add` / `pnpm update` can pull
  unrelated bumps. Clean path: `git checkout pnpm-lock.yaml`, edit
  `package.json`, `pnpm install`; for transitive deps delete the old `pkg@ver`
  blocks from `pnpm-lock.yaml` and run `pnpm install` again. Review the changed
  package list before committing.
- **Alerts blocked upstream** (parent still pins the vulnerable major): leave
  open, no dismiss — re-check `npm view <parent>@latest dependencies` on each
  Dependabot round.

## Hosting: Two Transports

Use MCP TypeScript SDK v2. Both transports share `createServer` and native
JSON Schema 2020-12. Preserve support for both protocol generations.

- **stdio** (`src/index.ts`): `serveStdio(createServer)` selects the protocol
  from the opening exchange and keeps one server per connection. Clients must
  keep stdin open until all replies arrive. EOF cancels outstanding requests.
- **HTTP** (`src/http.ts`): Express checks the raw Host and Origin before
  routing `POST /mcp` with `isLegacyRequest`. MCP 2026-07-28 requests go
  to `createMcpHandler` through `toNodeHandler`, without a session. Keep
  `responseMode: 'sse'` so slow calls send a heartbeat every 15 seconds.
- **Legacy HTTP**: `initialize` creates a `NodeStreamableHTTPServerTransport`
  and a server per session. `GET /mcp` streams events and `DELETE /mcp`
  closes the session. A missing required ID returns 400. An expired or
  unknown ID returns 404 unless the client is initializing a new session.
  Idle sessions expire after 30 minutes. Only these sessions count toward
  `activeSessions` at `GET /health`.
- **Rate limit**: 60 requests per minute per active session, otherwise per
  IP (IPv6 /56). Only trust forwarded addresses from configured proxies.

### HTTP env vars

| Variable | Purpose |
|----------|---------|
| `PORT` | HTTP listen port (default **3001**; Dockerfile `EXPOSE`s 3001). |
| `MCP_ALLOWED_HOSTS` | Comma-separated exact `Host` allow-list. **Opt-in** DNS-rebinding protection: unset → protection off + a one-line startup warning. Set it on any public deployment. |
| `MCP_ALLOWED_ORIGINS` | Comma-separated `Origin` allow-list; only enforced together with `MCP_ALLOWED_HOSTS`. |
| `MCP_TRUSTED_PROXIES` | Proxy IPs or CIDRs, comma-separated. Default uses the socket peer. Set only for proxies that sanitize `X-Forwarded-For`. Check the gateway instructions in README before rollout. |
| `EURLEX_DEFAULT_LANGUAGE` | Default language (Cellar 3-letter code, case-insensitive) tools use when `language` is omitted; unset or invalid → `ENG` (invalid logs a one-line stderr warning). Read once at startup; **not HTTP-only** — also honored under stdio, and applies to all sessions of an HTTP process. Feeds `DEFAULT_LANGUAGE` in `languages.ts`. |

DNS-rebinding protection compares the **raw** `Host` header as an exact string,
so a reverse proxy in front must forward `Host` **unchanged** (e.g. nginx
`proxy_set_header Host $http_host;`), including the port if non-default — otherwise
every request is rejected.

## MCP Tools (13)

All read-only. Language-aware tools accept any of the 24 official EU languages as
a Cellar 3-letter code (default `ENG`, or `EURLEX_DEFAULT_LANGUAGE` if set — see
`DEFAULT_LANGUAGE` in `languages.ts`); the list is `EU_LANGUAGES` in
`languages.ts`.

| Tool | Purpose |
|------|---------|
| `eurlex_search` | Title-**substring** search (not full-text) over acts and, via `resource_type`, case law |
| `eurlex_fetch` | Full text of an act (by CELEX / ELI / OJ ref), paginated |
| `eurlex_metadata` | Structured metadata for acts, judgments and Opinions of the Court, with optional national decisions and literature |
| `eurlex_citations` | Citation graph — cites / cited_by / both |
| `eurlex_preparatory` | Sector-5 preparatory documents for an adopted act, ordered by date and CELEX |
| `eurlex_by_eurovoc` | Thematic search by EuroVoc concept (label or URI) |
| `eurlex_consolidated` | Consolidated text that applies today or on a `date` (sector-3 acts) |
| `eurlex_case_law` | CJEU judgments / orders / AG opinions (sector 6) |
| `eurlex_transposition` | National implementing measures for a directive (sector 7) |
| `eurlex_structure` | Document outline with plain-text offsets |
| `eurlex_summary` | Plain-language LEGISSUM summary |
| `eurlex_sparql` | Raw read-only `SELECT`/`ASK` escape hatch |
| `eurlex_guide` | Returns the research guide (the prompt minus its tool overview), incl. the CDM cheat sheet |

Plus the **`eurlex_guide`** prompt — a CDM ontology cheat sheet and tool-routing
guide (mainly for driving `eurlex_sparql`). Prompts are user-controlled in MCP, so
the same text (minus the per-tool overview) is also the `eurlex_guide` tool, and a short routing version goes out
as server `instructions` on `initialize` (#88).

## Cellar Quirks Worth Knowing

Probed against the live endpoint (see dated notes in `cellarClient.ts` /
`identifiers.ts`).

### Query rules

- **Anchor first, never scan.** Start every query at a known resource (a typed
  CELEX/ECLI/ELI literal, or a relation from the base act) and filter only what
  hangs off it. A `REGEX` or `FILTER(STR(...))` over all literals of a property
  times out once Cellar is under load, even if it was fast the day before
  (`eurlex_consolidated`, 2026-12-03).
- **Caps count results, not rows.** A `LIMIT` on a subquery that returns one row
  per annotation silently truncates; group to the entity you return and report
  `truncated`.
- **Verify every new or changed query live before a release.** Unit tests mock
  `fetch` and cannot catch a timeout. Run the exact generated query text against
  the endpoint (or, if your environment cannot reach `publications.europa.eu`,
  through the `eurlex_sparql` tool of a running instance), for a small and a
  large act.
- **Cellar has bad hours.** 504s and timeouts also hit queries that are normally
  fast. Before blaming a query change, re-run a known-fast baseline query at the
  same time; if that fails too, the endpoint is the problem, not the query.

### Data quirks

- **SPARQL latency**: typically 2–10s; broad single-word title searches are
  slower and can hit the 30s server timeout — narrow with `resource_type` or
  `date_from`/`date_to`.
- **Exact identifier anchors must be typed literals** (#108): Cellar stores
  `cdm:resource_legal_id_celex` and `cdm:case-law_ecli` as `xsd:string`, and
  `cdm:resource_legal_eli` as `xsd:anyURI` (all verified 50k/50k live on
  2026-12-10). Plain untyped literals return 0 rows in Virtuoso, while
  `FILTER(STR(?x) = "…")` defeats the `(P,O,S)` index and causes >30s timeouts
  (e.g. `eurlex_metadata` on GDPR/DSA) or 10–45× slowdowns on citations,
  transposition, and case law. Always match exact CELEX/ECLI/ELI anchors
  directly as `"…"^^xsd:string` / `"…"^^xsd:anyURI` (or typed `VALUES`).
- **Title search is substring, not tokenized full-text** — for "documents about
  X" where X may not be in the title, use `eurlex_by_eurovoc`. For phrases,
  check up to three distinct words before normalizing whitespace. Prefer
  identifiers and longer words. Five or more prefilters caused timeouts on
  long regulation titles. Always match the entire normalized phrase in order.
- **CELEX sectors this server touches**: `3` = secondary legislation,
  `5` = preparatory documents, `6` = case law, `7` = national transposition (NIM), `1` = treaties, `E` = EFTA documents. `eurlex_consolidated`
  requires a sector-3 CELEX; `eurlex_case_law` a sector-6; NIMs carry sector-7.
- **ELI is stored as the unpadded natural act number** (e.g. Data Protection
  Directive is ELI `dir/1995/46` but CELEX `31995L0046`), so ELIs are resolved by
  matching the stored literal via SPARQL — **not** by deriving the CELEX
  arithmetically.
- **Duplicate works in metadata** can share both a CELEX and a language.
  Prefer works with the requested translation, then those without a true
  `cdm:do_not_index` flag. The flagged copy of `51989PC0094` lacks the end date,
  legal basis and descriptors. Keep a flagged work if it is the only candidate.
- **`cdm:resource_legal_date_entry-into-force` is multi-valued** — it holds the
  entry-into-force date *and* every application date (GDPR: 2016-05-24 + 2018-05-25;
  AI Act: 5 values). SPARQL cannot tell them apart; the type (`EV` / `MA`, partial via
  `{MA/PART|…}` in the comment) exists only in the REST notice
  (`Accept: application/xml;notice=object`, ~0.1–2 MB per act). `eurlex_metadata`
  aggregates in SPARQL (`GROUP BY ?work`) and fetches the notice in parallel.
  Use only unclassified dates when estimating a missing entry date. Optional
  requests stop after 15s or when the base query finishes, whichever is later.
  Keep all `cdm:directive_date_transposition` dates and all concrete end
  dates even when the open-ended marker makes the scalar end date null.
  Known upstream data error: DSA 32022R2065 carries `2022-02-17` typed `MA`
  (should be 2024-02-17).
- **OJ series letter ≠ act type**: an OJ ref like `OJ:L_202401689` encodes only
  the series (`L` = legislation) and a running number; R/L/D can't be inferred
  from it → a SPARQL lookup resolves the real CELEX.
- **Consolidations can be dated in the future**: Cellar publishes a consolidated
  CELEX (`0…-YYYYMMDD`) before its amendments apply (e.g. `02013L0034-20270130`,
  seen 2026-11-24). `eurlex_consolidated` lists linked versions and picks the newest
  dated today or earlier (Brussels date); the list is cached, the date choice is
  made per call (#85). The list is anchored on the base act via
  `cdm:act_consolidated_consolidates_resource_legal+` without a row limit.
  Some versions only link to an earlier version. The path also links the acts
  it amends, hence the prefix filter. A `REGEX` over every CELEX literal timed
  out live on 2026-12-03. The version date is EUR-Lex's "start date" (the day
  the latest included amendment applies), so `date` (#86) picks the newest
  version dated on or before it from the same cached list — no extra query.
- **Consolidated versions are fetchable like any CELEX**: Cellar REST serves
  `0…-YYYYMMDD` through the same path, so `eurlex_fetch`/`eurlex_structure`
  accept it (`DOCUMENT_CELEX_REGEX`). Read the dated ELI directly from Cellar,
  e.g. `eli/dir/2015/2366/2025-01-17` without `/oj`. Return null if missing.
  CELEX alone cannot distinguish reg, reg_impl and reg_del.
- **Case-law date bounds with `related_celex`**: for the plain interprets
  relation, compare `SUBSTR(STR(?date), 1, 10)` to the ISO day in SPARQL,
  before LIMIT. Virtuoso's typed date comparison lost 3–4 of 30 judgments
  through 2023-06-30 for the GDPR in ENG, DEU and FRA (2026-12-16).
  The grouped provision query still filters client-side (#107).
- **Case-number hyphens vary**: titles spell case numbers with U+002D or U+2011
  (`C‑131/12` Google Spain vs `C-311/18` Schrems II). `eurlex_case_law` ORs the
  hyphen variants of a `query` (`hyphenVariants`, #87). Normalize standalone
  citations like `Rs. C–594/2012` to `C-594/12` before title matching, including
  the fallback for joined cases.
- **Case-number → CELEX fast-path** (#97): when `eurlex_case_law` receives a
  standalone case number (`C-131/12`, `T-548/25`, `F-1/11`, pre-1989 `26/62`,
  optional `P`/`PPU` suffix) with no other anchor, `caseLawQuery` first queries
  the candidate sector-6 CELEX IDs (`CJ`/`CO`/`CC`, `TJ`/`TO`/`TC`, `FJ`/`FO`
  plus `(01)`–`(05)` multi-document suffixes, and `CP` AG views for `C` under
  `type='any'`) via `VALUES ?celex { "…"^^xsd:string }` (~100–300 ms vs 17–29 s
  for the title scan). The `^^xsd:string` datatype is required in Virtuoso —
  plain literals in `VALUES` return 0 rows (probed 2026-12-08). Procedural
  notices (`CN`/`TN`) are excluded so a later number in a joined case (e.g.
  `C-594/12`, which has a `62012CN0594` notice but no `CJ` of its own) gets 0
  hits and falls back to the title scan (`62012CJ0293`). With `type='any'`,
  an order or opinion alone triggers a second search for joined judgments.
  Merge by CELEX before limiting. On failure keep direct hits with a note.
  Contradictory `court`/prefix filters return empty immediately.
- **Provision tags live in `owl:Axiom` annotations** (#89): `eurlex_case_law`'s
  `provision` filter reads `annot:reference_to_modified_location` (interprets)
  and `annot:fragment_cited_target` / `annot:fragment_citing_source` (cites)
  for one act (codes like `A17P1LB`, `A04PT7`, `A07LF`, `C39`; parser in
  `services/provision.ts`). The act-anchored part must be a subquery **with its
  own LIMIT**: inline, or as a subquery without LIMIT, a constant resource-type
  (`type=JUDG`) became Virtuoso's driving pattern and timed out (2026-12-04).
  It groups per CELEX (`GROUP BY ?celex`, `GROUP_CONCAT` of `how|code|paragraphs`)
  and keeps only sector 6, so the cap counts rulings: EU trade mark regulation
  Art. 8 has 2192 citing works from 3919 annotation rows, which a row cap
  silently truncated. Grouping by `?celex` rather than `?work` (joining the
  outer `?work` through `?celex`) is required because Cellar sometimes attaches
  all provision axioms to a single-language duplicate work (the language of the
  case, e.g. DEU-only for `62021CJ0667`) while the multilingual expressions live
  on a sibling work with the same CELEX (#104). For provision queries,
  `date_from`/`date_to` are applied client-side after merging/ranking rather
  than via an outer SPARQL `FILTER(?date ...)`: Virtuoso silently drops valid
  in-window rulings when an outer date filter is evaluated over the grouped
  subquery (live 2026-12-10, GDPR Art. 6 with `date_to=2023-06-30`: 14 of 18
  returned; #107). Tags lag about six months and
  Treaty/Charter articles carry none. Ranking: a ruling is `subject` if it
  carries the interprets tag or cites the provision in paragraph 1 (the "This
  request concerns the interpretation of …" paragraph — a heuristic, checked on
  CJEU judgments only), `discussed` if it cites it in several paragraphs,
  `mentioned` if in one. Some upstream tags are malformed (e.g. `A 82`) and
  match nothing.
- **Court opinions** (`CV`) share the judgment details query. Some CV IDs
  refer to orders. Check the work type before returning details.
- **Case-law outlines** compare marker styles separately to avoid picking up
  numbered summaries or tables. Extracts can skip paragraph numbers. Keep
  offsets aligned with the cached plain text. Prefer body anchors when available.
  Use the displayed number because legacy anchors can count rows in extracts.
  For dotted judgment paragraphs (#141), stay within the grounds (MO to DI).
  A subheading can repeat 1 before the first paragraph. Prefer numbers outside
  block quotations. A missing closing mark can hide real paragraphs, so accept
  numbers inside a quotation only to fill a gap between consecutive parts of
  the outline. A numbered quotation can start mid-sentence and end before
  several source references. Check both inline and block quotes. Dutch and
  Polish use `„…”`, German uses `„…“`. In `62004TJ0016` NLD and DAN, paragraph
  168 quotes 34 undotted paragraphs from another judgment.
  For split digits such as `10 2.` in `62006TJ0310` ENG, check both
  neighbouring numbers and keep the offset in the unchanged text.
  Check the actual text at each affected offset, since a quoted
  number can leave the count unchanged. Ignore references in correlation tables.
- **Plain text** renders numeric powers such as the AI Act's `10^25` before
  stripping inline markup. In older opinions such as `62004CC0346` and
  `62008CC0203`, omit the duplicate superscript only when the adjacent
  footnote link repeats its number after a date. Match dates on a decoded
  copy of the preceding text so `M&auml;rz` and `&nbsp;` work without
  decoding the output twice. The Hungarian first day can end in `1‑je`
  (`62005CC0222`). Check the month name against EU locales and
  their inflected forms so a power in `10 times 2000^2(2)` keeps its exponent.
  The outline and fetched pages use this same text.
- **General Court extracts** (`TJ` and `TO`) use `_EXT` in fetch and structure.
  Try that suffix only after a 404. Reuse the resolved CELEX for subsequent
  pages. Some original IDs also serve extracts with ECR markers or
  explicit publication notices in the markup.
- **Multipart proposals** such as `52021PC0206` can return HTTP 300 with
  non-contiguous numbered items (`DOC_1`, `DOC_3`) under one manifestation.
  Keep all parts in the shared document cache so plain offsets stay aligned.
  For two single-item manifestations of the same expression, check actual
  MIME types with HEAD. Cellar can swap HTML and XHTML labels (#134).
- **EuroVoc** concept URIs use HTTP in the graph. Match the exact
  preferred label first, then search within the requested language before
  trying other languages. Labels up to three characters need an exact match.
  Only accept unique partial matches. Group by CELEX before limiting documents.
  In that query use `MAX(STR(?dateRaw))` for ISO dates. Virtuoso's typed
  `MAX(?dateRaw)` can assign dates across CELEX groups and change the
  newest results (verified for concept 3030).
- **NIM titles are member-state-language only** — stored on `cdm:work_title`
  (no per-language expression title) and returned **untranslated**; the
  `language` param on `eurlex_transposition` only sets the `eurlex_url` locale.
  The optional COUNT shares the timeout policy for metadata supplements.
  Return `total_found: null` for unavailable or inconsistent counts.

## Documentation

- User-facing docs + tool reference: `README.md` (keep in sync with tools).
- Contributor guide: `CONTRIBUTING.md`.
- Cellar SPARQL endpoint: <https://publications.europa.eu/webapi/rdf/sparql>
