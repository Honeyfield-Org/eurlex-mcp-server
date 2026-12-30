import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { preparatorySchema, preparatoryOutputSchema } from '../schemas/preparatorySchema.js';
import { runWithSignal } from '../services/cancellation.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import type { PreparatoryResult, ToolResult } from '../types.js';
import { toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexPreparatory(input: {
  celex_id: string;
  language?: string;
  limit?: number;
}): Promise<ToolResult<PreparatoryResult>> {
  try {
    const parsed = preparatorySchema.parse(input);
    const result = await sharedCellarClient.preparatoryQuery(parsed);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerPreparatoryTool(server: McpServer): void {
  server.registerTool(
    'eurlex_preparatory',
    {
      description:
        'Lists preparatory documents for an adopted EU act by sector-3 CELEX. Finds Commission proposals, impact assessments, and European Parliament and Council positions, oldest first. Pass a returned celex to eurlex_fetch for the text. Coverage is incomplete. Council working documents, trilogue papers and committee reports may be missing.',
      inputSchema: preparatorySchema,
      outputSchema: preparatoryOutputSchema.shape,
      annotations: {
        title: 'Find EU preparatory documents',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params, { signal }) =>
      toCallToolResult(await runWithSignal(signal, () => handleEurlexPreparatory(params))),
  );
}
