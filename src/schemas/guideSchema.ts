import { z } from 'zod';

/**
 * Input of `eurlex_guide`: none. Declared explicitly so tools/list builds its input schema
 * through the same Zod-to-JSON-Schema path as every other tool (schemaDialectShim and its
 * tests rely on that). Like everywhere else, only `.shape` is registered, so the SDK does
 * not enforce `.strict()`: unknown arguments are dropped, not rejected.
 */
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
