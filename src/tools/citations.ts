import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { citationsSchema, citationsOutputSchema } from '../schemas/citationsSchema.js';
import { runWithSignal } from '../services/cancellation.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import type { CitationsResult, ToolResult } from '../types.js';
import { toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexCitations(input: {
  celex_id: string;
  language: string;
  direction: 'cites' | 'cited_by' | 'both';
  limit: number;
}): Promise<ToolResult<CitationsResult>> {
  try {
    const result = await sharedCellarClient.citationsQuery(
      input.celex_id,
      input.language,
      input.direction,
      input.limit,
    );

    if (result.citations.length === 0) {
      // `result` is a well-formed CitationsResult with an empty list and
      // zeroed counts — it satisfies the outputSchema, so emit it structured.
      return {
        content: [
          { type: 'text' as const, text: `No citations found for CELEX: ${input.celex_id}` },
        ],
        structuredContent: result,
      };
    }

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerCitationsTool(server: McpServer): void {
  server.registerTool(
    'eurlex_citations',
    {
      description:
        'Finds citation relationships for an EU legal act: cites/cited_by, amends/amended_by, based_on/basis_for, repeals/repealed_by. Each CELEX and relationship pair appears once. counts reports entries returned per direction. truncated is true for omitted matches, false for a complete direction and null for an unrequested direction. direction="both" splits the limit evenly, giving the extra slot to cites. Unused slots stay empty except at limit 1, which returns an incoming match if there are no outgoing matches.',
      inputSchema: citationsSchema,
      outputSchema: citationsOutputSchema.shape,
      annotations: {
        title: 'Find EU legal act citations',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params, { signal }) =>
      toCallToolResult(await runWithSignal(signal, () => handleEurlexCitations(params))),
  );
}
