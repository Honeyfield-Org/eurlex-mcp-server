import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { eurovocSchema, eurovocOutputSchema } from '../schemas/eurovocSchema.js';
import { runWithSignal } from '../services/cancellation.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import type { EurovocToolOutput, ToolResult } from '../types.js';
import { toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexByEurovoc(input: {
  concept: string;
  resource_type: string;
  language: string;
  limit: number;
}): Promise<ToolResult<EurovocToolOutput>> {
  try {
    const concept = await sharedCellarClient.resolveEurovocConcept(input.concept, input.language);
    if (!concept) {
      return {
        content: [
          {
            type: 'text',
            text:
              `No unique EuroVoc match for "${input.concept}". Use the full preferred label in any ` +
              'of the 24 official EU languages (e.g. "artificial intelligence") or a EuroVoc URI ' +
              '(e.g. "https://eurovoc.europa.eu/3030"). Labels of up to three characters must match exactly.',
          },
        ],
        structuredContent: { results: [], total: 0 },
      };
    }

    const results = await sharedCellarClient.eurovocQuery(
      concept.uri,
      input.resource_type,
      input.language,
      input.limit,
    );
    const output: EurovocToolOutput = { concept, results, total: results.length };
    const text = results.length
      ? JSON.stringify(output)
      : `No results for EuroVoc concept "${input.concept}". Selected concept ${JSON.stringify(concept)}`;

    return {
      content: [{ type: 'text', text }],
      structuredContent: output,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerEurovocTool(server: McpServer): void {
  server.registerTool(
    'eurlex_by_eurovoc',
    {
      description:
        'Searches EU legal acts by EuroVoc thematic concept — the right tool for "documents about X" when the term may not appear in the title. Accepts a concept label in any official EU language (e.g. "artificial intelligence") or an HTTP(S) EuroVoc URI. Returns the selected URI, preferred label, match method and one result per CELEX. Tries the request language first, then other languages. Labels of up to three characters require an exact match. For ambiguous terms, use a full preferred label or URI.',
      inputSchema: eurovocSchema,
      outputSchema: eurovocOutputSchema.shape,
      annotations: {
        title: 'Search EU law by topic',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params, { signal }) =>
      toCallToolResult(await runWithSignal(signal, () => handleEurlexByEurovoc(params))),
  );
}
