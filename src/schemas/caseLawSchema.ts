import { z } from 'zod';

import { CELEX_REGEX } from '../constants.js';
import { DEFAULT_LANGUAGE, LANGUAGE_ENUM } from '../languages.js';
import { parseProvision } from '../services/provision.js';

/**
 * European Case Law Identifier, e.g. "ECLI:EU:C:2014:317" (Google Spain) or
 * "ECLI:EU:T:2007:289" (a General Court judgment). Structure:
 * ECLI:{country}:{court}:{year}:{ordinal}. Kept deliberately permissive
 * (any 2-letter country, 1–7 char court code) so valid national ECLIs are not
 * rejected — the value is still matched exactly against the stored
 * `cdm:case-law_ecli` literal and escaped as defense-in-depth.
 *
 * Case-insensitive (`/i`) so lowercase/mixed-case user input validates —
 * Cellar's canonical ECLI literals are always uppercase, so
 * `CellarClient.buildCaseLawQuery` uppercases the value before it enters the
 * SPARQL FILTER; without that normalization a lowercase input would pass
 * validation here but silently match zero rows.
 */
export const ECLI_REGEX = /^ECLI:[A-Z]{2}:[A-Z0-9]{1,7}:\d{4}:[A-Z0-9.]{1,25}$/i;

/** Case-law procedure types (CDM resource-types), plus "any". */
export const CASE_LAW_TYPES = ['JUDG', 'ORDER', 'OPIN_AG', 'any'] as const;

/** Court dimension, mapped to the CDM authoring corporate body in the client. */
export const COURTS = ['COURT_JUSTICE', 'GENERAL_COURT', 'any'] as const;

export const caseLawSchema = z
  .object({
    query: z
      .string()
      .min(3)
      .max(500)
      .optional()
      .describe(
        'Title/party substring (e.g. "Schrems") or CJEU case number (e.g. "C-131/12", "T-548/25", "26/62"). Standalone case numbers resolve directly to substantive ruling CELEX IDs (judgments, orders, AG opinions/views; omitting procedural notices when rulings exist) with automatic fallback to title search (e.g. for a later number in a joined case or a pending case). Title matches are contiguous, case-insensitive, and hyphen-insensitive; CJEU titles begin with a boilerplate prefix ("Judgment of the Court …"), so party names appear after it.',
      ),
    celex_id: z
      .string()
      .regex(CELEX_REGEX)
      .startsWith('6', 'Provide the sector-6 CELEX of a CJEU ruling. Use related_celex for an act.')
      .optional()
      .describe(
        'Sector-6 CELEX identifier of a specific ruling, e.g. "62012CJ0131" (Google Spain).',
      ),
    ecli: z
      .string()
      .regex(ECLI_REGEX)
      .optional()
      .describe('European Case Law Identifier, e.g. "ECLI:EU:C:2014:317" (Google Spain).'),
    related_celex: z
      .string()
      .regex(CELEX_REGEX)
      .optional()
      .describe(
        'CELEX of a legal act (e.g. "32016R0679" for the GDPR); returns the case law that interprets that act.',
      ),
    provision: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'Only with related_celex: restrict to rulings tied to one provision of that act, e.g. "17", "17(1)", "17(1)(b)", "7(f)", "3a", "recital 39", or a Cellar code such as "A17P1LB" (any code from provision_match.provisions works). Matches the provision and everything below it (Article 17 includes 17(1)(b), but not Article 170 or 17a). Dotted numbering such as "17.1" is rejected. Uses Cellar\'s provision tags on both links, so rulings that only cite the provision are included and ranked by relevance (see provision_match). The tags are incomplete: rulings from about the last six months are untagged, some are tagged at article level only or malformed, and Treaty/Charter articles carry none — for completeness, also query without provision.',
      ),
    court: z
      .enum(COURTS)
      .default('any')
      .describe(
        'Court filter: COURT_JUSTICE=Court of Justice, GENERAL_COURT=General Court, any=both.',
      ),
    type: z
      .enum(CASE_LAW_TYPES)
      .default('any')
      .describe(
        'Procedure type filter: JUDG=judgment, ORDER=court order, OPIN_AG=Advocate General opinion, any=all case-law document types (for standalone case-number queries resolved via CELEX, procedural notices are omitted when substantive rulings exist).',
      ),
    language: LANGUAGE_ENUM.default(DEFAULT_LANGUAGE).describe(
      'Language of the title, as a Cellar 3-letter code (any of the 24 official EU languages, e.g. DEU, ENG, FRA, POL, SPA). A ruling with no title in this language yields no result.',
    ),
    limit: z.number().int().min(1).max(50).default(10).describe('Maximum number of results'),
    date_from: z.iso
      .date()
      .optional()
      .describe('Filter from this judgment date onward, format YYYY-MM-DD'),
    date_to: z.iso.date().optional().describe('Filter up to this judgment date, format YYYY-MM-DD'),
  })
  .strict();

export type CaseLawInput = z.infer<typeof caseLawSchema>;

/**
 * Enforces "at least one of query / celex_id / ecli / related_celex". Like
 * metadataInputSchema, this is an object-level invariant that
 * `server.tool(caseLawSchema.shape)` cannot express — the SDK registers only the
 * per-field shape and strips whole-object refinements. The handler
 * (tools/caseLaw.ts) re-validates input against this refined schema via an
 * explicit `.parse()` call to actually enforce the rule. Unlike the fetch/metadata
 * XOR, the four primary inputs here MAY be combined (e.g. query + related_celex),
 * so only the "at least one" lower bound is enforced.
 */
export const caseLawInputSchema = caseLawSchema.superRefine((data, ctx) => {
  const provided = [data.query, data.celex_id, data.ecli, data.related_celex].filter(
    (v) => v !== undefined,
  );
  if (provided.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide at least one search input: query, celex_id, ecli, or related_celex.',
    });
  }
  if (data.provision !== undefined) {
    if (data.related_celex === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['provision'],
        message: 'provision requires related_celex (the act the provision belongs to).',
      });
    }
    if (parseProvision(data.provision) === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['provision'],
        message: `Unrecognised provision "${data.provision}". Use an article such as "17", "17(1)", "17(1)(b)", "7(f)" or "3a", "recital 39", or a Cellar code such as "A17P1LB".`,
      });
    }
  }
});

/** Relevance levels of a provision match, strongest first. */
export const PROVISION_RELEVANCE = ['subject', 'discussed', 'mentioned'] as const;

const provisionMatchSchema = z.object({
  relevance: z
    .enum(PROVISION_RELEVANCE)
    .describe(
      'subject = the ruling is tagged as interpreting the provision or cites it in paragraph 1 (where the Court states what the case concerns); discussed = cited in two or more paragraphs; mentioned = cited in one paragraph only.',
    ),
  relations: z
    .array(z.enum(['interprets', 'cites']))
    .describe('How Cellar links the ruling to the provision'),
  provisions: z
    .array(z.string())
    .describe(
      'Matched Cellar provision codes, e.g. "A17P1LD" = Article 17(1)(d), "A04PT7" = Article 4(7), "C39" = recital 39',
    ),
  citing_paragraphs: z
    .array(z.number().int())
    .describe(
      'Paragraphs of the ruling that cite the provision, ascending (empty if not recorded)',
    ),
});

const caseLawEntrySchema = z.object({
  celex: z.string().describe('Sector-6 CELEX of the ruling'),
  ecli: z.string().describe('ECLI of the ruling, or "" when the work carries none'),
  title: z.string(),
  date: z.string().describe('Judgment date (ISO), or "" when absent'),
  type: z.string().describe('Procedure type, e.g. "JUDG", "ORDER", "OPIN_AG"'),
  eurlex_url: z.string(),
  provision_match: provisionMatchSchema
    .optional()
    .describe('Only when provision was given: how the ruling relates to it'),
});

/** Output of eurlex_case_law: the matching rulings plus their count. */
export const caseLawOutputSchema = z.object({
  results: z.array(caseLawEntrySchema),
  total: z.number().int().describe('Number of entries in `results`'),
  total_matched: z
    .number()
    .int()
    .optional()
    .describe('Only with provision: number of rulings that matched before limit was applied'),
  truncated: z
    .boolean()
    .optional()
    .describe('Only with provision: true if a row cap was reached and matches may be missing'),
});
