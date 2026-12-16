import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  caseLawSchema,
  caseLawInputSchema,
  caseLawOutputSchema,
} from '../schemas/caseLawSchema.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import { parseProvision, provisionLabel } from '../services/provision.js';
import type { CaseLawResult, ToolResult } from '../types.js';
import { toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexCaseLaw(input: {
  query?: string;
  celex_id?: string;
  ecli?: string;
  related_celex?: string;
  provision?: string;
  court: string;
  type: string;
  language: string;
  limit: number;
  date_from?: string;
  date_to?: string;
}): Promise<ToolResult<CaseLawResult>> {
  try {
    // `server.tool(caseLawSchema.shape)` registers only the per-field shape; the
    // "at least one of query/celex_id/ecli/related_celex" rule is an object-level
    // refinement stripped there. Re-parse against the refined schema to enforce it.
    const parsed = caseLawInputSchema.parse(input);

    const result = await sharedCellarClient.caseLawQuery({
      query: parsed.query,
      celex_id: parsed.celex_id,
      ecli: parsed.ecli,
      related_celex: parsed.related_celex,
      provision: parsed.provision,
      court: parsed.court,
      type: parsed.type,
      language: parsed.language,
      limit: parsed.limit,
      date_from: parsed.date_from,
      date_to: parsed.date_to,
    });

    if (result.results.length === 0) {
      // `result` is a well-formed CaseLawResult with an empty list — emit it structured.
      // With a provision, say which one was searched and that the tags are incomplete.
      const provision = parsed.provision ? parseProvision(parsed.provision) : null;
      const text = provision
        ? `No case law tagged with ${provisionLabel(provision)} of ${parsed.related_celex} found for the given criteria. Cellar's provision tags are incomplete (recent rulings carry none); try again without provision.`
        : 'No case law found for the given criteria.';
      return {
        content: [{ type: 'text' as const, text }],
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

export function registerCaseLawTool(server: McpServer): void {
  server.registerTool(
    'eurlex_case_law',
    {
      description:
        'Finds Court of Justice of the EU (CJEU) case law — judgments (JUDG), orders (ORDER), and Advocate General opinions (OPIN_AG) of the Court of Justice and the General Court. Look up rulings four ways (at least one required, combinable): query=case number (e.g. "C-131/12", "T-548/25", "26/62") or title/party substring (e.g. "Schrems"), celex_id=a sector-6 CELEX (e.g. "62012CJ0131"), ecli=a European Case Law Identifier (e.g. "ECLI:EU:C:2014:317"), or related_celex=a legal act\'s CELEX (e.g. "32016R0679") to get the case law interpreting that act. With related_celex, provision narrows to one article, paragraph, point or recital (e.g. "17", "17(1)(b)", "recital 39"); this also returns rulings that only cite it, ranked by provision_match.relevance (subject > discussed > mentioned) with the citing paragraphs — Cellar\'s provision tags are incomplete and missing for rulings of about the last six months. Narrow with court (COURT_JUSTICE/GENERAL_COURT), type, language, and inclusive date_from/date_to. Joined cases also accept citations such as "Rs. C–594/2012". For case law prefer this tool over eurlex_search: it is scoped to case law and understands ECLIs and act-to-case-law relations. Each hit returns celex, ecli, title, date, type, and eurlex_url (plus provision_match when provision is set; the result then also has total_matched and truncated).',
      inputSchema: caseLawSchema.shape,
      outputSchema: caseLawOutputSchema.shape,
      annotations: {
        title: 'Find CJEU case law',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => toCallToolResult(await handleEurlexCaseLaw(params)),
  );
}
