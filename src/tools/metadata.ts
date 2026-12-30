import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { CELEX_REGEX } from '../constants.js';
import {
  metadataSchema,
  metadataInputSchema,
  metadataOutputSchema,
} from '../schemas/metadataSchema.js';
import { runOptionalQuery, runWithSignal } from '../services/cancellation.js';
import { sharedCellarClient } from '../services/cellarClient.js';
import { mergeEffectDates } from '../services/effectDates.js';
import type { MetadataResult, ToolResult } from '../types.js';
import { toCallToolResult, toolError } from '../utils.js';

export async function handleEurlexMetadata(input: {
  celex_id?: string;
  eli?: string;
  oj_ref?: string;
  language: string;
  include_case_references?: boolean;
}): Promise<ToolResult<MetadataResult>> {
  try {
    const parsed = metadataInputSchema.parse(input);

    // Resolve whichever identifier was given to a CELEX ID (celex_id passes
    // through with no network call; eli/oj_ref are looked up via SPARQL).
    const celexId = await sharedCellarClient.resolveCelexId(parsed);
    // A dated ELI resolves to a consolidated version (e.g. 02015L2366-20250117,
    // issue #86). Its Cellar work carries little of the act's metadata, so
    // point to the act itself instead of returning a sparse result.
    if (!CELEX_REGEX.test(celexId)) {
      throw new Error(
        `The ELI "${parsed.eli ?? ''}" names a consolidated version (${celexId}), not the act. ` +
          'eurlex_metadata describes the act itself: pass its ELI without the date, or its CELEX ID. ' +
          'Read the consolidated text with eurlex_fetch or eurlex_consolidated.',
      );
    }

    // SPARQL (2–10 s) and the REST notice (~0.5 s) run in parallel; the notice
    // and case details are optional — on failure or timeout the SPARQL result
    // stands (dates typed 'unknown') and one stderr line records why.
    const baseQuery = sharedCellarClient.metadataQuery(celexId, parsed.language);
    const optional = <T>(label: string, query: () => Promise<T>): Promise<T | null> =>
      runOptionalQuery(baseQuery, query).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`eurlex_metadata: ${label} unavailable for ${celexId} — ${message}`);
        return null;
      });
    const [base, typedDates, details] = await Promise.all([
      baseQuery,
      optional('Cellar notice', () => sharedCellarClient.effectDatesQuery(celexId)),
      // Fetch details in parallel for judgments and Opinions of the Court.
      /^6\d{4}(?:[CTF]J|CV)/.test(celexId)
        ? optional('Case details', () =>
            sharedCellarClient.judgmentQuery(celexId, parsed.include_case_references),
          )
        : undefined,
    ]);
    const result = mergeEffectDates(base, typedDates);
    // Some CV identifiers refer to orders, e.g. 62015CV0002(02).
    if (details !== undefined && base.resource_type !== 'ORDER') result.case_details = details;
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return toolError(error);
  }
}

export function registerMetadataTool(server: McpServer): void {
  server.registerTool(
    'eurlex_metadata',
    {
      description:
        'Fetches metadata for EU acts and case law. For judgments and Opinions of the Court, case_details gives procedure languages, Advocates General, opinion or view CELEX IDs, judges-rapporteur and court formations. Set include_case_references=true for national decisions and up to 20 literature entries with a total. Missing references mean Cellar has no record and do not rule out other sources. ' +
        'Includes dates (document, entry into force, application, end of validity, transposition), in-force status, authors, legal basis, EuroVoc descriptors and directory codes. date_entry_into_force and date_application are distinct. dates_effect lists every effect date with its type. dates_transposition lists all recorded deadlines. dates_end_of_validity retains concrete dates even when the act has open-ended validity. The title is empty if unavailable in the requested language. Provide exactly one of celex_id (e.g. "62000CJ0112"), eli (e.g. "reg/2016/679" or a full ELI URL) or oj_ref (e.g. "OJ:L_202401689").',
      inputSchema: metadataSchema,
      outputSchema: metadataOutputSchema.shape,
      annotations: {
        title: 'Get EU legal act metadata',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params, { signal }) =>
      toCallToolResult(await runWithSignal(signal, () => handleEurlexMetadata(params))),
  );
}
