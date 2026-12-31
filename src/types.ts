import type { CallToolResult } from '@modelcontextprotocol/server';

import type { OutlineEntry } from './utils.js';

/**
 * Common shape a tool handler returns. `content` is the text block (JSON string
 * for successful results, a friendly message for empty ones) kept as the
 * human/fallback view. `structuredContent` is the machine-readable payload the
 * tool's registered outputSchema validates — present on every non-error result,
 * absent on errors (the SDK skips output validation when `isError` is set).
 */
export interface ToolResult<T> extends CallToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: T;
  isError?: true;
}

export interface SparqlQueryParams {
  query: string;
  resource_type: string;
  language: string;
  limit: number;
  date_from?: string;
  date_to?: string;
}

export interface SearchResult {
  celex: string;
  title: string;
  date: string;
  type: string;
  eurlex_url: string;
}

export interface FetchResult {
  celex_id: string;
  language: string;
  content: string;
  /** True when more content remains beyond `offset + returned_chars`. */
  truncated: boolean;
  /** Length of `content` in this response. */
  returned_chars: number;
  /** Length of the full processed (post-strip) document. */
  total_chars: number;
  /** The offset this response was sliced from. */
  offset: number;
  /** Offset to request next to continue reading, or `null` when there is no more content. */
  next_offset: number | null;
  source_url: string;
  /** Identifies a known extract and the original CELEX. */
  note?: string;
}

export interface SearchToolOutput {
  results: SearchResult[];
  total: number;
}

export interface EurovocConcept {
  uri: string;
  label: string | null;
  match: 'uri' | 'exact' | 'substring' | 'cross_language_exact' | 'cross_language_substring';
}

export interface EurovocToolOutput extends SearchToolOutput {
  concept?: EurovocConcept;
}

export type EffectDateType = 'entry_into_force' | 'application' | 'partial_application' | 'unknown';

export interface EffectDate {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  type: EffectDateType;
  /** Decoded Cellar annotation, e.g. "Date pub. +20 See Art 99"; null when absent. */
  note: string | null;
}

export interface JudgmentDetails {
  procedure_languages: string[];
  advocates_general: string[];
  opinion_celex_ids: string[];
  judges_rapporteur: string[];
  court_formations: string[];
  national_decisions?: string[];
  literature?: string[];
  literature_total?: number;
  literature_truncated?: boolean;
}

export interface MetadataResult {
  celex_id: string;
  title: string;
  /** ISO date, or null when absent. */
  date_document: string | null;
  /**
   * ISO date the act entered into force, or null when absent or when every
   * recorded effect date is explicitly classified as application /
   * partial_application only. Derived from the Cellar notice EV entry when
   * available, otherwise heuristically from unclassified (`unknown`) dates.
   */
  date_entry_into_force: string | null;
  /** ISO date from which the act (or its remaining provisions) applies; null when unknown or not separate. */
  date_application: string | null;
  /** Every entry-into-force / application date Cellar holds for the act, ascending. */
  dates_effect: EffectDate[];
  /**
   * Latest concrete end-of-validity ISO date when Cellar does not also hold the
   * open-ended `9999-12-31` sentinel; null when absent or when `9999-12-31` is
   * present (even alongside partial/provision-specific end dates).
   */
  date_end_of_validity: string | null;
  /**
   * All distinct concrete end-of-validity ISO dates Cellar holds (excluding
   * `9999-12-31`), ascending. When `date_end_of_validity` is null while this
   * array is non-empty, Cellar also holds `9999-12-31` (partial expiry only).
   */
  dates_end_of_validity: string[];
  in_force: boolean | null;
  /**
   * Earliest transposition ISO date recorded by Cellar (`cdm:directive_date_transposition`),
   * or null when absent. Check `dates_transposition` when a directive has multiple deadlines.
   */
  date_transposition: string | null;
  /** All distinct transposition ISO dates Cellar holds for the directive, ascending (raw values). */
  dates_transposition: string[];
  resource_type: string;
  authors: string[];
  eurovoc_concepts: string[];
  /** Directory-code entries as `"{code-tail}: {label}"`, or the bare code tail when unlabelled. */
  directory_codes: string[];
  /** CELEX IDs of the legal acts this act is based on (its legal basis). */
  legal_basis: string[];
  /** Judgments and Opinions of the Court. Null if the additional lookup failed. */
  case_details?: JudgmentDetails | null;
  eurlex_url: string;
}

export interface CitationEntry {
  celex: string;
  title: string;
  date: string;
  type: string;
  relationship:
    | 'cites'
    | 'cited_by'
    | 'amends'
    | 'amended_by'
    | 'based_on'
    | 'basis_for'
    | 'repeals'
    | 'repealed_by';
  eurlex_url: string;
}

export interface CitationsResult {
  celex_id: string;
  citations: CitationEntry[];
  total: number;
  /**
   * How the returned citations split across the two directions.
   * `cites` counts cites/based_on/amends/repeals rows (this act references others);
   * `cited_by` counts the inverse rows (other acts reference this one).
   */
  counts: { cites: number; cited_by: number };
  /** True when matching edges were omitted, null for an unrequested direction. */
  truncated: { cites: boolean | null; cited_by: boolean | null };
}

export interface PreparatoryResult {
  celex_id: string;
  results: Omit<SearchResult, 'title'>[];
  returned: number;
  truncated: boolean;
}

export interface CaseLawQueryParams {
  /** Title substring to search for among case law (case-insensitive CONTAINS). */
  query?: string;
  /** Sector-6 CELEX of a specific ruling to look up. */
  celex_id?: string;
  /** ECLI of a specific ruling to look up. */
  ecli?: string;
  /** CELEX of a legal act; returns case law interpreting it. */
  related_celex?: string;
  /** Provision of related_celex ("17(1)(b)", "A17P1LB", ...); see services/provision.ts. */
  provision?: string;
  /** COURT_JUSTICE | GENERAL_COURT | any */
  court: string;
  /** JUDG | ORDER | OPIN_AG | any */
  type: string;
  language: string;
  limit: number;
  date_from?: string;
  date_to?: string;
}

export interface CaseLawEntry {
  celex: string;
  /** ECLI, or '' when the work carries none (mirrors `date: ''` for absent dates). */
  ecli: string;
  title: string;
  date: string;
  type: string;
  eurlex_url: string;
  /** Present only when a provision filter was applied. */
  provision_match?: ProvisionMatch;
}

export interface ProvisionMatch {
  relevance: 'subject' | 'discussed' | 'mentioned';
  relations: ('interprets' | 'cites')[];
  provisions: string[];
  citing_paragraphs: number[];
}

export interface CaseLawResult {
  results: CaseLawEntry[];
  total: number;
  /** Provision filter only: rulings matched before `limit` was applied. */
  total_matched?: number;
  /** Provision filter only: a row cap was reached, so matches may be missing. */
  truncated?: boolean;
  /** Set when the search for a joined judgment failed, so `results` may be incomplete. */
  note?: string;
}

export interface TranspositionQueryParams {
  /** Sector-3 CELEX of the EU directive whose national implementing measures are wanted. */
  celex_id: string;
  /** Optional 2-letter member-state code (validated COUNTRY_ENUM) to filter by. */
  country?: string;
  /** Language code; sets the eurlex_url locale (does NOT translate NIM titles). */
  language: string;
  limit: number;
}

export interface TranspositionEntry {
  /** Member state: 2-letter code when known, else the raw alpha-3 authority code (e.g. "GBR"). */
  country: string;
  /** National measure title, in the member state's own language (or '' when absent). */
  title: string;
  /** ISO date of the national measure's document, or '' when absent. */
  date: string;
  /** Sector-7 NIM CELEX, e.g. "72022L2555DEU_202500123". */
  celex: string;
  eurlex_url: string;
}

export interface TranspositionResult {
  /** The directive CELEX that was queried. */
  celex_id: string;
  results: TranspositionEntry[];
  /** Number of measures in `results` (<= limit). */
  returned: number;
  /** Full number of matching measures, or null if COUNT failed or contradicted the page. */
  total_found: number | null;
}

/**
 * One LEGISSUM plain-language summary of an EU act, as resolved from Cellar.
 * `uri` is the summary work's Cellar URI (used to fetch its content); it carries
 * no CELEX of its own — summaries are identified by `legissum_id`.
 */
export interface SummaryMeta {
  /** Cellar work URI of the summary, e.g. ".../resource/cellar/{uuid}". */
  uri: string;
  /** LEGISSUM identifier, e.g. "310401_2", or '' when absent. */
  legissum_id: string;
  /** Summary title in the requested language, or '' when absent. */
  title: string;
  /** ISO date the summary was last updated, or '' when absent. */
  date: string;
  /** True when the EU flags the summary as obsolete/superseded. */
  obsolete: boolean;
}

/** A non-primary summary listed alongside the returned one (no content). */
export interface SummaryReference {
  legissum_id: string;
  title: string;
  date: string;
  obsolete: boolean;
}

export interface SummaryResult {
  /** The act CELEX that was queried. */
  celex_id: string;
  language: string;
  /** LEGISSUM id of the returned (primary) summary. */
  legissum_id: string;
  title: string;
  /** ISO date of the returned summary, or '' when absent. */
  date: string;
  /** True when the returned summary is flagged obsolete. */
  obsolete: boolean;
  /** The summary text (plain, HTML stripped), sliced to the requested window. */
  content: string;
  /** True when more content remains beyond `offset + returned_chars`. */
  truncated: boolean;
  /** Length of `content` in this response. */
  returned_chars: number;
  /** Length of the full processed (post-strip) summary. */
  total_chars: number;
  /** The offset this response was sliced from. */
  offset: number;
  /** Offset to request next to continue reading, or `null` when there is no more content. */
  next_offset: number | null;
  /** Total LEGISSUM summaries linked to this act (>= 1 here). */
  total_summaries: number;
  /** Other summaries for the same act (present only when total_summaries > 1). */
  other_summaries?: SummaryReference[];
  /** Human-readable EUR-Lex legislative-summary (LSU) page for the act. */
  source_url: string;
}

/**
 * The eurlex_summary emission when no LEGISSUM summary exists for the act.
 * `total_summaries` is 0; none of the summary-content fields are present. Shares
 * `summaryOutputSchema` with the found case (SummaryResult), which is why the
 * content fields there are optional.
 */
export interface SummaryNotFound {
  celex_id: string;
  language: string;
  total_summaries: 0;
}

export interface StructureResult {
  /** The resolved CELEX ID (echoed so the follow-up eurlex_fetch call is unambiguous). */
  celex_id: string;
  language: string;
  /** Total headings detected in the document (before the returned-list cap). */
  total_headings: number;
  /** Number of headings in `outline` (<= total_headings; capped for very large acts). */
  returned: number;
  /** True when `outline` was capped below total_headings. */
  truncated: boolean;
  /**
   * Length of the processed plain text — the same total_chars eurlex_fetch reports
   * for format:"plain". Offsets in `outline` index into this text.
   */
  total_chars: number;
  /** Chapters/sections/articles/annexes with their plain-text offsets, in document order. */
  outline: OutlineEntry[];
  source_url: string;
  /**
   * Flags a known extract, missing headings or paragraphs, or truncation.
   */
  note?: string;
}

/**
 * Result of the raw `eurlex_sparql` escape hatch. Mirrors the shape of a SPARQL
 * 1.1 JSON result (SELECT → `vars` + `bindings`; ASK → `boolean`) but adds the
 * row accounting the tool layers on top: `row_count` is the full number of rows
 * the query produced, `returned_rows` how many survived the char-budget
 * truncation, and `truncated` flags when rows were dropped. `bindings` holds the
 * raw SPARQL binding objects unchanged (the tool does no per-cell reshaping — it
 * is an expert escape hatch). `limit_added` appears only when the tool appended
 * the default LIMIT because the SELECT had no top-level one.
 */
export interface SparqlRawResult {
  /** Projected variable names, from the SPARQL result `head.vars` (SELECT only). */
  vars?: string[];
  /** Total rows the query returned (SELECT); null for ASK. */
  row_count: number | null;
  /** Rows included in `bindings` after char-budget truncation (SELECT); null for ASK. */
  returned_rows: number | null;
  /** True when whole rows were dropped to fit the response char budget. */
  truncated: boolean;
  /** Raw SPARQL binding rows, possibly truncated (SELECT only). */
  bindings?: unknown[];
  /** ASK result (present only for ASK queries). */
  boolean?: boolean;
  /** Present (true) only when the tool auto-appended the default LIMIT. */
  limit_added?: true;
}

export interface ConsolidatedResult {
  doc_type: string;
  year: number;
  number: number;
  language: string;
  content: string;
  /** True when more content remains beyond `offset + returned_chars`. */
  truncated: boolean;
  /** Length of `content` in this response. */
  returned_chars: number;
  /** Length of the full processed (post-strip) document. */
  total_chars: number;
  /** The offset this response was sliced from. */
  offset: number;
  /** Offset to request next to continue reading, or `null` when there is no more content. */
  next_offset: number | null;
  /** ELI Cellar stores for this version, or `null` when it stores none. */
  eli_url: string | null;
  /** The resolved consolidated CELEX ID, e.g. "02016R0679-20160504". */
  consolidated_celex: string;
  /** ISO date parsed from the CELEX's "-YYYYMMDD" suffix, or `null` when absent. */
  consolidation_date: string | null;
  /** The date the version was chosen for: the `date` input, or today (Brussels). */
  as_of_date: string;
  /**
   * ISO date of the earliest consolidation dated after `as_of_date`, or `null`
   * when there is none.
   */
  upcoming_consolidation_date: string | null;
}

/** Output of `eurlex_guide`: the research guide as Markdown. */
export interface GuideResult {
  guide: string;
}
