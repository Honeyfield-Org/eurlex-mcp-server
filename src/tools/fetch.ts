import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { fetchSchema, fetchInputSchema, fetchOutputSchema } from '../schemas/fetchSchema.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import { cellarDocumentUrl } from '../services/identifiers.js';
import type { FetchResult, ToolResult } from '../types.js';
import { sliceContent, toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexFetch(input: {
  celex_id?: string;
  eli?: string;
  oj_ref?: string;
  language: string;
  format: 'plain' | 'xhtml';
  max_chars: number;
  offset: number;
}): Promise<ToolResult<FetchResult>> {
  try {
    // `server.tool(fetchSchema.shape)` registers only the per-field shape; the
    // "exactly one of celex_id/eli/oj_ref" XOR is an object-level refinement that
    // gets stripped there. Re-parse against the refined schema so it is enforced.
    const parsed = fetchInputSchema.parse(input);

    // Resolve whichever identifier was given to a CELEX ID (celex_id passes
    // through with no network call; eli/oj_ref are looked up via SPARQL).
    const requestedId = await sharedCellarClient.resolveCelexId(parsed);

    const {
      content: document,
      celexId,
      note,
    } = await sharedCellarClient.fetchDocumentWithSource(
      requestedId,
      parsed.language,
      parsed.format,
    );
    const { content, truncated, returned_chars, total_chars, offset, next_offset } = sliceContent(
      document,
      parsed.max_chars,
      parsed.offset,
    );

    const result: FetchResult = {
      celex_id: celexId,
      language: parsed.language,
      content,
      truncated,
      returned_chars,
      total_chars,
      offset,
      next_offset,
      source_url: cellarDocumentUrl(celexId),
      ...(note && { note }),
    };

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerFetchTool(server: McpServer): void {
  server.registerTool(
    'eurlex_fetch',
    {
      description:
        'Fetches EU and EFTA documents. For General Court judgments and orders, a 404 triggers a lookup of the _EXT extract. Known extracts carry a note and may omit paragraphs. Use the returned celex_id for subsequent pages. Identify it by celex_id (e.g. "32024R1689"), by eli (e.g. "reg/2016/679" or a full ELI URL), or by oj_ref (post-2023 Official Journal reference, e.g. "OJ:L_202401689") — provide exactly one. A celex_id or eli identifies the original Official Journal text; for a consolidated version pass its CELEX (e.g. "02016R0679-20160504", the consolidated_celex from eurlex_consolidated) or its dated ELI. For multipart proposals, plain combines the text and xhtml returns successive markup documents separated by a blank line. Paginate long documents with offset and max_chars: pass the previous response\'s next_offset to continue reading until it is null.',
      inputSchema: fetchSchema.shape,
      outputSchema: fetchOutputSchema.shape,
      annotations: {
        title: 'Fetch EU or EFTA document text',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => toCallToolResult(await handleEurlexFetch(params)),
  );
}
