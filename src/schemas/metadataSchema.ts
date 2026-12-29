import { z } from 'zod';

import { CELEX_REGEX } from '../constants.js';
import { DEFAULT_LANGUAGE, LANGUAGE_ENUM } from '../languages.js';

export const metadataSchema = z
  .object({
    celex_id: z
      .string()
      .regex(CELEX_REGEX)
      .optional()
      .describe(
        'CELEX identifier, e.g. "32024R1689" (AI Act) or "E2007C0660" (EFTA). Provide exactly one of celex_id, eli, or oj_ref.',
      ),
    eli: z
      .string()
      .min(1)
      .optional()
      .describe(
        'European Legislation Identifier (ELI), including EUR-Lex /eli/ links, e.g. "reg/2016/679" or "http://data.europa.eu/eli/reg/2016/679/oj" (GDPR). Resolved to a CELEX ID via Cellar. Provide exactly one of celex_id, eli, or oj_ref.',
      ),
    oj_ref: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Official Journal reference in the post-2023 scheme, e.g. "OJ:L_202401689" (AI Act). Resolved to a CELEX ID via Cellar. Provide exactly one of celex_id, eli, or oj_ref.',
      ),
    language: LANGUAGE_ENUM.default(DEFAULT_LANGUAGE).describe(
      'Language of the title and EuroVoc labels, as a Cellar 3-letter code (any of the 24 official EU languages, e.g. DEU, ENG, FRA, POL, SPA)',
    ),
    include_case_references: z
      .boolean()
      .default(false)
      .describe(
        'For judgments and Opinions of the Court, include national decision references and the first 20 literature entries with the total number recorded by Cellar.',
      ),
  })
  .strict();

export type MetadataInput = z.infer<typeof metadataSchema>;

/**
 * Enforces "exactly one of celex_id / eli / oj_ref". Like consolidatedInputSchema,
 * this is an object-level invariant that `server.tool(metadataSchema.shape)` cannot
 * express — the SDK registers only the per-field shape and strips whole-object
 * refinements. The handler (tools/metadata.ts) re-validates input against this
 * refined schema via an explicit `.parse()` call to actually enforce the XOR.
 */
export const metadataInputSchema = metadataSchema.superRefine((data, ctx) => {
  const provided = [data.celex_id, data.eli, data.oj_ref].filter((v) => v !== undefined);
  if (provided.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide exactly one identifier: celex_id, eli, or oj_ref.',
    });
  } else if (provided.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide only one identifier (celex_id, eli, or oj_ref), not several.',
    });
  }
});

const judgmentSchema = z.object({
  procedure_languages: z
    .array(z.string())
    .describe(
      'Procedure language codes recorded by Cellar, independent of the requested title language. Opinions of the Court may list many languages.',
    ),
  advocates_general: z.array(z.string()),
  opinion_celex_ids: z
    .array(z.string())
    .describe('CELEX IDs of Advocate General opinions or views for eurlex_fetch'),
  judges_rapporteur: z.array(z.string()),
  court_formations: z.array(z.string()).describe('Cellar court formation codes'),
  national_decisions: z
    .array(z.string())
    .optional()
    .describe('National decision references and notes with the original Cellar markers'),
  literature: z.array(z.string()).optional(),
  literature_total: z.number().int().optional(),
  literature_truncated: z.boolean().optional(),
});

export const effectDateSchema = z.object({
  date: z.string().describe('ISO date'),
  type: z
    .enum(['entry_into_force', 'application', 'partial_application', 'unknown'])
    .describe(
      'entry_into_force: the act entered into force; application: the act (or its remaining provisions) starts to apply; partial_application: only some provisions start to apply (see note); unknown: the type of this date could not be determined, either because the Cellar notice did not state one for it or because the notice was unavailable',
    ),
  note: z
    .string()
    .nullable()
    .describe(
      'Cellar annotation, e.g. "Date pub. +20 See Art 99" or "Partial application See Art 113(a)"; null when absent',
    ),
});

/**
 * Output of eurlex_metadata. Dates and in_force are nullable: Cellar frequently
 * omits them, and date_end_of_validity is also nulled when it is the "9999-12-31"
 * open-ended sentinel. The array fields are always present (empty when none).
 */
export const metadataOutputSchema = z.object({
  celex_id: z.string(),
  title: z.string().describe('Title in the requested language, or "" if unavailable'),
  date_document: z.string().nullable().describe('ISO date, or null when absent'),
  date_entry_into_force: z
    .string()
    .nullable()
    .describe(
      'ISO date the act entered into force, or null when absent. Distinct from date_application: e.g. the GDPR entered into force on 2016-05-24 but applies from 2018-05-25. See dates_effect for every date Cellar holds.',
    ),
  date_application: z
    .string()
    .nullable()
    .describe(
      'ISO date from which the act (or its remaining provisions) applies, or null when the act has no separate application date or the type could not be determined',
    ),
  dates_effect: z
    .array(effectDateSchema)
    .describe(
      'All entry-into-force and application dates Cellar holds for the act, ascending, each with its type and article note. Empty when Cellar holds none.',
    ),
  date_end_of_validity: z
    .string()
    .nullable()
    .describe('ISO date, or null when absent or the open-ended 9999-12-31 sentinel'),
  in_force: z.boolean().nullable().describe('In-force status, or null when unknown'),
  date_transposition: z.string().nullable().describe('ISO date, or null when absent'),
  resource_type: z.string(),
  authors: z.array(z.string()),
  eurovoc_concepts: z.array(z.string()),
  directory_codes: z
    .array(z.string())
    .describe('Directory-code entries as "{code}: {label}", or the bare code when unlabelled'),
  legal_basis: z.array(z.string()).describe('CELEX IDs of the acts this act is based on'),
  case_details: judgmentSchema
    .nullable()
    .optional()
    .describe(
      'Judgments and Opinions of the Court only. Null if the lookup failed. Empty lists mean no data recorded by Cellar.',
    ),
  eurlex_url: z.string(),
});
