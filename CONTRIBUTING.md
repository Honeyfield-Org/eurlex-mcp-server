# Contributing to eurlex-mcp-server

Thank you for your interest in contributing! This guide will help you get started.
`CLAUDE.md` holds the full architecture notes and the Cellar quirks; this file is the
short path from clone to pull request.

## Prerequisites

- **Node.js** >= 20 (CI runs Node 20 and 22)
- **pnpm** (install via `corepack enable`)

## Getting Started

```bash
# Fork and clone the repository
git clone https://github.com/<your-username>/eurlex-mcp-server.git
cd eurlex-mcp-server

# Install dependencies (also installs the Husky git hooks)
pnpm install

# Build (prebuild runs the type check)
pnpm run build

# Run the full gate CI runs
pnpm run check
```

No API key is needed: the EUR-Lex Cellar endpoint is public.

## Architecture Overview

```
src/
  index.ts           # Entry point — stdio transport
  http.ts            # Entry point — Streamable HTTP (Express, one McpServer per session)
  server.ts          # createServer(): server instructions, tool + prompt registration
  instructions.ts    # Short routing text sent as server `instructions` on initialize
  version.ts         # VERSION constant (from package.json)
  constants.ts       # Endpoints, timeouts, cache TTLs, CELEX_REGEX, SPARQL limits
  languages.ts       # The 24 EU languages — single source of truth (LANGUAGE_ENUM, DEFAULT_LANGUAGE)
  countries.ts       # The 27 member states — single source of truth (COUNTRY_ENUM)
  types.ts           # ToolResult<T> + per-tool output/param types
  utils.ts           # processContent, toolError, toCallToolResult, …
  schemas/           # One Zod file per tool: input schema + output schema
  tools/             # Thin handlers — one file per tool (handleEurlexX + registerXTool)
  services/
    cellarClient.ts  # ALL SPARQL + REST calls, retry, TTL caches, escapeSparqlString
    …                # Pure helpers (identifiers, notices, effect dates, TTL cache)
  prompts/
    guide.ts         # GUIDE_TEXT + `eurlex_guide` prompt: CDM cheat sheet + tool overview + search strategy
                     # (src/tools/guide.ts serves the same text as the `eurlex_guide` tool)
```

`src/tools/*` stay **thin**: they validate input, call `sharedCellarClient`, and shape the
result. Network I/O, SPARQL construction, retry and caching belong in `cellarClient.ts`.

**Data flow:**

```
Stdio:  MCP Client → index.ts → server.ts → tools/*.ts → cellarClient.ts → EUR-Lex Cellar API
HTTP:   MCP Client → http.ts  → server.ts → tools/*.ts → cellarClient.ts → EUR-Lex Cellar API
```

## Development Workflow

| Command | Description |
|---------|-------------|
| `pnpm run dev` | Start the stdio server with hot reload (tsx watch) |
| `pnpm run dev:http` | Start the HTTP server with tsx |
| `pnpm run build` | Type-check and compile TypeScript to `dist/` |
| `pnpm run check` | typecheck + typecheck:tests + lint + format:check + unit tests (the CI gate) |
| `pnpm test` | Unit tests with Vitest (fetch is mocked, no network) |
| `pnpm run test:coverage` | Unit tests with V8 coverage report |
| `pnpm run test:integration` | Integration + eval tests against the live Cellar API |
| `pnpm run test:audit` | Run the weekly live regression suite locally |
| `pnpm run inspect` | Manual testing via the MCP Inspector |

## Code Conventions

- **English only** — tool names, descriptions, `.describe()` texts and error messages are English.
- **ESM with `.js` extensions** — relative imports use `.js` extensions (TypeScript ESM, `Node16` resolution).
- **Type imports** — use `import type { ... }` for type-only imports.
- **Strict Zod schemas** — all tool inputs are validated with `.strict()` schemas (no extra properties).
- **Shared enums** — use `LANGUAGE_ENUM` / `DEFAULT_LANGUAGE` and `COUNTRY_ENUM`; never re-declare a language or country list.
- **No `any`** — use `unknown` and narrow with type guards; prefix unused variables with `_`.
- **SPARQL safety** — every user-supplied string interpolated into SPARQL goes through `escapeSparqlString`.

## Formatting & Linting

The project uses:

- **Prettier** — single quotes, trailing commas, semicolons, `printWidth` 100
- **ESLint** — typescript-eslint + import-x (import order is enforced)
- **Husky** — a pre-commit hook runs `lint-staged` (`prettier --write` + `eslint --fix` on staged
  `src/**/*.ts`), a `commit-msg` hook runs commitlint

Before pushing, make sure the CI gate is green:

```bash
pnpm run check
```

## Writing Tests

- **Framework**: Vitest. Write the reproducing or covering test first (TDD).
- **Unit tests**: flat in `tests/`, e.g. `tests/<name>.tool.test.ts` for a handler and
  `tests/<name>Schema.test.ts` for a schema. They never touch the network.
- **Mocking**: mock `sharedCellarClient` from `src/services/cellarClient.js` with `vi.mock`
  (client tests in `tests/cellarClient.*.test.ts` mock `fetch` instead).
- **Integration + eval tests**: `tests/integration/` and `tests/eval/` hit the live Cellar
  endpoint. Run the full suite with `pnpm run test:integration` or select one file with
  `pnpm run test:integration tests/integration/<file>` — do not insert `--` before the path;
  pnpm forwards it and vitest then ignores the filter and runs the whole suite.
- **Weekly audit** runs a subset of these tests serially against Cellar. Add cross-tool
  comparisons to [audit.test.ts](tests/integration/audit.test.ts). Prefer fixed historical
  windows and independent checks such as raw dates or XHTML anchors. Selected lookups
  warn after 3 seconds and searches after 10 seconds. Failed assertions, endpoint errors
  and test timeouts fail the run. Repeated failures stop the audit early, so a failed
  report may cover only part of the suite. Check the log in the `cellar-audit` artifact
  if the test step timed out before writing JUnit results. Rerun the affected file to
  distinguish an outage from a regression.
- **Coverage floor** is enforced in `vitest.config.ts`; a PR must not lower it.

Example handler test:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFindThing } = vi.hoisted(() => ({ mockFindThing: vi.fn() }));

vi.mock('../src/services/cellarClient.js', () => ({
  CellarClient: vi.fn(),
  sharedCellarClient: { findThing: mockFindThing },
}));

import { handleEurlexMyTool } from '../src/tools/myTool.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleEurlexMyTool()', () => {
  it('returns results for valid input', async () => {
    mockFindThing.mockResolvedValueOnce([/* … */]);
    const result = await handleEurlexMyTool({ celex_id: '32016R0679', language: 'ENG' });
    expect(result.isError).toBeUndefined();
  });
});
```

## Adding a New Tool

Follow the schema → client → handler → registration → docs chain:

1. **Schema** in `src/schemas/<name>Schema.ts` — a `.strict()` input schema and an output
   schema:

   ```typescript
   import { z } from 'zod';

   import { CELEX_REGEX } from '../constants.js';
   import { DEFAULT_LANGUAGE, LANGUAGE_ENUM } from '../languages.js';

   export const myToolSchema = z
     .object({
       celex_id: z.string().regex(CELEX_REGEX).describe('CELEX identifier, e.g. "32016R0679"'),
       language: LANGUAGE_ENUM.default(DEFAULT_LANGUAGE).describe('Cellar 3-letter language code'),
     })
     .strict();

   export const myToolOutputSchema = z.object({
     celex_id: z.string(),
     // …
   });
   ```

   Object-level rules ("exactly one of …") go in a `superRefine`; the SDK strips it, so the
   handler must re-validate with an explicit `.parse()`.

2. **Client method** in `src/services/cellarClient.ts` — build the SPARQL/REST call there,
   escape user strings with `escapeSparqlString` (plus `escapeRegexMetachars` inside a
   `REGEX(...)`). Check any new or changed Cellar query against the live endpoint before
   release: unit tests mock `fetch` and cannot catch a query that times out.

3. **Handler + registration** in `src/tools/<name>.ts`:

   ```typescript
   import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

   import { myToolOutputSchema, myToolSchema } from '../schemas/myToolSchema.js';
   import { sharedCellarClient } from '../services/cellarClient.js';
   import type { MyToolResult, ToolResult } from '../types.js';
   import { toCallToolResult, toolError } from '../utils.js';

   export async function handleEurlexMyTool(input: {
     celex_id: string;
     language: string;
   }): Promise<ToolResult<MyToolResult>> {
     try {
       const result = await sharedCellarClient.findThing(input.celex_id, input.language);
       return {
         content: [{ type: 'text' as const, text: JSON.stringify(result) }],
         structuredContent: result,
       };
     } catch (error) {
       return toolError(error);
     }
   }

   export function registerMyTool(server: McpServer): void {
     server.registerTool(
       'eurlex_my_tool',
       {
         description: 'Self-contained description: what it returns, inputs, when to use another tool.',
         inputSchema: myToolSchema.shape,
         outputSchema: myToolOutputSchema.shape,
         annotations: {
           title: 'Short display title',
           readOnlyHint: true,
           destructiveHint: false,
           idempotentHint: true,
           openWorldHint: true,
         },
       },
       async (params) => toCallToolResult(await handleEurlexMyTool(params)),
     );
   }
   ```

   Tools that call Cellar set `openWorldHint: true`; only a static tool such as `eurlex_guide`
   sets it to `false`. Use `server.registerTool(...)`; the older `server.tool(...)` overloads are deprecated in
   the MCP SDK.

4. **Register** the tool in `createServer()` in `src/server.ts`.

5. **Sync the docs by hand** — an LLM picks a tool from its description alone, so keep the
   description self-contained, then update:
   - the `eurlex_guide` prompt (`src/prompts/guide.ts`),
   - the server instructions (`src/instructions.ts`, routing only, under 2048 characters),
   - `README.md` (tool reference) and the tool table in `CLAUDE.md`.

   `tests/instructions.test.ts` fails if a registered tool is missing from the server
   instructions or the instructions grow past 2048 characters.

   Then add tests for the schema and the handler (see above).

## Submitting Changes

1. **Create a branch** from `main`:
   ```bash
   git checkout -b feat/my-change
   ```

2. **Run the CI gate** before pushing:
   ```bash
   pnpm run check
   ```

3. **Use conventional commits** (enforced by commitlint):
   - `feat: add new tool for ...`
   - `fix: handle empty SPARQL response`
   - `docs: update README`
   - `refactor: extract shared query builder`
   - `test: add coverage for citations tool`
   - `chore: update dependencies`

4. **Open a Pull Request** against `main` with a clear description of what changed and why.
   Feature and fix PRs do not bump the version; releases are separate.

## Releasing

Maintainers release in two steps:

1. A **version-bump PR** (the `version` in `package.json`) merged into `main` like any other change.
2. A **`v*` tag** on that commit, pushed to GitHub. `release.yml` then creates the GitHub
   Release, publishes to npm via Trusted Publishing (OIDC, no token), builds the Docker image
   and deploys it; the deploy step verifies the live version.

## Questions?

Open an issue on [GitHub](https://github.com/Honeyfield-Org/eurlex-mcp-server/issues) — we are happy to help.
