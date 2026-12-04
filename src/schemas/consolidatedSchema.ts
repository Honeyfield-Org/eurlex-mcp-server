import { z } from 'zod';

import { CELEX_REGEX, MAX_CHARS_DEFAULT, MAX_CHARS_LIMIT, MAX_CHARS_MIN } from '../constants.js';
import { DEFAULT_LANGUAGE, LANGUAGE_ENUM } from '../languages.js';

/** True when a "YYYY-MM-DD" string names a real calendar day (rejects 2023-02-29, 2018-04-31). */
function isCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const consolidatedSchema = z
  .object({
    celex_id: z
      .string()
      .regex(CELEX_REGEX)
      .optional()
      .describe(
        'CELEX ID of the original act, e.g. "32016R0679" (GDPR). Alternative to doc_type + year + number — provide exactly one of the two input forms. Must be a sector-3 secondary-law CELEX (pattern 3YYYY[R|L|D]NNNN).',
      ),
    doc_type: z
      .enum(['reg', 'dir', 'dec'])
      .optional()
      .describe(
        'Document type: reg=regulation, dir=directive, dec=decision. Alternative to celex_id — provide together with year and number.',
      ),
    year: z
      .number()
      .int()
      .min(1950)
      .max(2100)
      .optional()
      .describe(
        'Year of the act, e.g. 2024. Required together with doc_type and number when celex_id is not used.',
      ),
    number: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Document number, e.g. 1689. Required together with doc_type and year when celex_id is not used.',
      ),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
      .refine(isCalendarDate, 'date is not a valid calendar date')
      .optional()
      .describe(
        'As-of date (YYYY-MM-DD), e.g. the date of a judgment: returns the consolidated version that applied on that day, i.e. the newest consolidation EUR-Lex holds dated on or before it. Omit for the version that applies today. Future dates are allowed (EUR-Lex publishes some consolidations before they apply).',
      ),
    language: LANGUAGE_ENUM.default(DEFAULT_LANGUAGE).describe(
      'Language of the returned text, as a Cellar 3-letter code (any of the 24 official EU languages, e.g. DEU, ENG, FRA, POL, SPA)',
    ),
    format: z
      .enum(['xhtml', 'plain'])
      .default('xhtml')
      .describe('Output format: xhtml=structured XHTML, plain=text with XHTML tags stripped'),
    max_chars: z
      .number()
      .int()
      .min(MAX_CHARS_MIN)
      .max(MAX_CHARS_LIMIT)
      .default(MAX_CHARS_DEFAULT)
      .describe('Maximum number of characters returned'),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Character offset for pagination (0-based)'),
  })
  .strict();

export type ConsolidatedInput = z.infer<typeof consolidatedSchema>;

/**
 * Enforces "exactly one of celex_id / (doc_type + year + number)". This is an
 * object-level invariant that `server.tool(consolidatedSchema.shape)` cannot
 * express: the SDK only registers the per-field shape and strips refinements
 * on the object as a whole. The handler (tools/consolidated.ts) re-validates
 * input against this refined schema — via an explicit `.parse()` call it
 * documents the reason for — to actually enforce the invariant.
 */
export const consolidatedInputSchema = consolidatedSchema.superRefine((data, ctx) => {
  const hasCelex = data.celex_id !== undefined;
  const tripleFields = [data.doc_type, data.year, data.number];
  const hasAnyTripleField = tripleFields.some((field) => field !== undefined);
  const hasFullTriple = tripleFields.every((field) => field !== undefined);

  if (hasCelex && hasAnyTripleField) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'Provide either celex_id or doc_type + year + number, not both. Pick one input form.',
    });
    return;
  }

  if (!hasCelex && !hasAnyTripleField) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide either celex_id or doc_type + year + number to identify the act.',
    });
    return;
  }

  // Remaining cases: celex-only (valid) or triple-only, full or partial.
  if (hasAnyTripleField && !hasFullTriple) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'doc_type, year, and number must all be provided together.',
    });
  }
});

/** Output of eurlex_consolidated: the merged in-force text plus pagination/ELI info. */
export const consolidatedOutputSchema = z.object({
  doc_type: z.string(),
  year: z.number().int(),
  number: z.number().int(),
  language: z.string(),
  content: z.string().describe('The consolidated text in the requested window/format'),
  truncated: z.boolean().describe('True when more text remains beyond this window'),
  returned_chars: z.number().int().describe('Length of `content`'),
  total_chars: z.number().int().describe('Length of the full processed document'),
  offset: z.number().int().describe('The offset this window was sliced from'),
  next_offset: z
    .number()
    .int()
    .nullable()
    .describe('Offset to request next, or null when there is no more content'),
  eli_url: z
    .string()
    .describe(
      'ELI of the returned consolidated version (the act ELI plus the version date, e.g. "http://data.europa.eu/eli/dir/2015/2366/2025-01-17"); the act ELI when the version is undated',
    ),
  consolidated_celex: z
    .string()
    .describe('Resolved consolidated CELEX, e.g. "02016R0679-20160504"'),
  consolidation_date: z
    .string()
    .nullable()
    .describe(
      'ISO date from the CELEX "-YYYYMMDD" suffix: the date from which the latest amendment included in this version applies. null when absent',
    ),
  as_of_date: z
    .string()
    .describe(
      'The date the version was chosen for: the date input, or today (Brussels) without it',
    ),
  upcoming_consolidation_date: z
    .string()
    .nullable()
    .describe(
      'ISO date of the next consolidation dated after as_of_date, or null when there is none. Without a date input this is a version already published but not applicable yet. Its text is NOT returned.',
    ),
});
