import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  structureInputSchema,
  structureSchema,
  structureOutputSchema,
} from '../schemas/structureSchema.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import { cellarDocumentUrl } from '../services/identifiers.js';
import type { StructureResult, ToolResult } from '../types.js';
import { parseOutline, toCallToolResult, toolError } from '../utils.js';

/** Cap on outline entries returned; total_headings still reports the full count. */
const OUTLINE_MAX_ENTRIES = 300;

export async function handleEurlexStructure(input: {
  celex_id?: string;
  eli?: string;
  oj_ref?: string;
  language: string;
}): Promise<ToolResult<StructureResult>> {
  try {
    // `server.tool(structureSchema.shape)` strips the object-level XOR refinement;
    // re-parse against the refined schema so "exactly one identifier" is enforced.
    const parsed = structureInputSchema.parse(input);

    const requestedId = await sharedCellarClient.resolveCelexId(parsed);
    // Outline exactly the plain rendition that eurlex_fetch slices for these offsets.
    const {
      content: plain,
      raw,
      celexId,
      note,
    } = await sharedCellarClient.fetchDocumentWithSource(requestedId, parsed.language, 'plain');
    // Court and AG opinions and views can use dotted markers. In judgments these are often lists.
    const isCaseLaw = celexId.startsWith('6');
    const { entries, total, truncated } = parseOutline(plain, OUTLINE_MAX_ENTRIES, {
      raw,
      numberedParagraphs: /^6\d{4}(?:CC|TC|CP|CV)/.test(celexId) ? 'opinion' : isCaseLaw,
    });

    const result: StructureResult = {
      celex_id: celexId,
      language: parsed.language,
      total_headings: total,
      returned: entries.length,
      truncated,
      total_chars: plain.length,
      outline: entries,
      source_url: cellarDocumentUrl(celexId),
    };

    const notes = note ? [note] : [];
    if (isCaseLaw && !entries.some((entry) => entry.label.startsWith('Paragraph '))) {
      notes.push(
        'No numbered paragraphs were detected in this part of the outline. Read the available text with eurlex_fetch.',
      );
    } else if (entries.length === 0) {
      notes.push(
        'No chapter/section/article/annex headings were detected. The document may be ' +
          'unstructured (e.g. a short decision), available only as PDF, or in a language whose ' +
          'heading words are not recognized (recognition covers EN, DE and FR — try language:"ENG"). ' +
          'The full text is still readable with eurlex_fetch.',
      );
    }
    if (truncated) notes.push(`Outline truncated to ${OUTLINE_MAX_ENTRIES} of ${total} headings.`);
    if (notes.length) result.note = notes.join(' ');

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerStructureTool(server: McpServer): void {
  server.registerTool(
    'eurlex_structure',
    {
      description:
        'Returns the outline of an EU or EFTA document — its chapters, sections, articles and annexes — each with a character offset into the document\'s plain text. Use it as a map for targeted reading: read an article\'s offset from the outline, then call eurlex_fetch(celex_id, format:"plain", offset, max_chars) with that offset to jump straight to that article instead of paging from the top of a long act. Identify the act by celex_id (e.g. "32024R1689"), eli, or oj_ref — provide exactly one. Each outline entry has: level (1=part/title/annex, 2=chapter, 3=section, 4=article), label (e.g. "Article 5", "CHAPTER III"), title (the heading\'s subtitle, e.g. "Prohibited AI practices"), and offset. total_headings is the full count; the returned list is capped at 300 for very large acts (truncated=true). Heading offsets are specific to the chosen language and to plain (tag-stripped) text — pass the SAME language to the follow-up eurlex_fetch call and keep format:"plain". Offsets are also specific to the text of the CELEX they were computed for: the outline of an original act (e.g. "32016R0679") does NOT fit the consolidated text, which differs (consolidated versions usually omit the recitals and merge in amendments). To outline the consolidated text, pass its consolidated CELEX (e.g. "02016R0679-20160504", the consolidated_celex from eurlex_consolidated); those offsets then fit eurlex_fetch with that CELEX and eurlex_consolidated for that same version. Heading recognition covers English, German and French documents. For case-law documents (CELEX sector 6, e.g. CJEU judgments) the outline additionally lists numbered paragraphs in judgments, Opinions of the Court and Advocate General opinions as "Paragraph N" (level 4); detection depends on the layout. For General Court judgments and orders, a 404 triggers a lookup of the _EXT extract. Known extracts carry a note and can skip paragraphs. Pass the returned celex_id to eurlex_fetch.',
      inputSchema: structureSchema.shape,
      outputSchema: structureOutputSchema.shape,
      annotations: {
        title: 'Outline an EU act and locate its articles',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => toCallToolResult(await handleEurlexStructure(params)),
  );
}
