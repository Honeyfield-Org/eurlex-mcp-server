/**
 * MCP server `instructions`, sent to the client in the `initialize` response (#88).
 *
 * Prompts are user-controlled in MCP, so a model rarely sees the `eurlex_guide`
 * prompt; clients do put server instructions into the model's context. This text
 * carries what no single tool description holds: which tool to pick for which
 * question, and how CELEX numbers are built (legislation and case law).
 *
 * Keep it under INSTRUCTIONS_MAX_CHARS: Claude Code cuts server instructions off
 * at 2048 characters without any notice. The full guide stays in the prompt and in
 * the `eurlex_guide` tool. A test checks the length and that every tool is named.
 */
export const INSTRUCTIONS_MAX_CHARS = 2048;

export const SERVER_INSTRUCTIONS = `EUR-Lex research server: EU law from the Publications Office (Cellar). All tools are read-only.

Which tool:
1. Known CELEX, ELI or OJ reference? eurlex_fetch for text, eurlex_metadata for dates, in-force status or judgment details (case language, AG, opinion).
2. eurlex_search matches titles only (contiguous phrase, in the title's language). For topics use eurlex_by_eurovoc (label or URI). No hits: try synonyms or another language.
3. Text in force today, with all amendments merged: eurlex_consolidated; with date (YYYY-MM-DD) the version that applied on that day. Pass its consolidated_celex to eurlex_structure/eurlex_fetch: offsets of the original act do not fit consolidated text.
4. One article of a long act, or paragraph N of a judgment or AG opinion: eurlex_structure for its offset, then eurlex_fetch(format:"plain", offset) in the same language.
5. Court rulings: prefer eurlex_case_law (case number, ECLI, CELEX, party name, or related_celex of the act). Rulings on one article: add provision, e.g. related_celex 32016R0679 + provision "17(1)".
6. Citations, legal basis, amendments: eurlex_citations. Proposals, impact assessments and legislative history: eurlex_preparatory. National measures: eurlex_transposition. Overview: eurlex_summary.
7. Anything else: eurlex_sparql. Call eurlex_guide first for the CDM property cheat sheet.

CELEX numbers:
- Legislation: 3 + year + R (regulation) / L (directive) / D (decision) + 4-digit number, e.g. 32016R0679 GDPR, 32024R1689 AI Act, 32022L2555 NIS2.
- Case law: 6 + year of the case number + document code + 4-digit case number. Codes: CJ / TJ judgment, CO / TO order, CC / TC Advocate General opinion (C = Court of Justice, T = General Court). Examples: judgment C-131/12 -> 62012CJ0131, order T-548/25 -> 62025TO0548. Joined cases or unsure of the code? Look the case number up with eurlex_case_law(query).

Languages are Cellar 3-letter codes (ENG, DEU, FRA, ...). Long texts are paginated: pass the returned next_offset as offset until it is null.`;
