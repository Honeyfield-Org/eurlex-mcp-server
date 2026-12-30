import { z } from 'zod';

/** An explicit strict object also rejects arguments on this parameterless tool. */
export const guideSchema = z.object({}).strict();

/**
 * Output of `eurlex_guide`. The tool takes no input. Like every other tool it
 * declares an outputSchema; the Markdown itself goes into the text content block
 * unchanged, so a model reads it as prose rather than as an escaped JSON string.
 */
export const guideOutputSchema = z.object({
  guide: z
    .string()
    .describe(
      'The research guide as Markdown: CELEX numbering, CDM cheat sheet, search strategy, languages, limitations',
    ),
});
