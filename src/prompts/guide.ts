import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

/** The full research guide. Served by the `eurlex_guide` prompt and the `eurlex_guide` tool. */
export const GUIDE_TEXT = `# EUR-Lex Research Guide

## Available tools

### eurlex_search — Title search
Searches EU legal acts by title substring (contiguous phrase, case-insensitive — not tokenized full-text search). Supports filtering by resource_type, date_from/date_to, and language. Broad single-word queries over common terms can be slow against the Cellar SPARQL endpoint; narrow with resource_type or a date range if a search times out. Results are newest-first within the fetched sample, not necessarily the globally newest match for very broad queries.

### eurlex_fetch — Document text
Fetches EU and EFTA documents. Identify it by celex_id, eli (short form "reg/2016/679" or full "http://data.europa.eu/eli/reg/2016/679/oj"), or oj_ref (post-2023 Official Journal reference, e.g. "OJ:L_202401689") — provide exactly one; eli/oj_ref are resolved to a CELEX via Cellar. A plain CELEX or ELI gives the original OJ text; for a consolidated version pass its CELEX (e.g. "02016R0679-20160504", the consolidated_celex from eurlex_consolidated) or its dated ELI (e.g. "http://data.europa.eu/eli/dir/2015/2366/2025-01-17"; resolves only on an exact consolidation date). Multipart proposals include their listed annexes. For General Court judgments and orders, eurlex_fetch and eurlex_structure try the _EXT extract after a 404. Check note for known extracts and use the returned celex_id for subsequent pages. Paginate long documents with offset and max_chars — pass the previous response's next_offset to continue reading until it is null.

### eurlex_metadata — Metadata lookup
Returns dates (document, entry into force, application, end of validity, transposition), in-force status, authors, legal basis (CELEX IDs of the acts it is based on), EuroVoc descriptors, and directory codes. date_entry_into_force ≠ date_application (GDPR: in force 2016-05-24, applies from 2018-05-25); dates_effect lists every effect date with its type, including partial-application dates for staggered acts such as the AI Act. dates_transposition contains all recorded deadlines. date_transposition is the earliest. dates_end_of_validity keeps concrete dates even if an open-ended marker makes date_end_of_validity null. Check the act for the scope of each date. If the requested translation is missing, the title is empty and work metadata remains available. Identify the act by celex_id, eli, or oj_ref (exactly one) — same identifier inputs as eurlex_fetch.

For judgments and Opinions of the Court (CV), case_details lists procedure languages, Advocates General, opinion CELEX IDs, judges-rapporteur and court formations. Pass an opinion CELEX to eurlex_fetch. Set include_case_references=true for national decisions and up to 20 literature entries with the total recorded by Cellar. Coverage is incomplete.

### eurlex_citations — Citations & relationships
Use cites for outgoing references and cited_by for incoming references. Both directions include legal bases and amendments. With direction="both", the limit is split evenly and cites gets any extra slot. counts gives the number returned per direction. truncated signals omitted matches and is null for a direction you did not request.

### eurlex_preparatory — Legislative history
Pass an adopted act's sector-3 celex_id to find its proposal, impact assessments, opinions and Parliament and Council positions. Results are ordered by date and CELEX. Pass each celex unchanged to eurlex_fetch. Council working documents, trilogue papers and committee reports may be missing.

### eurlex_by_eurovoc — Thematic search
Searches legal acts by EuroVoc concept. Finds documents that don't have the search term in their title — the right tool for "documents about X". Accepts a label ("artificial intelligence") or an HTTP or HTTPS URI ("https://eurovoc.europa.eu/3030"). Each CELEX appears once. Inspect concept.uri, concept.label and concept.match before using the results. Labels with up to three characters require an exact match. For ambiguous terms supply the full preferred label or URI.

### eurlex_consolidated — Consolidated version
Fetches the newest consolidation linked to the act on or before date (YYYY-MM-DD, default today). A consolidation is dated from the day its latest included amendment applies. Cellar links may be incomplete. Use consolidated_celex if eli_url is null. EUR-Lex does not consolidate every change: where exactness matters, compare consolidation_date with the amending acts (eurlex_citations). as_of_date echoes the date used. Consolidations dated in the future are not returned as today's text (a future date can select them); the next one's date is in upcoming_consolidation_date. The consolidation date does not tell whether the act itself already applied on that day (the consolidated GDPR is dated 2016-05-04, the GDPR applies from 2018-05-25); consolidated texts are documentation only. Pass the returned consolidated_celex to eurlex_structure/eurlex_fetch to outline it or jump to an article. Identify the act with celex_id (e.g. "32016R0679") OR with doc_type + year + number — provide exactly one of the two. celex_id must be a sector-3 secondary-law CELEX (3YYYY[R|L|D]NNNN). Paginate with offset and max_chars like eurlex_fetch.

### eurlex_case_law — CJEU case law
Searches EU court rulings — judgments (JUDG), orders (ORDER) and Advocate General opinions (OPIN_AG) of the Court of Justice and the General Court. Provide at least one of: query (case number such as "C-131/12", "T-548/25", or pre-1989 "26/62" — resolved directly via CELEX with automatic title-search fallback for joined cases, including inputs like "Rs. C–594/2012" — or a title/party substring, hyphen-insensitive; CJEU titles begin with a "Judgment of the Court …" boilerplate prefix, so party names appear after it), celex_id (a sector-6 ruling CELEX, e.g. "62012CJ0131" Google Spain), ecli (e.g. "ECLI:EU:C:2014:317"), or related_celex (a sector-3 act CELEX → the case law that interprets it, e.g. "32016R0679" → GDPR case law). With related_celex, provision narrows to one article, paragraph, point or recital ("17", "17(1)(b)", "7(f)", "3a", "recital 39"); it also returns rulings that only cite the provision, ranked by provision_match.relevance (subject = interprets it or cites it in paragraph 1; discussed = 2+ paragraphs; mentioned = 1) with the citing paragraphs; total_matched counts all matching rulings. Reuse provision_match.provisions codes as provision. A06P1L2LF keeps subparagraph 2. Use 6(1)(f) to include other subparagraphs. Check note for incomplete joined-case searches. Cellar's provision tags are incomplete (none for rulings of about the last six months, none on Treaty/Charter articles) — also query without provision for completeness. Optional filters: court (COURT_JUSTICE | GENERAL_COURT | any), type (JUDG | ORDER | OPIN_AG | any), language, inclusive date_from/date_to, limit. For case law prefer this tool over eurlex_search: it understands ECLIs and act-to-case-law relations.

### eurlex_transposition — National transposition measures (NIM)
Lists the national implementing measures member states enacted to transpose an EU directive — the answer to "how did member state X implement directive Y", for compliance tracking. Input celex_id is the directive's sector-3 CELEX (e.g. "32022L2555" NIS2, "31995L0046" Data Protection Directive); optionally filter by country (2-letter member-state code, e.g. "DE", "FR"). Each measure's title is stored in that member state's own official language and returned as-is (this tool does not translate titles). total_found is null if the count is unavailable or inconsistent. results is capped at limit. Regulations and decisions generally have no NIMs.

### eurlex_structure — Document outline
Returns the outline (table of contents) of an act — its chapters, sections, articles and annexes — each with a character offset into the document's plain text. Identify the act by celex_id, eli, or oj_ref (exactly one); celex_id may also be a consolidated CELEX (e.g. "02016R0679-20160504"). Use it as a map for targeted reading: read an article's offset from the outline, then call eurlex_fetch(celex_id, format:"plain", offset, max_chars) with that offset to jump straight to that article instead of paging from the top of a long act. Pass the SAME language to the follow-up fetch and keep format:"plain" — offsets are specific to the chosen language and to plain (tag-stripped) text. They are also specific to the text of that CELEX: offsets from the original act (e.g. "32016R0679") do NOT fit the consolidated text, which differs (it usually omits the recitals and merges in amendments). For the consolidated text, outline its consolidated CELEX; those offsets fit eurlex_fetch with that CELEX and eurlex_consolidated for the same version. Heading recognition covers English, German and French. For case-law documents (CELEX sector 6, e.g. CJEU judgments) the outline also lists numbered paragraphs in judgments, Opinions of the Court and Advocate General opinions as "Paragraph N" (level 4). Detection depends on the layout and can miss paragraphs. Verify the text at the returned offset before citing it.

### eurlex_summary — Plain-language summary (LEGISSUM)
Returns the EU's own plain-language "summary of legislation" (LEGISSUM) for an act, identified by celex_id, paginated like eurlex_fetch (offset/max_chars/next_offset). A good quick overview before reading the full legal text. total_summaries=0 means no summary exists (many acts have none); when several exist, the primary summary's text is returned and the rest are listed in other_summaries.

### eurlex_sparql — Raw SPARQL (expert escape hatch)
Runs a raw, read-only SPARQL query directly against the Cellar endpoint for questions the tools above cannot express. Only SELECT and ASK are accepted; SPARQL Update and federated SERVICE clauses are rejected. A SELECT with no top-level LIMIT gets a default LIMIT of 50; a top-level LIMIT above 100 is rejected. Use the CDM cheat sheet below to build queries. Match exact CELEX/ECLI literals as typed \`"…"^^xsd:string\` (and ELI literals as \`"…"^^xsd:anyURI\`) so Virtuoso uses its index — avoid \`FILTER(STR(?x) = "…")\`, which forces a scan and often times out.

## CELEX numbering scheme
- Pass identifiers unchanged, including 12016E/TXT for a treaty or 72022L2555AUT_202500243 for a national measure. Cellar coverage varies by document and language.
- The eli input also accepts EUR-Lex links such as https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng. Choose the output language with language.
- 3 = EU secondary legislation (regulations, directives, decisions)
- Then: year (4 digits) + type letter + document number
- Examples: 32024R1689 (AI Act), 32016R0679 (GDPR), 32022L2555 (NIS2)
- E = EFTA documents, e.g. E2007C0660 and E2006C1221(04)
- 5 = preparatory documents, e.g. 52012PC0011 (GDPR proposal) and 52016AG0006(01) (Council position)
- 6 = case law: 6 + year of the case number + document code + 4-digit case number
- Document codes: CJ / TJ judgment, CO / TO order, CC / TC Advocate General opinion, CV Opinion of the Court (C = Court of Justice, T = General Court)
- Examples: judgment C-131/12 (Google Spain) → 62012CJ0131, order T-548/25 → 62025TO0548

## Type letter → resource_type mapping
| CELEX letter | resource_type | Meaning |
|---|---|---|
| R | REG | Regulation (directly applicable) |
| L | DIR | Directive (must be transposed) |
| D | DEC | Decision |

## Extended types
REG_IMPL (implementing regulation), REG_DEL (delegated regulation),
DIR_IMPL (implementing directive), DIR_DEL (delegated directive),
DEC_IMPL (implementing decision), DEC_DEL (delegated decision),
RECO (recommendation),
JUDG (judgment), ORDER (court order), OPIN_AG (Advocate General opinion)

## CDM cheat sheet (for eurlex_sparql)
The Cellar data model (CDM). These are exactly the properties the tools above use.

Prefixes:
- \`cdm: <http://publications.europa.eu/ontology/cdm#>\`
- \`skos: <http://www.w3.org/2004/02/skos/core#>\`
- \`owl: <http://www.w3.org/2002/07/owl#>\`
- \`xsd: <http://www.w3.org/2001/XMLSchema#>\`

A "work" is the abstract act; an "expression" is its language version. Bridge them
with \`?expr cdm:expression_belongs_to_work ?work\`.

Identity & typing (on the work):
- \`cdm:resource_legal_id_celex\` → CELEX literal (typed \`xsd:string\`; match directly as \`"32016R0679"^^xsd:string\` or via \`VALUES\`, not \`FILTER(STR(?x) = ...)\`)
- \`cdm:resource_legal_id_sector\` → sector code as a string ("6" = case law)
- \`cdm:resource_legal_eli\` → ELI (typed \`xsd:anyURI\`; match as \`"http://data.europa.eu/eli/..."^^xsd:anyURI\`); \`owl:sameAs\` → the OJ resource URI
- \`cdm:work_has_resource-type\` → \`.../resource/authority/resource-type/{REG|DIR|DEC|JUDG|...}\`

Title & language (on the expression):
- \`cdm:expression_uses_language\` → \`.../resource/authority/language/{ENG|DEU|FRA|POL|...}\` (Cellar 3-letter)
- \`cdm:expression_title\` → the title in that language
- SKOS/EuroVoc labels are filtered by ISO-2 tag: \`FILTER(LANG(?label) = "en")\`

Dates & status (on the work):
- \`cdm:work_date_document\`, \`cdm:resource_legal_date_entry-into-force\`,
  \`cdm:resource_legal_date_end-of-validity\` (9999-12-31 = open-ended),
  \`cdm:resource_legal_in-force\`, \`cdm:directive_date_transposition\`

Actors & concepts:
- \`cdm:work_created_by_agent\` → \`.../authority/corporate-body/{EP|CJ|GCEU|...}\`; name via \`skos:prefLabel\`
- \`cdm:work_is_about_concept_eurovoc\` → EuroVoc concept (\`http://eurovoc.europa.eu/...\`); label via \`skos:prefLabel\`
- \`cdm:resource_legal_is_about_concept_directory-code\` → directory code

Relationships (work → work):
- eurlex_preparatory follows \`cdm:resource_legal_adopts_resource_legal\` from act to proposal, shared \`cdm:work_part_of_dossier\` links and \`cdm:work_related_to_work\` in both directions for impact assessments.
- \`cdm:work_cites_work\`, \`cdm:resource_legal_based_on_resource_legal\`,
  \`cdm:resource_legal_amends_resource_legal\`, \`cdm:resource_legal_repeals_resource_legal\`

Case law (sector 6):
- Judgment details via eurlex_metadata: \`cdm:case-law_uses_procedure_language\` gives the language of the case. Follow \`cdm:case-law_has_conclusions_opinion_advocate-general/cdm:resource_legal_id_celex\` for the opinion. Use \`cdm:case-law_article_journal_related\` for literature beyond the first 20 entries.
- \`cdm:case-law_ecli\` → ECLI (uppercase); \`cdm:case-law_interpretes_resource_legal\` → the act interpreted
- Provision tags are \`owl:Axiom\` annotations on a relation (\`owl:annotatedSource\` ruling, \`owl:annotatedProperty\`, \`owl:annotatedTarget\` act): \`annot:reference_to_modified_location\` on the interprets relation, \`annot:fragment_cited_target\` (+ \`annot:fragment_citing_source\`, the citing paragraphs "N 1 26 34 - 36") on \`cdm:work_cites_work\`. Codes: A17P1LB = Art. 17(1)(b), A04PT7 = Art. 4(7), C39 = recital 39 (\`annot:\` = <http://publications.europa.eu/ontology/annotation#>). Anchor on the act's CELEX first; never REGEX over all literals

Transposition (national implementing measures, sector 7):
- \`cdm:measure_national_implementing_implements_resource_legal\` → the directive
- \`cdm:measure_national_implementing_implemented_by_country\` → \`.../authority/country/{alpha-3}\`
- NIM titles are on \`cdm:work_title\` (member-state language only, no expression_title)

Legislative summaries (LEGISSUM):
- \`cdm:summary_legislation_eu_summarizes_resource_legal\` → the act
- \`cdm:summary_legislation_eu_id_legissum\`, \`cdm:summary_legislation_eu_obsolete\`

## Search strategy
1. eurlex_search only matches titles → use eurlex_by_eurovoc for thematic discovery
2. Use search terms in the language of the title
3. For EuroVoc use a full label such as "artificial intelligence" or the concept URI https://eurovoc.europa.eu/3030.
4. Known CELEX ID (or an ELI / OJ reference)? → eurlex_fetch or eurlex_metadata directly
5. Legal relationships? → eurlex_citations for citation chains, eurlex_preparatory for legislative history
6. Consolidated version? → eurlex_consolidated for the currently in-force text; with date for the version that applied on a given day (e.g. a judgment date). For an article of it: eurlex_structure(consolidated_celex), then eurlex_fetch(consolidated_celex, format:"plain", offset)
7. A specific article of a long act (or a numbered paragraph of a CJEU judgment, Opinion of the Court or Advocate General opinion)? → eurlex_structure first to get its offset, then eurlex_fetch(format:"plain", offset) with the returned celex_id and language. An _EXT text is an extract and may omit paragraphs. Use the original CELEX for metadata and citations. For case law (sector 6) the outline lists detected paragraphs as "Paragraph N". Detection depends on the layout. Verify the text at the returned offset before citing it.
8. Court rulings on an act? → eurlex_case_law (by ecli, sector-6 celex_id, party/title query, or related_celex of the act; add provision for one article, e.g. Art. 17 GDPR)
9. How a directive was implemented nationally? → eurlex_transposition (directive celex_id, optional country)
10. Quick plain-language overview? → eurlex_summary (LEGISSUM) before reading the full text
11. Something the tools can't express? → eurlex_sparql (raw read-only SPARQL; use the CDM cheat sheet)

## Languages
The language parameter accepts all 24 official EU languages, given as the Cellar
3-letter code: BUL, SPA, CES, DAN, DEU, EST, ELL, ENG, FRA, GLE, HRV, ITA, LAV,
LIT, HUN, MLT, NLD, POL, POR, RON, SLK, SLV, FIN, SWE (default ENG, configurable
via the EURLEX_DEFAULT_LANGUAGE env var). Titles are
language-specific — match your search term to the chosen language. EuroVoc concept
labels (eurlex_by_eurovoc) also prefer that language, but automatically fall back
across all 24 official languages if it has no match.

## EuroVoc / title language examples
- language=ENG: "artificial intelligence", "data protection", "cybersecurity"
- language=DEU: "künstliche Intelligenz", "Datenschutz", "Cybersicherheit"
- language=FRA: "intelligence artificielle", "protection des données"
- language=POL: "sztuczna inteligencja"
- language=SPA: "inteligencia artificial"

## Well-known CELEX IDs
- AI Act: 32024R1689
- GDPR: 32016R0679
- NIS2 Directive: 32022L2555
- Digital Services Act: 32022R2065
- Digital Markets Act: 32022R1925
- Data Act: 32023R2854
- Data Governance Act: 32022R0868

## Limitations
- Very long documents are paginated via offset/max_chars — check next_offset to continue reading
- SPARQL response time: typically 2-10 seconds; broad title searches can be slower and may time out
- Not every document has an XHTML version
- Title/full-text search terms are still language-specific — no cross-language fallback there
- Not every legal act has a consolidated version`;

export function registerGuidePrompt(server: McpServer): void {
  server.registerPrompt('eurlex_guide', { argsSchema: z.object({}) }, () => ({
    messages: [
      {
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: GUIDE_TEXT,
        },
      },
    ],
  }));
}
