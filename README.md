# eurlex-mcp-server

[![CI](https://github.com/Honeyfield-Org/eurlex-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/Honeyfield-Org/eurlex-mcp-server/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/eurlex-mcp-server)](https://www.npmjs.com/package/eurlex-mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-≥20-green)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/MCP%20SDK-v2-blue)](https://modelcontextprotocol.io/)

**Search and retrieve EU law via the EUR-Lex Cellar API** -- an MCP server that gives AI assistants direct access to EU regulations, directives, court decisions, and more. No API key required.

## What You Can Do

Ask your AI assistant questions like:

- _"Find EU regulations about artificial intelligence from 2024"_
- _"Show me the full text of the AI Act (32024R1689)"_
- _"What EuroVoc topics are assigned to the GDPR?"_
- _"Which EU acts are about cybersecurity as a topic, even if the word isn't in the title?"_
- _"Which documents cite the Digital Services Act?"_
- _"Search for directives about renewable energy"_
- _"Get the consolidated version of Regulation 2016/679 (GDPR)"_
- _"Which CJEU judgments interpret the GDPR?"_
- _"Look up the Court of Justice ruling with ECLI ECLI:EU:C:2014:317"_
- _"How did Germany transpose the NIS2 Directive?"_
- _"Outline the AI Act, then show me just Article 5"_
- _"Give me the plain-language summary of the Digital Services Act"_

## Features

- **13 specialized tools** for searching, fetching, and analyzing EU legal documents (see [Tool Reference](#tool-reference))
- **Built-in research guidance** -- the server sends short usage instructions (which tool for which question, how CELEX numbers are built) to the client on connect, and the `eurlex_guide` tool returns the full guide, including the CDM cheat sheet for `eurlex_sparql`
- **EuroVoc thesaurus search** -- find documents by EU taxonomy concepts, with automatic label fallback across all 24 languages
- **CJEU case law** -- find judgments, orders, and Advocate General opinions by ECLI, CELEX, party/title, or the act they interpret
- **National transposition measures (NIM)** -- list how member states transposed a given directive into national law
- **Document outline + targeted reading** -- get an act's table of contents with plain-text offsets, then jump straight to a specific article with `eurlex_fetch`; for CJEU case law (CELEX sector 6) the outline also lists numbered paragraphs in judgments, Opinions of the Court and Advocate General opinions as `Paragraph N`. Detection depends on the layout and can miss paragraphs. Verify the text at the returned offset before citing it.
- **Plain-language summaries** -- retrieve the EU's LEGISSUM summary of an act
- **Raw SPARQL escape hatch** -- run read-only `SELECT`/`ASK` queries directly against Cellar for questions the other tools can't express
- **Consolidated versions** -- retrieve the text that applies today of regulations, directives, and decisions, identified by CELEX ID or by doc type + year + number
- **Citation graph** -- explore which documents cite or are cited by a given act, with a balanced split between the two directions
- **Structured metadata** -- dates (with `null` instead of Cellar's `9999-12-31` sentinel for open-ended validity), in-force status, authors, legal basis, EuroVoc descriptors, and directory codes
- **Flexible identifiers** -- `eurlex_fetch`, `eurlex_metadata`, and `eurlex_structure` accept a CELEX ID, an ELI (e.g. `reg/2016/679`), or a post-2023 Official Journal reference (e.g. `OJ:L_202401689`)
- **Structured output** -- every tool returns a machine-readable `structuredContent` payload validated against a published `outputSchema`, alongside the JSON text block
- **Offset-based pagination** -- `eurlex_fetch`, `eurlex_consolidated`, and `eurlex_summary` return `next_offset` so long documents can be read in successive calls
- **All 24 official EU languages** -- request titles and full text in any official EU language (default English; configurable via `EURLEX_DEFAULT_LANGUAGE`)
- **No API key required** -- uses the public EUR-Lex Cellar SPARQL endpoint
- **Resilient by default** -- automatic retries with backoff on transient Cellar errors. Concurrent requests for the same cached resource share one load. Each server process caches documents and their plain text by CELEX and language for up to 10 minutes, successful ELI and OJ lookups for up to 24 hours, and also reuses EuroVoc labels, consolidation lists, metadata and notice dates.

## Quick Start

```bash
pnpm dlx eurlex-mcp-server
```

Or with npx:

```bash
npx -y eurlex-mcp-server
```

## Configuration

### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "eurlex": {
      "command": "npx",
      "args": ["-y", "eurlex-mcp-server"],
      "env": {
        "EURLEX_DEFAULT_LANGUAGE": "DEU"
      }
    }
  }
}
```

The `env` block is optional. Set `EURLEX_DEFAULT_LANGUAGE` to change the default language every
tool uses when no `language` parameter is passed -- see [Default language](#default-language) below.
The other MCP clients below accept the same `env` block.

### Claude Code

```bash
claude mcp add eurlex-mcp-server -- npx -y eurlex-mcp-server
```

### VS Code

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "eurlex": {
      "command": "npx",
      "args": ["-y", "eurlex-mcp-server"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "eurlex": {
      "command": "npx",
      "args": ["-y", "eurlex-mcp-server"]
    }
  }
}
```

### Windsurf

Add to `~/.windsurf/mcp.json`:

```json
{
  "mcpServers": {
    "eurlex": {
      "command": "npx",
      "args": ["-y", "eurlex-mcp-server"]
    }
  }
}
```

### Default language

Language-aware tools default to English (`ENG`) when no `language` parameter is passed. Set the
`EURLEX_DEFAULT_LANGUAGE` environment variable to change that default to any of the 24 official EU
languages, given as a Cellar 3-letter code (case-insensitive, e.g. `DEU`, `FRA`, `POL`). It is read
once at startup and applies to **both transports** (stdio and HTTP); for an HTTP deployment it sets
the default for every session of the process. An unset or invalid value falls back to `ENG` (an
invalid value also logs a one-line warning to stderr). A per-call `language` parameter always
overrides this default.

```bash
EURLEX_DEFAULT_LANGUAGE=DEU
```

For stdio MCP clients, set it via the `env` block in the client config (see the Claude Desktop
example above).

### MCP compatibility

Both stdio and Streamable HTTP support MCP 2026-07-28 and earlier clients using
`initialize`. The TypeScript SDK v2 serves the same 13 tools, guide prompt and
instructions over both transports. Tool schemas use JSON Schema 2020-12.

For stdio scripts, keep the server's stdin open until you have read all replies.
SDK v2 treats end-of-file as a disconnect and cancels pending calls. A one-shot
pipe that closes immediately after writing a request can lose the response.

### HTTP Transport (Remote Deployments)

Use the same `/mcp` URL for both protocols. Modern requests are stateless.
Earlier clients keep their session ID and can reconnect with `initialize` after
a 404. The `activeSessions` count at `/health` includes only those older sessions.

The server streams modern responses over SSE and sends a keepalive every
15 seconds during slow tool calls. Disable proxy buffering on `/mcp` and set
the idle timeout above 15 seconds.

The limit is 60 requests per minute per active session or, without a recognized
session, per IP address (IPv6 /56). By default the server uses the socket peer.
Behind a proxy this can put all stateless requests and new sessions in one quota.

When running the server over HTTP (`pnpm start:http` / `dist/http.js`) instead of stdio, it's exposed
to any client that can reach it over the network. To protect against DNS rebinding attacks, set these
environment variables:

| Variable | Required | Description |
|----------|----------|--------------|
| `MCP_ALLOWED_HOSTS` | no (but strongly recommended for public deployments) | Comma-separated list of allowed `Host` header values. Must match the header **exactly**, including the port if the server isn't reachable on the default HTTP(S) port. |
| `MCP_ALLOWED_ORIGINS` | no | Comma-separated list of allowed `Origin` header values. Only enforced when `MCP_ALLOWED_ORIGINS` is set together with `MCP_ALLOWED_HOSTS`. |
| `MCP_TRUSTED_PROXIES` | no | Comma-separated proxy IP addresses or CIDRs. Leave unset for direct connections. Invalid addresses and zero-length prefixes prevent startup. |
| `EURLEX_DEFAULT_LANGUAGE` | no | Default language (Cellar 3-letter code, case-insensitive) used when a tool call omits `language`; unset or invalid falls back to `ENG`. Read once at startup and applied to all sessions. **Also honored under stdio** -- see [Default language](#default-language). |

Forward the original `Host` header unchanged, including any port (nginx
`proxy_set_header Host $http_host;`). The server checks both allow-lists before
routing protocol versions. A missing `Origin` is allowed for non-browser clients.

For per-client limits, set `MCP_TRUSTED_PROXIES` to the actual addresses of
your proxies as seen by the server. At the public edge, overwrite
`X-Forwarded-For` with the connecting client's address. Each trusted internal
proxy must append its peer's address. Express walks this chain from the socket
toward the client and stops at the first untrusted IP. Only include networks
reserved for your proxies. Verify independent `RateLimit` counters from two
different client addresses before rollout.

Production example:

```bash
MCP_ALLOWED_HOSTS=mcp.honeyfield.at
```

**This protection is opt-in.** If `MCP_ALLOWED_HOSTS` is not set, the server starts as before and logs
a one-line startup warning (`MCP_ALLOWED_HOSTS not set — DNS rebinding protection disabled`). Any public
deployment should set `MCP_ALLOWED_HOSTS` to its public hostname(s).

## Tool Reference

The server exposes **13 read-only tools**. Every tool returns a text block and a machine-readable `structuredContent` payload validated against a published `outputSchema`, so MCP clients can consume either representation. The text block is JSON, except for `eurlex_guide`, whose text block is the guide's Markdown. Tools that return titles or document text accept a `language` parameter taking any of the 24 official EU languages as a Cellar 3-letter code (default `ENG`, or whatever `EURLEX_DEFAULT_LANGUAGE` is set to): `BUL`, `SPA`, `CES`, `DAN`, `DEU`, `EST`, `ELL`, `ENG`, `FRA`, `GLE`, `HRV`, `ITA`, `LAV`, `LIT`, `HUN`, `MLT`, `NLD`, `POL`, `POR`, `RON`, `SLK`, `SLV`, `FIN`, `SWE`.

| Tool | Purpose |
|------|---------|
| `eurlex_search` | Title-substring search over legislation |
| `eurlex_fetch` | Document text (by CELEX / ELI / OJ reference) |
| `eurlex_metadata` | Structured metadata for an act, judgment or Opinion of the Court |
| `eurlex_citations` | Citation graph (cites / cited-by / amends / …) |
| `eurlex_preparatory` | Proposals, impact assessments and positions leading to an adopted act |
| `eurlex_by_eurovoc` | Thematic search by EuroVoc concept |
| `eurlex_consolidated` | Consolidated text that applies today, or on a given date |
| `eurlex_case_law` | CJEU judgments, orders, and AG opinions |
| `eurlex_transposition` | National transposition measures for a directive |
| `eurlex_structure` | Document outline with plain-text offsets |
| `eurlex_summary` | Plain-language LEGISSUM summary |
| `eurlex_sparql` | Raw read-only SPARQL escape hatch |
| `eurlex_guide` | Research guide incl. the CDM cheat sheet for `eurlex_sparql` |

Tools reject unknown arguments before querying Cellar. Use only the fields listed for each tool. For example, `eurlex_search` takes `resource_type` and `eurlex_case_law` takes `type`.

### eurlex_search

Searches EU legal acts by **title substring** -- a contiguous, case-insensitive phrase match against the document title (ordinary and non-breaking spaces are equivalent), not tokenized full-text search. For thematic discovery (the term may not appear in the title) use `eurlex_by_eurovoc` instead. Results are sorted newest-first *within the fetched sample*: for very broad single-word queries this is not guaranteed to be the globally newest match -- narrow with `resource_type` or `date_from`/`date_to` if that matters. The response no longer echoes the internal SPARQL query.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | yes | -- | Title substring to match (3-500 chars), e.g. `"artificial intelligence high risk"` |
| `resource_type` | string | no | `"any"` | Document type filter: `REG`, `DIR`, `DEC`, `JUDG`, `REG_IMPL`, `REG_DEL`, `DIR_IMPL`, `DIR_DEL`, `DEC_IMPL`, `DEC_DEL`, `ORDER`, `OPIN_AG`, `RECO`, `any` |
| `language` | string | no | `"ENG"` | Language for titles and full text: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `limit` | number | no | `10` | Max results (1-50) |
| `date_from` | string | no | -- | Filter from date, format: `YYYY-MM-DD` |
| `date_to` | string | no | -- | Filter to date, format: `YYYY-MM-DD` |

### eurlex_fetch

For `eurlex_fetch`, `eurlex_structure` and `eurlex_metadata`, pass CELEX IDs exactly as returned, including the slash in `12016E/TXT` or the underscore in a national measure such as `72022L2555AUT_202500243`. Cellar may lack full text or a translated title for a national measure. These tools also accept EFTA identifiers such as `E2007C0660` and `E2006C1221(04)`.

You can also paste an ELI link such as `https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng`. Preserve the original capitalization of the path, including the uppercase `C` in `C/1999/202/1/oj`. The `language` parameter controls the response language.

Retrieve the available text of a document, identified by **exactly one** of `celex_id`, `eli`, or `oj_ref`. Long documents are paginated: the response includes `returned_chars`, `total_chars`, and `next_offset` (pass it as the next call's `offset` to keep reading; `next_offset` is `null` once there's nothing left).

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | no\* | -- | CELEX identifier, e.g. `"32024R1689"` for the AI Act, or a consolidated CELEX such as `"02016R0679-20160504"` (the `consolidated_celex` from `eurlex_consolidated`) |
| `eli` | string | no\* | -- | European Legislation Identifier, short (`reg/2016/679`) or full (`http://data.europa.eu/eli/reg/2016/679/oj`); resolved to a CELEX via Cellar. A dated ELI (`http://data.europa.eu/eli/dir/2015/2366/2025-01-17`) names a consolidated version and resolves only on an exact consolidation date |
| `oj_ref` | string | no\* | -- | Post-2023 Official Journal reference, e.g. `"OJ:L_202401689"` (AI Act); resolved to a CELEX via Cellar |
| `language` | string | no | `"ENG"` | Language: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `format` | string | no | `"xhtml"` | Output format: `xhtml` (original markup) or `plain` (tags stripped, entities decoded, wrapped lines joined within paragraphs, explicit breaks and block boundaries preserved) |
| `max_chars` | number | no | `20000` | Max characters returned per call (1000-50000) |
| `offset` | number | no | `0` | Character offset into the processed document, for pagination |

\* Provide exactly one of `celex_id`, `eli`, or `oj_ref`.

Plain text renders numeric powers such as `10^25` in Article 51 of the AI Act. Use `xhtml` to check the original notation. Recompute saved offsets with `eurlex_structure` after updating the server because text conversion can change positions.

For multipart proposals such as `52021PC0206`, the main text and annexes share one pagination sequence. In `xhtml` format the original documents follow each other, separated by a blank line. Use `plain` for offsets from `eurlex_structure`. If Cellar offers one HTML and one XHTML rendition of the same language version, the server selects XHTML using the HTTP content types. For ambiguous alternatives, the error links to EUR-Lex for manual selection.

**General Court extracts.** For judgments (`TJ`) and orders (`TO`), `eurlex_fetch` and `eurlex_structure` try the original first. Only after a 404 do they request the extract, e.g. `62024TJ0414_EXT`. You can also request it directly. Both tools return the actual `celex_id` and `source_url`. Use that ID and the same language for pagination and offsets. Use the original ID for metadata and citations.

A `note` flags known extracts based on the identifier, markup or explicit publication notices in English, German and French. Missing paragraphs are normal in extracts. Some extracts are served under the original ID without a clear marker, so the absence of a note does not guarantee a complete text.

### eurlex_metadata

If the requested translation is missing, the tool returns an empty `title` alongside the available metadata. Optional requests for date types and case details have 15 seconds, or until the base query finishes if it takes longer.

Retrieve structured metadata for a document: dates (document, entry into force, application, end of validity, transposition), in-force status, authors, legal basis, EuroVoc descriptors, and directory codes. Identified by **exactly one** of `celex_id`, `eli`, or `oj_ref` (same identifier inputs as `eurlex_fetch`).

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | no\* | -- | CELEX identifier, e.g. `"32024R1689"` |
| `eli` | string | no\* | -- | European Legislation Identifier, short or full form; resolved to a CELEX via Cellar |
| `oj_ref` | string | no\* | -- | Post-2023 Official Journal reference, e.g. `"OJ:L_202401689"`; resolved to a CELEX via Cellar |
| `language` | string | no | `"ENG"` | Language for titles and EuroVoc labels: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `include_case_references` | boolean | no | `false` | Include national decisions and literature for judgments and Opinions of the Court |

\* Provide exactly one of `celex_id`, `eli`, or `oj_ref`.

Notes on the response:
- `authors` lists the resolved agent names (e.g. "European Parliament", "Council of the European Union") instead of an empty array.
- `legal_basis` lists the CELEX IDs of the acts this document is based on.
- Date fields (`date_document`, `date_entry_into_force`, `date_end_of_validity`, `date_transposition`, `date_application`) are `null` when absent -- including Cellar's `9999-12-31` sentinel for acts with no defined end of validity, which is normalized to `null`. `date_document` and `date_transposition` report the earliest value of each kind.
- `dates_transposition` lists all distinct dates recorded for the directive in ascending order. Check the act for the scope of each deadline. `dates_end_of_validity` lists all concrete end dates. The scalar `date_end_of_validity` gives the latest one unless the open-ended marker is also present, in which case it stays `null`. A concrete date can apply to only part of an act.
- `date_entry_into_force` and `date_application` are distinct: the GDPR entered into force on `2016-05-24` but applies from `2018-05-25`. Cellar stores every such "date of effect" under one property; `dates_effect` lists all of them ascending with a `type` (`entry_into_force`, `application`, `partial_application`) and the article note (e.g. `"Partial application See Art 113(a)"`). The types come from Cellar's work notice; if that request fails, or the notice states no type for a date, the entry carries `type: "unknown"`, and the server estimates `date_entry_into_force` from unclassified dates only. If all dates are classified as application or partial application, entry into force stays `null`.
- `directory_codes` are human-readable (`"{code-tail}: {label}"`, where `code-tail` is the fragment after the last `/` of the directory-code URI), not raw URIs.

For judgments (`CJ`, `TJ`, `FJ`) and Opinions of the Court (`CV`, e.g. `62013CV0002`), `case_details` lists `procedure_languages`, `advocates_general`, `opinion_celex_ids`, `judges_rapporteur` and `court_formations`. For example, asking for `62000CJ0112` in English returns the English title and `procedure_languages: ["DEU"]`. Opinions of the Court can list many procedure languages. Pass an Advocate General opinion or view CELEX to `eurlex_fetch` for the text. If the additional lookup fails, `case_details` is `null` and the base metadata stays available.

Set `include_case_references: true` to add `national_decisions` (plain text with Cellar markers and notes), the first 20 numbered `literature` entries, `literature_total` and `literature_truncated`. Empty lists mean Cellar has no record. Other decisions and publications may exist.

### eurlex_citations

Explore the citation graph of a document -- which acts it cites, which acts cite it, and amends/based-on/repeals relations.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | yes | -- | CELEX identifier, e.g. `"32024R1689"` |
| `language` | string | no | `"ENG"` | Language for titles: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `direction` | string | no | `"both"` | `cites` (outgoing), `cited_by` (incoming), or `both` |
| `limit` | number | no | `20` | Max results (1-100) |

With `direction: "both"`, the two directions are queried and split evenly (roughly `limit / 2` each) so that a burst of recent `cited_by` entries can't crowd out `cites` results. Each CELEX and relationship pair appears once. `counts` reports the number returned per direction. `truncated` indicates whether more matches exist for each direction, with `null` for an unrequested direction. With one slot, outgoing matches take priority.

### eurlex_preparatory

Find preparatory documents for an adopted act. For example, `{"celex_id":"32016R0679"}` returns the GDPR proposal (`52012PC0011`), its impact assessment (`52012SC0072`) and the Council position (`52016AG0006(01)`), among others. Pass each `celex` unchanged to `eurlex_fetch`, including parentheses.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | yes | -- | Sector-3 CELEX of the adopted act |
| `language` | string | no | `"ENG"` | Language for the EUR-Lex links |
| `limit` | integer | no | `20` | Maximum number of documents (1–100) |

The tool follows the proposal and dossier links in Cellar. Each sector-5 CELEX appears once in `results`, ordered by date and then CELEX. Entries contain `celex`, `type`, `date` and `eurlex_url`. Missing types and dates are empty strings. `returned` counts the entries and `truncated` indicates more matches than the limit. Even with `truncated: false`, coverage can be incomplete. Council working documents, trilogue papers and Parliament committee reports may be missing.

### eurlex_by_eurovoc

Find documents by EuroVoc thesaurus concept. Both HTTP and HTTPS concept URIs work. Each CELEX counts once toward the limit, even when an act has multiple resource types. Check `concept.uri`, `concept.label` and `concept.match` to see which concept was used and how it matched. Labels of up to three characters require an exact match, ignoring case. For ambiguous terms use the full preferred label or a URI.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `concept` | string | yes | -- | EuroVoc concept: label (e.g. `"artificial intelligence"`) or URI (e.g. `"https://eurovoc.europa.eu/3030"`) |
| `resource_type` | string | no | `"any"` | Document type filter (same values as `eurlex_search`) |
| `language` | string | no | `"ENG"` | Language: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `limit` | number | no | `10` | Max results (1-50) |

### eurlex_consolidated

Retrieve the consolidated version of a regulation, directive, or decision that applies today: the newest consolidation dated today or earlier. With `date` (`YYYY-MM-DD`), it returns the version that applied on that day instead, e.g. at the date of a judgment. EUR-Lex dates a consolidated version from the day the latest amendment it includes applies, so the tool selects the newest consolidation linked to the act in Cellar and dated on or before `date`. Links can be missing and EUR-Lex does not consolidate every change. Therefore, where exactness matters, compare `consolidation_date` with the amending acts (`eurlex_citations`). `as_of_date` echoes the date used. EUR-Lex also publishes consolidations dated in the future (amendments that do not apply yet); these are never returned as today's text (a future `date` can select them), and the date of the next one after `as_of_date` is reported in `upcoming_consolidation_date` (`null` if there is none). If no consolidation is dated on or before the as-of date, the tool returns an error pointing to `eurlex_fetch` for the original OJ text. The consolidation date does not say whether the act itself already applied on that day: the consolidated GDPR is dated 2016-05-04, the GDPR applies from 2018-05-25. Consolidated texts are documentation only and have no legal effect. To outline the text or jump to an article, pass `consolidated_celex` to `eurlex_structure` and `eurlex_fetch`. Identify the act with **either** `celex_id` **or** `doc_type` + `year` + `number` -- provide exactly one of the two forms. Like `eurlex_fetch`, the content is paginated via `offset`/`max_chars`/`next_offset`. The response also includes `eli_url` (the version's ELI from Cellar, or `null` if missing, e.g. `http://data.europa.eu/eli/reg/2016/679/2016-05-04`), `consolidated_celex` (e.g. `"02016R0679-20160504"`) and `consolidation_date` (`"2016-05-04"`, parsed from that CELEX's date suffix; `null` if the resolved CELEX has none).

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | no* | -- | CELEX ID of the original act, e.g. `"32016R0679"` (GDPR). Alternative to `doc_type`+`year`+`number`; must be a sector-3 CELEX (`3YYYY[R\|L\|D]NNNN`) |
| `doc_type` | string | no* | -- | Document type: `reg` (regulation), `dir` (directive), `dec` (decision). Alternative to `celex_id`; provide together with `year` and `number` |
| `year` | number | no* | -- | Year of the act (1950-2100), e.g. `2024`. Required together with `doc_type` and `number` when `celex_id` is not used |
| `number` | number | no* | -- | Document number, e.g. `1689`. Required together with `doc_type` and `year` when `celex_id` is not used |
| `date` | string | no | today | As-of date `YYYY-MM-DD`: the version that applied on that day (newest consolidation dated on or before it) |
| `language` | string | no | `"ENG"` | Language: any of the 24 official EU languages (Cellar 3-letter code, e.g. `DEU`, `ENG`, `FRA`, `POL`, `SPA`) |
| `format` | string | no | `"xhtml"` | Output format: `xhtml` or `plain` |
| `max_chars` | number | no | `20000` | Max characters returned per call (1000-50000) |
| `offset` | number | no | `0` | Character offset into the processed document, for pagination |

\* Exactly one of `celex_id` or the `doc_type`+`year`+`number` triple must be provided.

### eurlex_case_law

Search Court of Justice of the EU case law -- judgments, orders, and Advocate General opinions of the Court of Justice and the General Court. Provide **at least one** of `query`, `celex_id`, `ecli`, or `related_celex` (they may be combined). Each result gives `celex`, `ecli`, `title`, `date`, `type`, and `eurlex_url`. For case law prefer this tool over `eurlex_search`: it understands ECLIs and act-to-case-law relations.

Use `celex_id` for a specific ruling, e.g. `{"celex_id":"62012CJ0131"}`. IDs outside sector 6 now return a validation error. To find rulings about an act, pass its ID in `related_celex`, e.g. `{"related_celex":"32016R0679"}`.

If an additional search for joined judgments fails, `note` warns that the returned results may be incomplete. Standalone citations such as `Rs. C–594/2012` and `C 594/12` also work when a joined case requires a title search. The `date_from` and `date_to` filters include both calendar days.

With `related_celex`, `provision` narrows the results to one article, paragraph, point or recital of that act, e.g. all rulings on Art. 17 GDPR. It reads Cellar's provision tags on both the "interprets" and the "cites" link, so it also finds rulings that only cite the provision. Each hit then carries `provision_match`: `relevance` (`subject` = tagged as interpreting the provision or citing it in paragraph 1, where the Court states what the case concerns; `discussed` = cited in two or more paragraphs; `mentioned` = one paragraph), `relations`, the matched Cellar `provisions` codes (e.g. `A17P1LD` = Art. 17(1)(d)), and the ruling's `citing_paragraphs` (usable with `eurlex_structure`'s `Paragraph N` offsets). Results are sorted by relevance, then number of citing paragraphs, then date; `total_matched` counts all matching rulings before `limit`, and `truncated` flags a hit row cap. Codes from `provisions` can be passed back as `provision`. For example, `A06P1L2LF` restricts the match to subparagraph 2, while `6(1)(f)` matches across subparagraphs. The tags are incomplete: rulings from about the last six months carry none yet, some are tagged at article level only, and Treaty/Charter articles carry none -- query without `provision` for completeness.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | no\* | -- | Title/party substring (3-500 chars) or CJEU case number (`"C-131/12"`, `"T-548/25"`, `"26/62"`). Standalone case numbers resolve directly to substantive ruling CELEX IDs (judgments, orders, AG opinions/views; omitting procedural notices when rulings exist) with automatic fallback to title search (e.g. for joined or pending cases). Title searches are hyphen-insensitive; CJEU titles start with a `"Judgment of the Court …"` prefix, so party names appear after it |
| `celex_id` | string | no\* | -- | Sector-6 CELEX of a specific ruling, e.g. `"62012CJ0131"` (Google Spain) |
| `ecli` | string | no\* | -- | European Case Law Identifier, e.g. `"ECLI:EU:C:2014:317"` |
| `related_celex` | string | no\* | -- | CELEX of a legal act (e.g. `"32016R0679"` GDPR); returns the case law interpreting that act |
| `provision` | string | no | -- | Only with `related_celex`: one provision of that act, e.g. `"17"`, `"17(1)"`, `"17(1)(b)"`, `"7(f)"`, `"3a"`, `"recital 39"`, or a Cellar code such as `"A17P1LB"`. Matches it and everything below it (Art. 17 includes 17(1)(b), not 170 or 17a). Dotted numbering (`"17.1"`) is rejected |
| `court` | string | no | `"any"` | `COURT_JUSTICE`, `GENERAL_COURT`, or `any` |
| `type` | string | no | `"any"` | `JUDG`, `ORDER`, `OPIN_AG`, or `any` |
| `language` | string | no | `"ENG"` | Language of the title: any of the 24 official EU languages (Cellar 3-letter code) |
| `limit` | number | no | `10` | Max results (1-50) |
| `date_from` | string | no | -- | Filter from this judgment date, format `YYYY-MM-DD` |
| `date_to` | string | no | -- | Filter up to this judgment date, format `YYYY-MM-DD` |

\* Provide at least one of `query`, `celex_id`, `ecli`, or `related_celex`.

### eurlex_transposition

List the national implementing measures (NIMs) EU member states enacted to transpose a directive into national law -- for transposition and compliance tracking. Each result gives the member state, the national measure's title (in that state's own official language, **not translated**), its date, the sector-7 NIM CELEX, and a EUR-Lex URL. `total_found` reports the full count or `null` if the count failed or contradicts the returned page. `results` is capped at `limit`. Regulations and decisions generally have no NIMs.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | yes | -- | Sector-3 CELEX of the **directive**, e.g. `"32022L2555"` (NIS2) or `"31995L0046"` (Data Protection Directive) |
| `country` | string | no | -- | Filter by EU 2-letter member-state code (ISO 3166-1 alpha-2, except Greece = `EL`), e.g. `"DE"`, `"FR"`. Omit for all member states |
| `language` | string | no | `"ENG"` | Sets the locale of each `eurlex_url` (Cellar 3-letter code); does **not** translate NIM titles |
| `limit` | number | no | `20` | Max measures returned (1-100) |

### eurlex_structure

Return the outline (table of contents) of an act -- its chapters, sections, articles, and annexes -- each with a character `offset` into the document's **plain** text. Use it as a map for targeted reading: read an article's `offset`, then call `eurlex_fetch(celex_id, format:"plain", offset, max_chars)` to jump straight to that article. Pass the **same** `language` to the follow-up fetch and keep `format:"plain"` -- offsets are language- and plain-text-specific. They are also specific to the text of that CELEX: offsets from the original act (`"32016R0679"`) do **not** fit the consolidated text, which differs (it usually omits the recitals and merges in amendments). To outline the consolidated text, pass its consolidated CELEX (`"02016R0679-20160504"`, the `consolidated_celex` from `eurlex_consolidated`); those offsets fit `eurlex_fetch` with that CELEX and `eurlex_consolidated` for the same version. Heading recognition covers English, German, and French. For case-law documents (CELEX sector 6, e.g. CJEU judgments) the outline additionally lists numbered paragraphs in judgments, Opinions of the Court and Advocate General opinions as `"Paragraph N"` (level 4); the parser recognizes standalone and inline numbers. Recognition depends on the layout. Verify the text at the returned offset before citing it. Each outline entry has `level` (1=part/title/annex, 2=chapter, 3=section, 4=article/paragraph), `label` (e.g. `"Article 5"`, `"Paragraph 72"`), `title`, and `offset`; `total_headings` is the full count and the list is capped at 300 for very large acts (`truncated=true`).

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | no\* | -- | CELEX identifier, e.g. `"32024R1689"`, or a consolidated CELEX such as `"02016R0679-20160504"` |
| `eli` | string | no\* | -- | European Legislation Identifier, short or full form (a dated ELI names a consolidated version); resolved to a CELEX via Cellar |
| `oj_ref` | string | no\* | -- | Post-2023 Official Journal reference, e.g. `"OJ:L_202401689"`; resolved to a CELEX via Cellar |
| `language` | string | no | `"ENG"` | Language of the document to outline (Cellar 3-letter code); heading labels and offsets are language-specific |

\* Provide exactly one of `celex_id`, `eli`, or `oj_ref`.

### eurlex_summary

Return the EU's own plain-language "summary of legislation" (LEGISSUM) for an act -- a good quick overview before reading the full legal text. Paginated like `eurlex_fetch` (`offset`/`max_chars`/`next_offset`). `total_summaries` is `0` when no summary exists (many acts have none); when several exist, the primary summary's text is returned and the rest are listed in `other_summaries`.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `celex_id` | string | yes | -- | CELEX of the act to summarize, e.g. `"32016R0679"` (GDPR) or `"32022R2065"` (Digital Services Act) |
| `language` | string | no | `"ENG"` | Language of the summary (Cellar 3-letter code); summaries are typically available in all 24 languages |
| `max_chars` | number | no | `20000` | Max characters returned per call (1000-50000) |
| `offset` | number | no | `0` | Character offset into the processed summary, for pagination |

### eurlex_sparql

Expert escape hatch: run a raw, read-only SPARQL query directly against the Cellar endpoint for questions the other tools cannot express. Requires knowledge of the CDM ontology -- call the `eurlex_guide` tool (or use the `eurlex_guide` prompt) for a property cheat sheet. **Read-only:** only `SELECT` and `ASK` are accepted; SPARQL Update and federated `SERVICE` clauses are rejected. A `SELECT` with no top-level `LIMIT` gets a default `LIMIT 50` before any trailing `VALUES` clause; a top-level `LIMIT` above 100 is rejected. The response carries `vars`/`bindings` (SELECT) or `boolean` (ASK) plus `row_count`, `returned_rows`, and a `truncated` flag (bindings are dropped whole to stay within a ~40,000-char budget).

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | yes | -- | A raw SPARQL 1.1 `SELECT`/`ASK` query (10-5000 chars) against the Cellar endpoint |

### eurlex_guide

Returns the EUR-Lex research guide as Markdown: how CELEX numbers are built (legislation and case law), the CDM ontology cheat sheet needed to write `eurlex_sparql` queries, the search strategy, language codes, and limitations. It is the `eurlex_guide` prompt without its per-tool overview, which repeats the tool descriptions; the tool exists because MCP prompts are picked by the user, so a model cannot fetch a prompt by itself. No parameters, no network call. `structuredContent` is `{ guide }`.

In addition, the server sends a short version (tool routing and CELEX numbering, under 2,048 characters) as MCP server `instructions` in its `initialize` response, which clients pass to the model automatically.

## CELEX Number Schema

CELEX identifiers uniquely identify EU legal documents. The format is:

```
[sector][year][type][number]
```

- **Sector** (1 character): `3` = legislation, `5` = preparatory documents, `6` = case law, `7` = national transposition measures, `E` = EFTA documents
- **Year** (4 digits): year of the document (case law: year of the case number, e.g. Google Spain, decided 2014, is C-131/12 → `62012CJ0131`)
- **Type** (1-2 letters): `R` = regulation, `L` = directive, `D` = decision; for case law a court + document code: `CJ` / `TJ` judgment, `CO` / `TO` order, `CC` Advocate General opinion, `CV` Opinion of the Court (`C` = Court of Justice, `T` = General Court)
- **Number**: sequential number (for case law: the case number, padded to 4 digits, e.g. C-131/12 → `62012CJ0131`, T-548/25 → `62025TO0548`)

Examples:

| CELEX | Document |
|-------|----------|
| `32024R1689` | AI Act (Regulation 2024/1689) |
| `32016R0679` | GDPR (Regulation 2016/679) |
| `32022R2065` | Digital Services Act (Regulation 2022/2065) |
| `62014CJ0131` | Court of Justice case C-131/14 |

## Development

### Setup

```bash
git clone https://github.com/Honeyfield-Org/eurlex-mcp-server.git
cd eurlex-mcp-server
pnpm install
pnpm build
```

### Commands

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start dev server with hot reload |
| `pnpm build` | Compile TypeScript |
| `pnpm test` | Run unit tests |
| `pnpm test:watch` | Run tests in watch mode |
| `pnpm test:integration` | Run integration tests (hits real API) |
| `pnpm test:audit` | Run the weekly regression checks against live Cellar data |
| `pnpm benchmark` | Run the [offline cache benchmark](tests/integration/cacheBenchmark.md) |
| `pnpm benchmark:live` | Run the same workflows once against Cellar |
| `pnpm start` | Start production server |

### Testing

```bash
pnpm test              # unit tests
pnpm test:integration  # integration tests (hits real API)
pnpm test:integration tests/integration/effectDates.integration.test.ts  # one file — no "--"
```

The [Cellar live audit](.github/workflows/cellar-audit.yml) runs every Tuesday at
05:17 UTC and can also be started from GitHub Actions. It checks all thirteen tools,
including whether outline offsets lead to the right text and whether date filters
preserve the expected judgments. Pull request checks run offline.

## Limitations

- **Rate limits**: The EUR-Lex Cellar API is public but may throttle excessive requests.
- **Document availability**: Not all documents have full text in all languages.
- **Consolidated versions**: Only available for regulations, directives, and decisions.
- **Response size**: Full text is returned per call in `max_chars` slices (default 20,000 characters) to stay within LLM context limits -- use `offset`/`next_offset` on `eurlex_fetch`/`eurlex_consolidated`/`eurlex_summary` to read the rest.
- **SPARQL timeouts**: Complex queries may occasionally time out on the Cellar endpoint despite the built-in retry with backoff; narrow broad `eurlex_search`/`eurlex_by_eurovoc` queries with `resource_type`. Date filters are available for `eurlex_search` only.
- **Search ordering**: `eurlex_search` results are sorted newest-first within the fetched sample only -- for very broad queries this is not guaranteed to be the single globally newest match.

## Troubleshooting

### A client reports an unsupported draft-07 schema

An older server build may still advertise draft-07. Update the server with
`npx -y eurlex-mcp-server@latest` or pull the current Docker image, then reconnect
the client to refresh its tool list.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, architecture overview, and submission guidelines.

## License

[MIT](LICENSE)
