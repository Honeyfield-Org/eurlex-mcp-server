import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { GUIDE_TEXT } from '../prompts/guide.js';
import { guideOutputSchema, guideSchema } from '../schemas/guideSchema.js';
import type { GuideResult, ToolResult } from '../types.js';
import { toCallToolResult } from '../utils.js';

/**
 * Returns the research guide (#88). The same text is the `eurlex_guide` prompt,
 * but prompts are user-controlled in MCP and a model cannot fetch one itself; a
 * tool it can. No input and no network call. The text block carries the Markdown
 * as-is (not JSON-encoded) so the model reads it as prose; structuredContent
 * carries the same text for clients that validate against the outputSchema.
 */
export function handleEurlexGuide(): ToolResult<GuideResult> {
  return {
    content: [{ type: 'text' as const, text: GUIDE_TEXT }],
    structuredContent: { guide: GUIDE_TEXT },
  };
}

export function registerGuideTool(server: McpServer): void {
  server.registerTool(
    'eurlex_guide',
    {
      description:
        'Returns the EUR-Lex research guide as Markdown: what each tool is for, the search strategy, how CELEX numbers are built (legislation and case law), language codes, and the CDM ontology cheat sheet (prefixes and properties) needed to write eurlex_sparql queries. Call it before writing a SPARQL query. Takes no input and makes no network call.',
      inputSchema: guideSchema.shape,
      outputSchema: guideOutputSchema.shape,
      annotations: {
        title: 'Read the EUR-Lex research guide',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    () => toCallToolResult(handleEurlexGuide()),
  );
}
