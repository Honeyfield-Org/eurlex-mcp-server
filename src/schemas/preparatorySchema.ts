import { z } from 'zod';

import { CELEX_REGEX } from '../constants.js';
import { DEFAULT_LANGUAGE, LANGUAGE_ENUM } from '../languages.js';

export const preparatorySchema = z
  .object({
    celex_id: z
      .string()
      .regex(CELEX_REGEX)
      .startsWith('3', 'Provide the sector-3 CELEX of the adopted act.')
      .describe('Sector-3 CELEX of the adopted act, e.g. "32016R0679" for the GDPR'),
    language: LANGUAGE_ENUM.default(DEFAULT_LANGUAGE).describe(
      'Cellar language code for the EUR-Lex links only, e.g. DEU or ENG',
    ),
    limit: z.number().int().min(1).max(100).default(20).describe('Maximum number of documents'),
  })
  .strict();

export type PreparatoryInput = z.infer<typeof preparatorySchema>;

const preparatoryEntrySchema = z.object({
  celex: z.string().describe('Sector-5 CELEX to pass to eurlex_fetch'),
  type: z.string().describe('Cellar resource type, or "" when absent'),
  date: z.string().describe('ISO document date, or "" when absent'),
  eurlex_url: z.string(),
});

export const preparatoryOutputSchema = z.object({
  celex_id: z.string().describe('CELEX of the adopted act'),
  results: z
    .array(preparatoryEntrySchema)
    .describe('Distinct documents ordered by date, then CELEX'),
  returned: z.number().int().describe('Number of documents in results'),
  truncated: z.boolean().describe('True if more documents matched than the requested limit'),
});
