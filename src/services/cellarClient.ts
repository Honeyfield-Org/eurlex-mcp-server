import {
  SPARQL_ENDPOINT,
  CELLAR_NOTICE_ACCEPT,
  CELLAR_SUMMARY_MIME,
  EURLEX_BASE,
  EXTRACT_BASE_REGEX,
  DEFAULT_LIMIT,
  REQUEST_TIMEOUT_MS,
  MAX_RETRIES,
  SUMMARY_LOOKUP_LIMIT,
  RETRY_DELAYS_MS,
  DOCUMENT_CACHE_MAX_BYTES,
  DOCUMENT_CACHE_MAX_ENTRIES,
  DOCUMENT_CACHE_TTL_MS,
  IDENTIFIER_CACHE_MAX_ENTRIES,
  IDENTIFIER_CACHE_TTL_MS,
  EUROVOC_LABEL_CACHE_TTL_MS,
  EUROVOC_LABEL_CACHE_MAX_ENTRIES,
  CONSOLIDATED_CELEX_CACHE_TTL_MS,
  CONSOLIDATED_CELEX_CACHE_MAX_ENTRIES,
  CONSOLIDATION_TIME_ZONE,
  CASE_LAW_PROVISION_ROW_LIMIT,
  CASE_LAW_PROVISION_WORK_LIMIT,
  METADATA_CACHE_TTL_MS,
  METADATA_CACHE_MAX_ENTRIES,
} from '../constants.js';
import { MS_ALPHA2_TO_ALPHA3, MS_ALPHA3_TO_ALPHA2 } from '../countries.js';
import { DEFAULT_LANGUAGE, LANGUAGE_ISO_MAP } from '../languages.js';
import type {
  SparqlQueryParams,
  SearchResult,
  EurovocConcept,
  MetadataResult,
  JudgmentDetails,
  EffectDate,
  CitationsResult,
  CitationEntry,
  PreparatoryResult,
  CaseLawQueryParams,
  CaseLawEntry,
  CaseLawResult,
  ProvisionMatch,
  TranspositionQueryParams,
  TranspositionEntry,
  TranspositionResult,
  SummaryMeta,
} from '../types.js';
import { sortDedupSlice, stripHtml } from '../utils.js';

import {
  currentSignal,
  requestSignal,
  runOptionalQuery,
  runWithSignal,
  untilCancelled,
  withCurrentSignal,
} from './cancellation.js';
import {
  caseNumberCelexPattern,
  caseNumberTitleQueries,
  caseNumberToCelexCandidates,
  matchesCaseNumber,
  parseCaseNumber,
} from './caseNumber.js';
import { parseNoticeEffectDates } from './cellarNotice.js';
import { parseCellarChoices } from './cellarParts.js';
import { selectEntryIntoForce } from './effectDates.js';
import {
  cellarDocumentUrl,
  eurovocUri,
  isEliVersionDate,
  normalizeEliToCanonicalUri,
  normalizeOjRefToResourceUri,
} from './identifiers.js';
import { parseCitingParagraphs, parseProvision, provisionRegex } from './provision.js';
import { TtlCache } from './ttlCache.js';

/**
 * Fallback ISO 639-1 tag when a language code is unknown to LANGUAGE_ISO_MAP.
 * In practice unreachable — the `language` field of every tool schema is
 * Zod-validated against LANGUAGE_ENUM, whose codes are exactly the map keys.
 * "de" keeps the pre-existing behaviour for any internal caller that passes a
 * raw (non-schema) code.
 */
const DEFAULT_ISO = 'de';

/** Valid citation relationship types between EU legal acts */
export const VALID_RELATIONSHIPS = new Set<CitationEntry['relationship']>([
  'cites',
  'cited_by',
  'amends',
  'amended_by',
  'based_on',
  'basis_for',
  'repeals',
  'repealed_by',
]);

/**
 * Relationships that belong to the "cites" side (this act references others).
 * Their inverses (cited_by/basis_for/amended_by/repealed_by) form the "cited_by"
 * side. Used to compute CitationsResult.counts regardless of query direction.
 */
const CITES_SIDE_RELATIONSHIPS = new Set<CitationEntry['relationship']>([
  'cites',
  'based_on',
  'amends',
  'repeals',
]);

/** Shape of a single SPARQL binding value */
interface SparqlBindingValue {
  type: string;
  value: string;
}

/** Shape of the metadata SPARQL JSON results */
interface MetadataSparqlResponse {
  results: {
    bindings: {
      title?: SparqlBindingValue;
      doNotIndex?: SparqlBindingValue;
      dateDoc?: SparqlBindingValue;
      dateForces?: SparqlBindingValue;
      dateEnds?: SparqlBindingValue;
      inForce?: SparqlBindingValue;
      dateTrans?: SparqlBindingValue;
      resType?: SparqlBindingValue;
      authors?: SparqlBindingValue;
      eurovoc?: SparqlBindingValue;
      dirCodes?: SparqlBindingValue;
      legalBases?: SparqlBindingValue;
    }[];
  };
}

/** Shape of the citations SPARQL JSON results */
interface CitationsSparqlResponse {
  results: {
    bindings: {
      celex: SparqlBindingValue;
      title: SparqlBindingValue;
      date?: SparqlBindingValue;
      resType: SparqlBindingValue;
      rel: SparqlBindingValue;
    }[];
  };
}

/** Shape of the case-law SPARQL JSON results */
interface CaseLawSparqlResponse {
  results: {
    bindings: {
      celex: SparqlBindingValue;
      ecli?: SparqlBindingValue;
      title: SparqlBindingValue;
      date?: SparqlBindingValue;
      resType: SparqlBindingValue;
      /**
       * Provision filter only: the ruling's matches, `;`-separated, each
       * "how|code|paragraphs" — e.g. "cites|A17P1|N 1 26;interprets|A17P1|".
       */
      hits?: SparqlBindingValue;
    }[];
  };
}

/** Rank of a provision-match relevance level; lower sorts first. */
const PROVISION_RELEVANCE_RANK: Record<ProvisionMatch['relevance'], number> = {
  subject: 0,
  discussed: 1,
  mentioned: 2,
};

/** Shape of the transposition (NIM) SPARQL JSON results */
interface TranspositionSparqlResponse {
  results: {
    bindings: {
      celex: SparqlBindingValue;
      cc: SparqlBindingValue;
      title?: SparqlBindingValue;
      date?: SparqlBindingValue;
    }[];
  };
}

/** Shape of the LEGISSUM summary lookup SPARQL JSON results */
interface SummarySparqlResponse {
  results: {
    bindings: {
      summary: SparqlBindingValue;
      legissumId?: SparqlBindingValue;
      title?: SparqlBindingValue;
      date?: SparqlBindingValue;
      obsolete?: SparqlBindingValue;
    }[];
  };
}

/** Shape of a `SELECT (COUNT(...) AS ?n)` SPARQL JSON result */
interface CountSparqlResponse {
  results: { bindings: { n?: SparqlBindingValue }[] };
}

/** Shape of the SPARQL JSON results */
interface SparqlResponse {
  results: {
    bindings: {
      celex: SparqlBindingValue;
      title: SparqlBindingValue;
      date?: SparqlBindingValue;
      resType: SparqlBindingValue;
    }[];
  };
}

/**
 * Escapes a string for safe inclusion in a SPARQL literal.
 * Escapes backslashes and double-quotes.
 */
export function escapeSparqlString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\0/g, '');
}

/**
 * Escapes regex metacharacters so a literal character sequence embedded in a
 * SPARQL `REGEX(...)` pattern cannot be misinterpreted as regex syntax.
 * Needed because CELEX_REGEX (src/constants.ts) allows parens in the body
 * (e.g. a corrigendum suffix like "R(01)"), which are regex metacharacters.
 * Run this BEFORE escapeSparqlString: this escapes for the regex engine,
 * escapeSparqlString then escapes the resulting backslashes for the SPARQL
 * string-literal syntax the pattern is embedded in.
 */
function escapeRegexMetachars(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Hyphen characters Cellar titles use interchangeably in case numbers:
 * U+002D HYPHEN-MINUS, U+2010 HYPHEN, U+2011 NON-BREAKING HYPHEN. Probed
 * 2026-11-24 (issue #87): "C‑131/12" (Google Spain) uses U+2011, "C-311/18"
 * (Schrems II) uses U+002D, so a single-variant CONTAINS misses one of them.
 */
const TITLE_HYPHENS = ['-', '\u2010', '\u2011'] as const;
const TITLE_HYPHEN_REGEX = /[-\u2010\u2011]/g;

const JOINED_JUDGMENT_NOTE =
  'No judgment directly matched the case number and filters. The search for a joined judgment failed. ' +
  'A judgment under another case number may be missing. Retry with type=JUDG.';

/**
 * Returns the title-search variants of `query`: the input itself when it holds
 * no hyphen, otherwise one variant per character in TITLE_HYPHENS with every
 * hyphen replaced by that character (ASCII first). Replacement is uniform —
 * a title spells all its case numbers with the same hyphen — which keeps the
 * variant count at three instead of growing with each hyphen.
 */
export function hyphenVariants(query: string): string[] {
  if (query.match(TITLE_HYPHEN_REGEX) === null) return [query];
  return TITLE_HYPHENS.map((hyphen) => query.replace(TITLE_HYPHEN_REGEX, hyphen));
}

/**
 * Calendar date of `epochMs` in CONSOLIDATION_TIME_ZONE as "YYYYMMDD" — the
 * same shape as a consolidated CELEX's date suffix, so the two compare as
 * strings.
 */
function consolidationDateStamp(epochMs: number): string {
  // The en-CA locale formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CONSOLIDATION_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(new Date(epochMs))
    .replace(/-/g, '');
}

/** "-YYYYMMDD" suffix of a consolidated CELEX as "YYYYMMDD", or null when absent. */
function consolidatedCelexStamp(celex: string): string | null {
  const match = /-(\d{8})$/.exec(celex);
  return match ? match[1] : null;
}

/** "YYYYMMDD" → "YYYY-MM-DD". */
function stampToIsoDate(stamp: string): string {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
}

/**
 * Error carrying an HTTP status code, so the retry logic can decide
 * (based on the status alone) whether a failure is retryable.
 */
class HttpStatusError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'HttpStatusError';
  }
}

/**
 * Error for a Cellar response that succeeded at the HTTP level (2xx) but carries
 * no usable body — an empty/whitespace-only document, which Cellar returns while
 * a rendition is still being generated. Retryable like an HTTP 202: returning it
 * as a successful empty document would give downstream callers no failure signal.
 */
class EmptyBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmptyBodyError';
  }
}

/** True for DOMException/Error-like objects representing an aborted/timed-out request. */
function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

/**
 * Decides whether a failure from executeSparql/fetchCellarDocument should be retried:
 * network errors (TypeError from fetch), timeouts (AbortError/TimeoutError), HTTP 5xx,
 * HTTP 202 (rendition still generating), and an empty Cellar body (same cause).
 * Never 4xx or other errors.
 */
function isRetryableError(error: unknown): boolean {
  if (error instanceof HttpStatusError) {
    return error.status >= 500 || error.status === 202;
  }
  if (error instanceof EmptyBodyError) {
    return true;
  }
  if (error instanceof TypeError) {
    return true;
  }
  return isTimeoutError(error);
}

export interface CellarClientOptions {
  /** Injectable delay for retry backoff — defaults to a real setTimeout-based sleep. */
  retryDelayFn?: (ms: number) => Promise<void>;
  /** Injectable clock for the TTL caches — defaults to `Date.now`. */
  now?: () => number;
}

function itemMime(response: Response): string | undefined {
  return response.headers?.get('content-type')?.split(';')[0].trim().toLowerCase();
}

function isTextRendition(mime: string | undefined): boolean {
  return !mime || ['application/xhtml+xml', 'text/html', 'text/plain'].includes(mime);
}

// Keep plain-text conversion lazy for normal documents. Check the body rather
// than a title in the head when Cellar returns an unfinished HTML skeleton.
function hasRenditionContent(raw: string): boolean {
  const start = /<body\b[^>]*>/i.exec(raw) ?? /<\/head\s*>/i.exec(raw);
  const body = start ? raw.slice(start.index + start[0].length) : raw;
  if (!/<(?:script|style)\b/i.test(body) && /(?:^|>)\s*[^\s<&]/.test(body)) return true;
  return stripHtml(body).trim() !== '';
}

// Older extracts can be served under the original ID. Only use markers for
// this case or the Court's explicit publication notice, never a generic
// reference to an extract (e.g. evidence quoted in the judgment).
function isExtract(celexId: string, raw: string): boolean {
  if (celexId.endsWith('_EXT')) return true;
  if (!EXTRACT_BASE_REGEX.test(celexId)) return false;
  return (
    raw.includes(`id="c-ECR_${celexId}_EXT_`) ||
    raw.includes(`<title>${celexId}_EXT</title>`) ||
    /Only the paragraphs of (?:the grounds of )?(?:the present|this) (?:judgment|order) which the Court considers it appropriate to publish are reproduced here\./.test(
      raw,
    ) ||
    /Es werden nur die Randnummern(?: des (?:Urteils|Beschlusses))? wiedergegeben, deren Veröffentlichung das Gericht für zweckdienlich erachtet\./.test(
      raw,
    ) ||
    /Ne sont reproduits que les points (?:du présent arrêt|de la présente ordonnance) dont le Tribunal estime la publication utile\./.test(
      raw,
    )
  );
}

interface DocumentText {
  /** Original markup for paragraph anchors, never copied into the tool response. */
  raw: string;
  celexId: string;
  content: string;
  note?: string;
}

interface DocumentRendition {
  raw: string;
  plain?: string;
}

/** One consolidated version of an act. `eli` is null when Cellar stores none. */
interface ConsolidatedVersion {
  celex: string;
  eli: string | null;
}

export class CellarClient {
  private readonly retryDelayFn: (ms: number) => Promise<void>;

  // Instance-level TTL caches (Task 6) — expiry on read only, no timers.
  // Errors are never cached; a legitimate "not found" (null) result is.
  private readonly documentCache: TtlCache<DocumentRendition>;
  private readonly identifierCache: TtlCache<string | undefined>;
  private readonly eurovocLabelCache: TtlCache<EurovocConcept | null>;
  // Lists ALL consolidated versions of an act (newest first), independent of
  // today's date — which one applies today is decided on every read, so a
  // cached list never outlives a date change (issue #85).
  private readonly consolidatedVersionsCache: TtlCache<ConsolidatedVersion[]>;
  private readonly now: () => number;
  private readonly metadataCache: TtlCache<MetadataResult>;
  private readonly judgmentCache: TtlCache<JudgmentDetails>;
  private readonly effectDatesCache: TtlCache<EffectDate[] | null>;

  constructor(options: CellarClientOptions = {}) {
    this.retryDelayFn =
      options.retryDelayFn ??
      ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));

    const now = options.now ?? Date.now;
    this.now = now;
    this.documentCache = new TtlCache<DocumentRendition>(
      DOCUMENT_CACHE_MAX_ENTRIES,
      DOCUMENT_CACHE_TTL_MS,
      now,
      {
        maxBytes: DOCUMENT_CACHE_MAX_BYTES,
        // Reserve two UTF-16 strings up front. stripHtml never grows the input,
        // so computing plain text lazily cannot push us over the payload budget.
        sizeOf: ({ raw }): number => 4 * raw.length,
      },
    );
    this.identifierCache = new TtlCache(IDENTIFIER_CACHE_MAX_ENTRIES, IDENTIFIER_CACHE_TTL_MS, now);
    this.eurovocLabelCache = new TtlCache(
      EUROVOC_LABEL_CACHE_MAX_ENTRIES,
      EUROVOC_LABEL_CACHE_TTL_MS,
      now,
    );
    this.consolidatedVersionsCache = new TtlCache(
      CONSOLIDATED_CELEX_CACHE_MAX_ENTRIES,
      CONSOLIDATED_CELEX_CACHE_TTL_MS,
      now,
    );
    this.metadataCache = new TtlCache(METADATA_CACHE_MAX_ENTRIES, METADATA_CACHE_TTL_MS, now);
    this.judgmentCache = new TtlCache(METADATA_CACHE_MAX_ENTRIES, METADATA_CACHE_TTL_MS, now);
    this.effectDatesCache = new TtlCache(METADATA_CACHE_MAX_ENTRIES, METADATA_CACHE_TTL_MS, now);
  }

  /**
   * Runs `fn`, retrying on retryable failures (network errors, timeouts, HTTP 5xx)
   * with backoff delays from RETRY_DELAYS_MS. Never retries 4xx or other errors.
   * Rethrows the last error once retries are exhausted. Stops when the caller cancels.
   */
  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    const signal = currentSignal();
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await fn();
      } catch (error) {
        signal?.throwIfAborted();
        if (attempt >= RETRY_DELAYS_MS.length || !isRetryableError(error)) {
          throw error;
        }
        await untilCancelled(this.retryDelayFn(RETRY_DELAYS_MS[attempt]));
      }
    }
  }

  private async executeSparql<T>(
    sparql: string,
    queryKind: 'search' | 'lookup' = 'search',
  ): Promise<T> {
    try {
      return await this.withRetry(async () => {
        const response = await fetch(SPARQL_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/sparql-query',
            Accept: 'application/sparql-results+json',
          },
          body: sparql,
          signal: requestSignal(),
        });
        if (!response.ok) {
          throw new HttpStatusError(`SPARQL endpoint error: ${response.status}`, response.status);
        }
        return (await response.json()) as T;
      });
    } catch (error) {
      if (isTimeoutError(error) && !currentSignal()?.aborted) {
        const seconds = Math.round(REQUEST_TIMEOUT_MS / 1000);
        const hint =
          queryKind === 'lookup'
            ? 'The Cellar SPARQL endpoint did not respond in time — please retry in a moment.'
            : 'The Cellar endpoint is slow for broad queries — narrow the search with resource_type, date_from/date_to, or a more specific query.';
        throw new Error(
          `SPARQL query timed out after ${seconds}s (after ${MAX_RETRIES} retries). ${hint}`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  /**
   * Builds a SPARQL SELECT query from the given parameters.
   */
  buildSparqlQuery(params: SparqlQueryParams): string {
    // The Cellar 3-letter code IS the language-authority URI suffix
    // (.../authority/language/POL etc.), so no mapping is needed here.
    const lang = params.language;
    const normalizedQuery = params.query.replace(/\s+/g, ' ');
    const escaped = escapeSparqlString(normalizedQuery);

    const whereLines: string[] = [];

    // Resource type binding. When a specific type is requested we keep the filter
    // triple and BIND that exact type as ?resType — a work can carry several
    // resource-types, and re-deriving ?resType from a generic ?resTypeUri could
    // report a *different* type than the one filtered on. Only for 'any' do we
    // extract the type from the (single) ?resTypeUri binding.
    // params.resource_type is Zod-validated against RESOURCE_TYPES, so it is safe
    // to embed without escaping.
    if (params.resource_type !== 'any') {
      whereLines.push(
        `    ?work cdm:work_has_resource-type <http://publications.europa.eu/resource/authority/resource-type/${params.resource_type}> .`,
        `    BIND("${params.resource_type}" AS ?resType)`,
      );
    } else {
      whereLines.push(
        '    ?work cdm:work_has_resource-type ?resTypeUri .',
        '    BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?resType)',
      );
    }

    // CELEX identifier
    whereLines.push('    ?work cdm:resource_legal_id_celex ?celex .');

    // Expression and title (REQUIRED, not optional)
    whereLines.push(
      `    ?expr cdm:expression_belongs_to_work ?work .`,
      `    ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${lang}> .`,
      `    ?expr cdm:expression_title ?title .`,
    );

    // Date is OPTIONAL
    whereLines.push('    OPTIONAL { ?work cdm:work_date_document ?date . }');

    // Keep single-word searches cheap. For phrases, narrow by one literal
    // token before normalizing title whitespace (e.g. "No\u00A01215/2012").
    // Prefer a number or a long word. The full phrase must still match.
    if (!normalizedQuery.includes(' ')) {
      whereLines.push(`    FILTER(CONTAINS(LCASE(STR(?title)), LCASE("${escaped}")))`);
    } else {
      const [token] = normalizedQuery
        .trim()
        .split(' ')
        .sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a)) || b.length - a.length);
      const prefilter = token
        ? `CONTAINS(LCASE(STR(?title)), LCASE("${escapeSparqlString(token)}")) && `
        : '';
      // Alternation (not a [...] class) for multi-byte UTF-8 spaces so
      // byte-oriented PCRE builds still match exact UTF-8 sequences.
      const wsPattern = '([ \\\\t\\\\r\\\\n]|\u00A0|\u202F|\u2007|\u2009)+';
      const title = `REPLACE(STR(?title), "${wsPattern}", " ")`;
      whereLines.push(`    FILTER(${prefilter}CONTAINS(LCASE(${title}), LCASE("${escaped}")))`);
    }

    // Date filters
    if (params.date_from) {
      whereLines.push(`    FILTER(?date >= "${params.date_from}"^^xsd:date)`);
    }
    if (params.date_to) {
      whereLines.push(`    FILTER(?date <= "${params.date_to}"^^xsd:date)`);
    }

    // No ORDER BY: `ORDER BY DESC(?date)` forces Virtuoso to materialize ALL
    // matching expressions before applying LIMIT — live-verified to time out for
    // broad title terms ("data protection", "Datenschutz"). Instead we oversample
    // (so Virtuoso can stream-abort early) and sort/dedup/slice client-side in
    // sparqlQuery(). Trade-off: results are "newest-first within the fetched
    // sample", not globally newest.
    const oversampledLimit = Math.min(params.limit * 3, 150);

    const query = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT DISTINCT ?work ?celex ?title ?date ?resType WHERE {',
      ...whereLines,
      '}',
      `LIMIT ${oversampledLimit}`,
    ].join('\n');

    return query;
  }

  /**
   * Executes a SPARQL query against the EU Publications Office endpoint.
   * Merges provided params with defaults before building and executing the query.
   */
  async sparqlQuery(
    query: string,
    params?: Partial<SparqlQueryParams>,
  ): Promise<{ results: SearchResult[]; sparql: string }> {
    const fullParams: SparqlQueryParams = {
      query,
      resource_type: params?.resource_type ?? 'any',
      language: params?.language ?? DEFAULT_LANGUAGE,
      limit: params?.limit ?? DEFAULT_LIMIT,
      date_from: params?.date_from,
      date_to: params?.date_to,
    };

    const sparql = this.buildSparqlQuery(fullParams);

    const data = await this.executeSparql<SparqlResponse>(sparql);
    return { results: this.searchResults(data, fullParams.language, fullParams.limit), sparql };
  }

  private searchResults(data: SparqlResponse, language: string, limit: number): SearchResult[] {
    const httpLang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;
    const rows = data.results.bindings.map((b) => ({
      celex: b.celex.value,
      title: b.title.value,
      date: b.date?.value ?? '',
      type: b.resType.value,
      eurlex_url: `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${b.celex.value}`,
    }));
    return sortDedupSlice(rows, limit);
  }

  /**
   * Executes an already-validated raw SPARQL query (the `eurlex_sparql` escape
   * hatch) and returns the endpoint's SPARQL 1.1 JSON result verbatim. This is the
   * ONLY path that runs caller-authored SPARQL, so the read-only guard and LIMIT
   * policy (validateAndPrepareSparql in tools/sparql.ts) MUST run before it — this
   * method deliberately does no validation, it only reuses executeSparql's transport
   * (POST, timeout, retry-on-5xx, JSON parse). Typed `unknown` because the shape
   * depends on the query (SELECT bindings vs. ASK boolean); the tool narrows it.
   */
  async executeRawSparql(query: string): Promise<unknown> {
    return this.executeSparql<unknown>(query);
  }

  /**
   * Share the raw rendition and lazily derived plain text by CELEX and language.
   * Translate 404/406 after the shared load so direct and consolidated callers
   * each receive their own guidance and retain the original download error.
   */
  private async fetchCellarDocument(
    celexId: string,
    language: string,
    format: 'plain' | 'xhtml',
    context: { notFoundError: string; notAcceptableError: string },
  ): Promise<DocumentText> {
    let document: DocumentRendition;
    try {
      document = await this.documentCache.getOrLoad(`${celexId}|${language}`, async () => ({
        raw: await this.downloadDocument(celexId, language),
      }));
    } catch (error) {
      if (error instanceof HttpStatusError) {
        if (error.status === 404) {
          throw new HttpStatusError(context.notFoundError, 404, { cause: error });
        }
        if (error.status === 406) {
          throw new HttpStatusError(context.notAcceptableError, 406, { cause: error });
        }
      }
      throw error;
    }
    const content =
      format === 'xhtml' ? document.raw : (document.plain ??= stripHtml(document.raw));
    if (isExtract(celexId, document.raw)) {
      const baseId = celexId.replace(/_EXT$/, '');
      return {
        raw: document.raw,
        celexId,
        content,
        note: `This is an extract of ${baseId}. Paragraphs may be missing. Use ${baseId} for metadata and citations.`,
      };
    }
    return { raw: document.raw, celexId, content };
  }

  /**
   * Negotiate XHTML or HTML in the requested language and follow redirects.
   * Each attempt has its own timeout. All readers share the same retry sequence
   * for transient failures, pending renditions and empty bodies.
   */
  private async downloadDocument(celexId: string, language: string): Promise<string> {
    const httpLang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;
    const url = cellarDocumentUrl(celexId);

    return this.withRetry(async () => {
      const options = {
        headers: {
          // Prefer XHTML but allow legacy HTML (e.g. older judgments).
          Accept: 'application/xhtml+xml, text/html',
          'Accept-Language': httpLang,
        },
        signal: requestSignal(),
      };
      const response = await fetch(url, { ...options, method: 'GET', redirect: 'follow' });
      if (response.status !== 300) return this.readRendition(response);

      // One timeout and retry budget covers the whole rendition. Never cache or
      // return an incomplete proposal if an annex fails to download.
      const page = `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${celexId}`;
      const choices = parseCellarChoices(await response.text());
      const urls =
        choices?.kind === 'alternatives'
          ? await this.selectXhtml(choices.urls, options)
          : choices?.urls;
      if (!urls) {
        throw new HttpStatusError(
          `Document ${celexId} has ambiguous alternatives (HTTP 300). Select a rendition at ${page}`,
          300,
        );
      }
      const parts: string[] = [];
      for (const part of urls) {
        // Inspect 3xx without following the link or retrying a redirect as a network error.
        const item = await fetch(part, { ...options, redirect: 'manual' });
        const mime = itemMime(item);
        const validType =
          choices?.kind === 'alternatives'
            ? mime === 'application/xhtml+xml'
            : isTextRendition(mime);
        if ((item.status >= 300 && item.status < 500) || (item.status === 200 && !validType)) {
          // A missing part is not a missing CELEX. Leave 202 and 5xx to the retry policy.
          const name = part.slice(part.lastIndexOf('/') + 1);
          throw new Error(
            `Document ${celexId} could not be assembled. ${name} returned HTTP ${item.status} (${mime ?? 'unknown format'}). See ${page}`,
          );
        }
        parts.push(await this.readRendition(item));
      }
      return parts.join('\n\n');
    });
  }

  // Cellar swaps the HTML and XHTML labels on 62011TJ0237. Probe the actual
  // formats and only resolve the known pair of XHTML and simplified HTML.
  private async selectXhtml(urls: string[], options: RequestInit): Promise<string[] | null> {
    const types = await Promise.all(
      urls.map(async (url) => {
        const head = await fetch(url, { ...options, method: 'HEAD', redirect: 'manual' });
        if (head.status === 202 || head.status >= 500) {
          throw new HttpStatusError(`Rendition check failed: HTTP ${head.status}`, head.status);
        }
        return head.status === 200 ? itemMime(head) : undefined;
      }),
    );
    const index = types.indexOf('application/xhtml+xml');
    return index >= 0 && types.includes('text/html') ? [urls[index]] : null;
  }

  private async readRendition(response: Response): Promise<string> {
    // 202 Accepted: Cellar is still generating the rendition (ok===true, so this
    // must precede the response.ok check). Retryable — surfacing the placeholder
    // body as success would give downstream callers no signal to fall back.
    if (response.status === 202) {
      throw new HttpStatusError(
        'Cellar is still generating this document rendition (HTTP 202). Retry in a few seconds.',
        202,
      );
    }

    if (!response.ok) {
      throw new HttpStatusError(`Fetch error: ${response.status}`, response.status);
    }

    const mime = itemMime(response);
    if (response.status === 206 || !isTextRendition(mime)) {
      throw new Error(
        `Expected a complete text rendition. Received HTTP ${response.status} (${mime ?? 'unknown format'}).`,
      );
    }

    const body = await response.text();
    // Cellar can omit the media type or label a PDF as text. For a header
    // after stray bytes, require the trailer too so quoted examples survive.
    if (
      body.trimStart().startsWith('%PDF-') ||
      (body.slice(0, 1024).includes('%PDF-') && body.trimEnd().endsWith('%%EOF'))
    ) {
      throw new Error('Expected a complete text rendition. Received a PDF document.');
    }
    if (!hasRenditionContent(body)) {
      throw new EmptyBodyError(
        'Cellar returned an empty document body. The rendition may still be generating — retry in a few seconds.',
      );
    }
    return body;
  }

  /**
   * Fetches a document from Cellar by CELEX identifier using content negotiation.
   * Uses Accept-Language header to select the language variant.
   */
  async fetchDocument(
    celex_id: string,
    language: string,
    format: 'plain' | 'xhtml' = 'xhtml',
  ): Promise<string> {
    return (await this.fetchDocumentWithSource(celex_id, language, format)).content;
  }

  /** Keep the actual source ID with the text so offsets and later pages refer to the same rendition. */
  async fetchDocumentWithSource(
    celexId: string,
    language: string,
    format: 'plain' | 'xhtml',
  ): Promise<DocumentText> {
    const read = (celex_id: string): Promise<DocumentText> =>
      this.fetchCellarDocument(celex_id, language, format, {
        notFoundError: `Document not found: ${celex_id}. Cellar holds no XHTML or HTML rendition for it — the document may be PDF-only on EUR-Lex, or the CELEX ID may be wrong.`,
        notAcceptableError: `Document ${celex_id} is not available in XHTML format. Older documents may only exist as PDF on EUR-Lex.`,
      });
    try {
      return await read(celexId);
    } catch (error) {
      if (
        !(error instanceof HttpStatusError) ||
        error.status !== 404 ||
        !EXTRACT_BASE_REGEX.test(celexId)
      ) {
        throw error;
      }
      try {
        return await read(`${celexId}_EXT`);
      } catch (fallbackError) {
        if (fallbackError instanceof HttpStatusError && fallbackError.status === 404) throw error;
        throw fallbackError;
      }
    }
  }

  /**
   * Fetches Cellar's work-level REST notice for a CELEX ID. Returns null when
   * Cellar has no notice for it (404/406). Retries on network errors, timeouts,
   * HTTP 5xx, and 202 (notice still being generated).
   */
  private async fetchNotice(celexId: string): Promise<string | null> {
    const url = cellarDocumentUrl(celexId);

    return this.withRetry(async () => {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: CELLAR_NOTICE_ACCEPT },
        redirect: 'follow',
        signal: requestSignal(),
      });

      if (response.status === 404 || response.status === 406) return null;

      if (response.status === 202) {
        throw new HttpStatusError(
          'Cellar is still generating this notice (HTTP 202). Retry in a few seconds.',
          202,
        );
      }

      if (!response.ok) {
        throw new HttpStatusError(`Notice fetch error: ${response.status}`, response.status);
      }

      const body = await response.text();
      // A 2xx with a blank body is Cellar mid-render (see fetchCellarDocument) — retryable,
      // and never cached as "no effect dates".
      if (body.trim() === '') {
        throw new EmptyBodyError(
          'Cellar returned an empty notice body. The notice may still be generating — retry in a few seconds.',
        );
      }
      return body;
    });
  }

  /**
   * Typed effect dates (entry into force / application) of an act from the
   * Cellar notice — the only place Cellar exposes the date type. Null when
   * Cellar holds no notice for the CELEX; an empty array when the notice has
   * no effect-date blocks. Cached per CELEX (the notice is language-independent).
   */
  async effectDatesQuery(celexId: string): Promise<EffectDate[] | null> {
    const dates = await this.effectDatesCache.getOrLoad(celexId, async () => {
      const xml = await this.fetchNotice(celexId);
      return xml === null ? null : parseNoticeEffectDates(xml);
    });
    return dates === null ? null : dates.map((d) => ({ ...d }));
  }

  /**
   * Builds a SPARQL query to retrieve metadata for a given CELEX ID.
   */
  buildMetadataQuery(celexId: string, language: string): string {
    // 3-letter code = language-authority URI suffix; ISO tag drives LANG() filters.
    const lang = language;
    const langLower = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;

    const query = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX skos: <http://www.w3.org/2004/02/skos/core#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      // Every scalar is aggregated so a multi-valued property (notably
      // resource_legal_date_entry-into-force, which holds BOTH the entry-into-force
      // and the application date(s)) can never fan out into several rows — the
      // previous GROUP BY over the scalars themselves did exactly that, and
      // bindings[0] then picked an arbitrary row (issue #48).
      'SELECT (SAMPLE(?titleRaw) AS ?title) (MIN(?dateDocRaw) AS ?dateDoc)',
      '  (SAMPLE(?doNotIndexRaw) AS ?doNotIndex)',
      '  (GROUP_CONCAT(DISTINCT STR(?dateForceRaw); separator="|||") AS ?dateForces)',
      '  (GROUP_CONCAT(DISTINCT STR(?dateEndRaw); separator="|||") AS ?dateEnds)',
      '  (SAMPLE(?inForceRaw) AS ?inForce)',
      '  (GROUP_CONCAT(DISTINCT STR(?dateTransRaw); separator="|||") AS ?dateTrans)',
      '  (SAMPLE(?resTypeRaw) AS ?resType)',
      '  (GROUP_CONCAT(DISTINCT ?authorName; separator="|||") AS ?authors)',
      '  (GROUP_CONCAT(DISTINCT ?evLabel; separator="|||") AS ?eurovoc)',
      '  (GROUP_CONCAT(DISTINCT ?dirCode; separator="|||") AS ?dirCodes)',
      '  (GROUP_CONCAT(DISTINCT ?basisCelex; separator="|||") AS ?legalBases)',
      'WHERE {',
      // Exact typed xsd:string literal (#108): Cellar stores CELEX IDs as
      // xsd:string (50k/50k live sample, 2026-12-10). FILTER(STR(?celexVal) = …)
      // defeats Virtuoso's (P,O,S) index lookup and caused >30s timeouts on
      // GDPR/DSA/etc.; matching the typed literal directly answers in <1s.
      `  ?work cdm:resource_legal_id_celex "${escapeSparqlString(celexId)}"^^xsd:string .`,
      '  OPTIONAL { ?work cdm:do_not_index ?doNotIndexRaw . }',
      // National measures may have no expression in this language at all.
      '  OPTIONAL {',
      '    ?expr cdm:expression_belongs_to_work ?work .',
      `    ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${lang}> .`,
      '    ?expr cdm:expression_title ?titleRaw .',
      '  }',
      '  OPTIONAL { ?work cdm:work_date_document ?dateDocRaw . }',
      '  OPTIONAL { ?work cdm:resource_legal_date_entry-into-force ?dateForceRaw . }',
      '  OPTIONAL { ?work cdm:resource_legal_date_end-of-validity ?dateEndRaw . }',
      '  OPTIONAL { ?work cdm:resource_legal_in-force ?inForceRaw . }',
      '  OPTIONAL { ?work cdm:directive_date_transposition ?dateTransRaw . }',
      '  OPTIONAL {',
      '    ?work cdm:work_has_resource-type ?resTypeUri .',
      '    BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?resTypeRaw)',
      '  }',
      // Authors: institutional agents are authority URIs (e.g. .../corporate-body/EP)
      // whose human-readable name lives in skos:prefLabel; person agents (Advocates
      // General, judges — CJEU acts, #52) are cdm:person resources under
      // .../resource/cellar/<uuid> instead, carrying cdm:agent_name and no
      // skos:prefLabel. Prefer the request-language label, fall back to English,
      // then cdm:agent_name, last resort the URI tail (raw UUID for persons).
      '  OPTIONAL {',
      '    ?work cdm:work_created_by_agent ?agent .',
      `    OPTIONAL { ?agent skos:prefLabel ?agentLabelLang . FILTER(LANG(?agentLabelLang) = "${langLower}") }`,
      '    OPTIONAL { ?agent skos:prefLabel ?agentLabelEn . FILTER(LANG(?agentLabelEn) = "en") }',
      '    OPTIONAL { ?agent cdm:agent_name ?agentName . }',
      '    BIND(COALESCE(?agentLabelLang, ?agentLabelEn, ?agentName, REPLACE(STR(?agent), "^.*/", "")) AS ?authorName)',
      '  }',
      '  OPTIONAL {',
      '    ?work cdm:work_is_about_concept_eurovoc ?evConcept .',
      '    ?evConcept skos:prefLabel ?evLabel .',
      `    FILTER(LANG(?evLabel) = "${langLower}")`,
      '  }',
      // Directory codes: emit "{code-tail}: {label}" (label in the request language),
      // or the bare code tail when no label exists. Code tail = URI fragment after '/'.
      '  OPTIONAL {',
      '    ?work cdm:resource_legal_is_about_concept_directory-code ?dirCodeUri .',
      '    BIND(REPLACE(STR(?dirCodeUri), "^.*/", "") AS ?dirTail)',
      `    OPTIONAL { ?dirCodeUri skos:prefLabel ?dirLabel . FILTER(LANG(?dirLabel) = "${langLower}") }`,
      '    BIND(IF(BOUND(?dirLabel), CONCAT(?dirTail, ": ", STR(?dirLabel)), ?dirTail) AS ?dirCode)',
      '  }',
      // Legal basis: the acts this act is based on, reported by their CELEX IDs.
      '  OPTIONAL {',
      '    ?work cdm:resource_legal_based_on_resource_legal ?basis .',
      '    ?basis cdm:resource_legal_id_celex ?basisCelex .',
      '  }',
      '}',
      'GROUP BY ?work',
    ].join('\n');

    return query;
  }

  /**
   * Fetches metadata for a CELEX ID from the SPARQL endpoint.
   */
  async metadataQuery(celexId: string, language: string): Promise<MetadataResult> {
    const cacheKey = `${celexId}|${language}`;
    const result = await this.metadataCache.getOrLoad(cacheKey, () =>
      this.loadMetadata(celexId, language),
    );
    // Both concurrent readers and later cache hits own their arrays and nested dates.
    return structuredClone(result);
  }

  private async loadMetadata(celexId: string, language: string): Promise<MetadataResult> {
    const sparql = this.buildMetadataQuery(celexId, language);

    const data = await this.executeSparql<MetadataSparqlResponse>(sparql, 'lookup');

    if (data.results.bindings.length === 0) {
      throw new Error(`No metadata found for CELEX: ${celexId}`);
    }

    const parseBoolean = (value: string | undefined): boolean | null => {
      if (value === 'true' || value === '1') return true;
      if (value === 'false' || value === '0') return false;
      return null;
    };

    // Keep the requested translation (#104). Among equally translated siblings,
    // prefer the indexed work: 51989PC0094 also has a sparse do_not_index copy
    // missing the end date, legal basis and descriptors. Never discard a lone work.
    const translated = data.results.bindings.filter((row) => row.title?.value);
    const candidates = translated.length ? translated : data.results.bindings;
    const binding =
      candidates.find((row) => parseBoolean(row.doNotIndex?.value) !== true) ?? candidates[0];
    const httpLang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;

    const splitConcat = (value: string | undefined): string[] => {
      if (!value) return [];
      return value.split('|||').filter((s) => s !== '');
    };

    const splitDistinctSorted = (value: string | undefined): string[] =>
      [...new Set(splitConcat(value))].sort();

    // Empty/missing date strings become null (not ''); the caller can then treat
    // "unknown" distinctly from a real date.
    const normalizeDate = (value: string | undefined): string | null => {
      return value ? value : null;
    };

    // Cellar uses 9999-12-31 as an "open-ended / no end of validity" sentinel.
    // An act can carry concrete provision-specific end dates alongside 9999-12-31
    // (e.g. 32015L2366, 32009L0138): preserve all concrete dates in
    // dates_end_of_validity, while keeping scalar date_end_of_validity null when
    // the sentinel is present so we never imply full invalidity.
    const rawEndDates = splitDistinctSorted(binding.dateEnds?.value);
    const hasOpenEndedSentinel = rawEndDates.includes('9999-12-31');
    const datesEndOfValidity = rawEndDates.filter((d) => d !== '9999-12-31');
    const dateEndNormalized = hasOpenEndedSentinel ? null : (datesEndOfValidity.at(-1) ?? null);

    const datesTransposition = splitDistinctSorted(binding.dateTrans?.value);
    const dateTransposition = datesTransposition[0] ?? null;

    const dateDocument = normalizeDate(binding.dateDoc?.value);
    // All effect dates Cellar holds (entry into force AND application dates),
    // ascending. Their type is only known from the REST notice — see
    // effectDatesQuery(); here they are 'unknown' and the entry-into-force
    // date is picked heuristically.
    const effectDates = splitDistinctSorted(binding.dateForces?.value);

    const result: MetadataResult = {
      celex_id: celexId,
      title: binding.title?.value ?? '',
      date_document: dateDocument,
      date_entry_into_force: selectEntryIntoForce(effectDates, dateDocument),
      date_application: null,
      dates_effect: effectDates.map((date) => ({ date, type: 'unknown' as const, note: null })),
      date_end_of_validity: dateEndNormalized,
      dates_end_of_validity: datesEndOfValidity,
      in_force: parseBoolean(binding.inForce?.value),
      date_transposition: dateTransposition,
      dates_transposition: datesTransposition,
      resource_type: binding.resType?.value ?? '',
      authors: splitConcat(binding.authors?.value),
      eurovoc_concepts: splitConcat(binding.eurovoc?.value),
      directory_codes: splitConcat(binding.dirCodes?.value),
      legal_basis: splitConcat(binding.legalBases?.value),
      eurlex_url: `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${celexId}`,
    };

    return result;
  }

  /** Keep multi-valued judgment fields out of the main metadata joins (#128). */
  async judgmentQuery(celexId: string, includeReferences: boolean): Promise<JudgmentDetails> {
    const key = `${celexId}|${includeReferences}`;
    const details = await this.judgmentCache.getOrLoad(key, async () => {
      const paths = {
        procedure_languages: 'cdm:case-law_uses_procedure_language',
        advocates_general: 'cdm:case-law_delivered_by_advocate-general/cdm:agent_name',
        opinion_celex_ids:
          'cdm:case-law_has_conclusions_opinion_advocate-general/cdm:resource_legal_id_celex',
        judges_rapporteur: 'cdm:case-law_delivered_by_judge/cdm:agent_name',
        court_formations: 'cdm:case-law_delivered_by_court-formation',
        ...(includeReferences && {
          national_decisions: 'cdm:case-law_national-judgement',
          literature: 'cdm:case-law_article_journal_related',
        }),
      };
      // One CELEX bounds the lookup. A row LIMIT here would undercount the literature.
      const sparql = [
        'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
        'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
        'SELECT DISTINCT ?field ?value WHERE {',
        `  ?work cdm:resource_legal_id_celex "${escapeSparqlString(celexId)}"^^xsd:string .`,
        Object.entries(paths)
          .map(([field, path]) => `  { ?work ${path} ?value . BIND("${field}" AS ?field) }`)
          .join('\n  UNION\n'),
        '} ORDER BY ?field ?value',
      ].join('\n');
      interface Row {
        field: SparqlBindingValue;
        value: SparqlBindingValue;
      }
      const { results } = await this.executeSparql<{ results: { bindings: Row[] } }>(
        sparql,
        'lookup',
      );
      const values = (field: keyof typeof paths): string[] => {
        const found = results.bindings
          .filter((row) => row.field.value === field)
          .map(({ value: { type, value } }) =>
            type === 'uri' ? value.slice(value.lastIndexOf('/') + 1) : value.trim(),
          );
        return [...new Set(found.filter(Boolean))];
      };
      const result: JudgmentDetails = {
        procedure_languages: values('procedure_languages'),
        advocates_general: values('advocates_general'),
        opinion_celex_ids: values('opinion_celex_ids'),
        judges_rapporteur: values('judges_rapporteur'),
        court_formations: values('court_formations'),
      };
      if (includeReferences) {
        // Deduplicate whole fragments after normalizing XML layout. Joined cases can
        // repeat the same *A9* line under different case headings (62018CJ0698).
        const fragments = values('national_decisions').map((xml) =>
          stripHtml(xml).trim().replace(/\n\s*/g, '\n'),
        );
        result.national_decisions = [...new Set(fragments)]
          .filter(Boolean)
          .flatMap((fragment) => fragment.split('\n'));
        const literature = values('literature').sort((a, b) =>
          a.localeCompare(b, 'en', { numeric: true }),
        );
        result.literature = literature.slice(0, 20);
        result.literature_total = literature.length;
        result.literature_truncated = literature.length > result.literature.length;
      }
      return result;
    });
    return structuredClone(details);
  }

  /** Follow the proposal and dossier links, excluding ordinary citations (#127). */
  async preparatoryQuery({
    celex_id,
    language,
    limit,
  }: {
    celex_id: string;
    language: string;
    limit: number;
  }): Promise<PreparatoryResult> {
    // Assessments can link to the proposal (AI Act) or from it (GDPR).
    // The dossier can also contain the adopted act itself. Keep sector 5 only.
    const sparql = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      'SELECT ?celex (MIN(STR(?typeRaw)) AS ?type) (MAX(STR(?dateRaw)) AS ?date) WHERE {',
      `  ?act cdm:resource_legal_id_celex "${escapeSparqlString(celex_id)}"^^xsd:string .`,
      '  { ?act cdm:resource_legal_adopts_resource_legal ?doc }',
      '  UNION { ?act cdm:work_part_of_dossier ?dossier . ?doc cdm:work_part_of_dossier ?dossier }',
      '  UNION {',
      '    VALUES ?rel {',
      '      cdm:work_related_to_work cdm:resource_legal_influences_resource_legal',
      '      cdm:resource_legal_amends_resource_legal',
      '      cdm:resource_legal_contains_ep_opinion_on_resource_legal',
      '      cdm:resource_legal_contains_eesc_opinion_on_resource_legal',
      '      cdm:resource_legal_contains_cor_opinion_on_resource_legal',
      '    }',
      '    ?act cdm:resource_legal_adopts_resource_legal ?proposal . ?doc ?rel ?proposal',
      '  }',
      '  UNION {',
      '    ?act cdm:resource_legal_adopts_resource_legal ?proposal .',
      '    ?proposal cdm:work_related_to_work ?doc',
      '  }',
      '  ?doc cdm:resource_legal_id_celex ?celex .',
      '  FILTER(STRSTARTS(STR(?celex), "5"))',
      '  OPTIONAL { ?doc cdm:work_has_resource-type ?typeRaw }',
      '  OPTIONAL { ?doc cdm:work_date_document ?dateRaw }',
      '}',
      'GROUP BY ?celex',
      'ORDER BY ?date ?celex',
      `LIMIT ${limit + 1}`,
    ].join('\n');
    interface Row {
      celex: SparqlBindingValue;
      type?: SparqlBindingValue;
      date?: SparqlBindingValue;
    }
    const {
      results: { bindings },
    } = await this.executeSparql<{ results: { bindings: Row[] } }>(sparql, 'lookup');
    const locale = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;
    const results = bindings.slice(0, limit).map(({ celex, type, date }) => ({
      celex: celex.value,
      type: type?.value.split('/').pop() ?? '',
      date: date?.value ?? '',
      eurlex_url: `${EURLEX_BASE}/${locale}/TXT/?uri=CELEX:${celex.value}`,
    }));
    return { celex_id, results, returned: results.length, truncated: bindings.length > limit };
  }

  /**
   * Builds a SPARQL query to retrieve citations/relationships for a given CELEX ID.
   */
  buildCitationsQuery(
    celexId: string,
    language: string,
    direction: 'cites' | 'cited_by' | 'both',
    limit: number,
  ): string {
    // 3-letter code = language-authority URI suffix (no mapping needed).
    const lang = language;
    const escaped = escapeSparqlString(celexId);

    // Exact typed xsd:string literal so Virtuoso uses the CELEX index (#108).
    const sourceFilter = `    ?sourceWork cdm:resource_legal_id_celex "${escaped}"^^xsd:string .`;

    const citesBlock = [
      '  {',
      sourceFilter,
      '    { ?sourceWork cdm:work_cites_work ?relWork . BIND("cites" AS ?rel) }',
      '    UNION',
      '    { ?sourceWork cdm:resource_legal_based_on_resource_legal ?relWork . BIND("based_on" AS ?rel) }',
      '    UNION',
      '    { ?sourceWork cdm:resource_legal_amends_resource_legal ?relWork . BIND("amends" AS ?rel) }',
      '    UNION',
      '    { ?sourceWork cdm:resource_legal_repeals_resource_legal ?relWork . BIND("repeals" AS ?rel) }',
      '  }',
    ].join('\n');

    const citedByBlock = [
      '  {',
      `    ?relWork cdm:work_cites_work ?sourceWork .`,
      sourceFilter,
      '    BIND("cited_by" AS ?rel)',
      '  }',
      '  UNION',
      '  {',
      `    ?relWork cdm:resource_legal_based_on_resource_legal ?sourceWork .`,
      sourceFilter,
      '    BIND("basis_for" AS ?rel)',
      '  }',
      '  UNION',
      '  {',
      `    ?relWork cdm:resource_legal_amends_resource_legal ?sourceWork .`,
      sourceFilter,
      '    BIND("amended_by" AS ?rel)',
      '  }',
      '  UNION',
      '  {',
      `    ?relWork cdm:resource_legal_repeals_resource_legal ?sourceWork .`,
      sourceFilter,
      '    BIND("repealed_by" AS ?rel)',
      '  }',
    ].join('\n');

    let body: string;
    if (direction === 'cites') body = citesBlock;
    else if (direction === 'cited_by') body = citedByBlock;
    else body = `${citesBlock}\n  UNION\n${citedByBlock}`;

    return [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT ?celex ?rel (MIN(STR(?titleRaw)) AS ?title) (MAX(STR(?dateRaw)) AS ?date)',
      '       (MIN(?typeRaw) AS ?resType) WHERE {',
      body,
      '  ?relWork cdm:resource_legal_id_celex ?celex .',
      '  ?relWork cdm:work_has_resource-type ?resTypeUri .',
      '  BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?typeRaw)',
      `  ?relExpr cdm:expression_belongs_to_work ?relWork .`,
      `  ?relExpr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${lang}> .`,
      '  ?relExpr cdm:expression_title ?titleRaw .',
      '  OPTIONAL { ?relWork cdm:work_date_document ?dateRaw . }',
      '}',
      'GROUP BY ?celex ?rel',
      'ORDER BY DESC(?date) ?celex ?rel',
      `LIMIT ${limit}`,
    ].join('\n');
  }

  /**
   * Runs one directional citations query and parses its bindings into entries.
   */
  private async fetchCitationEntries(
    celexId: string,
    language: string,
    direction: 'cites' | 'cited_by',
    limit: number,
  ): Promise<CitationEntry[]> {
    const httpLang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;
    // One extra distinct edge tells us whether this direction was truncated.
    const sparql = this.buildCitationsQuery(celexId, language, direction, limit + 1);
    const data = await this.executeSparql<CitationsSparqlResponse>(sparql, 'lookup');

    const seen = new Set<string>();
    const entries: CitationEntry[] = [];
    for (const b of data.results.bindings) {
      const rel = b.rel.value;
      if (!VALID_RELATIONSHIPS.has(rel as CitationEntry['relationship'])) {
        throw new Error(`Unexpected relationship value from SPARQL: ${rel}`);
      }
      const key = `${b.celex.value}:${rel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        celex: b.celex.value,
        title: b.title.value,
        date: b.date?.value ?? '',
        type: b.resType.value,
        relationship: rel as CitationEntry['relationship'],
        eurlex_url: `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${b.celex.value}`,
      });
    }
    return entries;
  }

  /**
   * Fetches citations/relationships for a CELEX ID from the SPARQL endpoint.
   *
   * For `both`, the two directions are queried separately (each with roughly half
   * the limit) and run in parallel. A single combined UNION query ordered by date
   * lets recent `cited_by` rows crowd out the `cites` side entirely — live-verified.
   * Splitting guarantees a balanced result. `cites`-side entries are listed first.
   */
  async citationsQuery(
    celexId: string,
    language: string,
    direction: 'cites' | 'cited_by' | 'both',
    limit: number,
  ): Promise<CitationsResult> {
    let citations: CitationEntry[];
    const truncated: CitationsResult['truncated'] = { cites: null, cited_by: null };

    if (direction === 'both') {
      const outgoing = Math.ceil(limit / 2);
      const incoming = Math.floor(limit / 2);
      const [citesEntries, citedByEntries] = await Promise.all([
        this.fetchCitationEntries(celexId, language, 'cites', outgoing),
        this.fetchCitationEntries(celexId, language, 'cited_by', Math.max(1, incoming)),
      ]);
      // With a single slot, prefer cites but avoid a false empty response.
      const takeIncoming = limit === 1 && citesEntries.length === 0 ? 1 : incoming;
      citations = [...citesEntries.slice(0, outgoing), ...citedByEntries.slice(0, takeIncoming)];
      truncated.cites = citesEntries.length > outgoing;
      truncated.cited_by = citedByEntries.length > takeIncoming;
    } else {
      const entries = await this.fetchCitationEntries(celexId, language, direction, limit);
      citations = entries.slice(0, limit);
      truncated[direction] = entries.length > limit;
    }

    // counts classify by relationship, so they stay correct for every direction.
    const cites = citations.filter((c) => CITES_SIDE_RELATIONSHIPS.has(c.relationship)).length;

    return {
      celex_id: celexId,
      citations,
      total: citations.length,
      counts: { cites, cited_by: citations.length - cites },
      truncated,
    };
  }

  /**
   * Maps the `court` enum to the CDM corporate-body authority code that authors
   * the ruling (`cdm:work_created_by_agent`). Live-verified 2026-07-05:
   * Court of Justice rulings carry `.../corporate-body/CJ`, General Court rulings
   * `.../corporate-body/GCEU`. Keys are exactly the non-"any" `COURTS` enum values.
   */
  private static readonly COURT_AGENT_MAP: Record<string, string> = {
    COURT_JUSTICE: 'CJ',
    GENERAL_COURT: 'GCEU',
  };

  /**
   * Builds a SPARQL SELECT for CJEU case law. The four primary inputs (query,
   * celex_id, ecli, related_celex) act as AND constraints and may be combined;
   * the calling schema guarantees at least one is present.
   *
   * Case law is delimited by sector 6 (`resource_legal_id_sector "6"`), the CDM
   * "case law" sector — probed 2026-07-05. `related_celex` uses the precise
   * `cdm:case-law_interpretes_resource_legal` relation (case law that *interprets*
   * the act, 72 works for the GDPR) rather than the broader `work_cites_work`
   * (334 works, any mention). The `court` dimension maps to the authoring
   * corporate body (CJ / GCEU); `type` to the case-law resource-type.
   *
   * ORDER BY policy mirrors the timeout learnings: a title-only `query` scan is a
   * broad title-substring search (like sparqlQuery) — NO ORDER BY, oversample and
   * sort client-side. Any of celex_id/ecli/related_celex anchors the query to a
   * small result set, where ORDER BY DESC(?date) is safe. We oversample the LIMIT
   * in both cases so the client-side dedup-by-CELEX (a work can carry several
   * resource-types) cannot drop the result count below the requested `limit`.
   */
  buildCaseLawQuery(params: CaseLawQueryParams, candidateCelexes?: string[]): string {
    // params.language / params.type / params.court are Zod-validated enums; user
    // free-text (query, celex_id, ecli, related_celex) only enters via
    // escapeSparqlString. The 3-letter language code IS the language-URI suffix.
    const lang = params.language;
    const hasCelexCandidates = Boolean(candidateCelexes?.length);

    const whereLines: string[] = [];

    // Case-number fast-path (#97) and exact celex_id / ecli lookups (#108):
    // anchor on the typed literal(s) with VALUES at the very top of WHERE so
    // Virtuoso drives from the (P,O,S) index (~60–300 ms vs 3–29 s for
    // FILTER(STR(...)) or title CONTAINS scans). Plain untyped literals return
    // 0 rows in Virtuoso because resource_legal_id_celex and case-law_ecli are
    // typed xsd:string. Note: candidateCelexes and params.celex_id are mutually
    // exclusive (caseLawQuery skips the fast-path when celex_id is given).
    const celexAnchorBound = hasCelexCandidates || Boolean(params.celex_id);
    if (candidateCelexes?.length) {
      const valuesList = candidateCelexes
        .map((id) => `"${escapeSparqlString(id)}"^^xsd:string`)
        .join(' ');
      whereLines.push(
        `    VALUES ?celex { ${valuesList} }`,
        '    ?work cdm:resource_legal_id_celex ?celex .',
      );
    } else if (params.celex_id) {
      whereLines.push(
        `    VALUES ?celex { "${escapeSparqlString(params.celex_id)}"^^xsd:string }`,
        '    ?work cdm:resource_legal_id_celex ?celex .',
      );
    }

    // ECLI anchor at top of WHERE when provided (#108; 50k/50k live sample
    // 2026-12-10). Cellar stores ECLIs in uppercase canonical form; normalize
    // case-insensitive schema input to uppercase here before it enters SPARQL.
    if (params.ecli) {
      whereLines.push(
        `    VALUES ?ecli { "${escapeSparqlString(params.ecli.toUpperCase())}"^^xsd:string }`,
        '    ?work cdm:case-law_ecli ?ecli .',
      );
    }

    // Resource type (case-law procedure type). Same rationale as buildSparqlQuery:
    // BIND the exact filtered type as ?resType so a multi-type work cannot report
    // a different type than the one filtered on; for 'any' derive it from the URI.
    if (params.type !== 'any') {
      whereLines.push(
        `    ?work cdm:work_has_resource-type <http://publications.europa.eu/resource/authority/resource-type/${params.type}> .`,
        `    BIND("${params.type}" AS ?resType)`,
      );
    } else {
      whereLines.push(
        '    ?work cdm:work_has_resource-type ?resTypeUri .',
        '    BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?resType)',
      );
    }

    // Restrict to the case-law sector. STR()-compare because the sector literal is
    // typed xsd:string, which a plain "6" literal does not match in Virtuoso.
    whereLines.push(
      '    ?work cdm:resource_legal_id_sector ?sector .',
      '    FILTER(STR(?sector) = "6")',
    );

    // CELEX identifier (always selected; already bound above in VALUES mode).
    if (!celexAnchorBound) {
      whereLines.push('    ?work cdm:resource_legal_id_celex ?celex .');
    }

    // When no ECLI anchor was provided, fetch ECLI optionally for output.
    if (!params.ecli) {
      whereLines.push('    OPTIONAL { ?work cdm:case-law_ecli ?ecli . }');
    }

    // Case law tied to one provision of the act (#89). Replaces the plain
    // interprets-relation below: the provision sits in owl:Axiom annotations on
    // both the interprets and the cites relation, so both are matched and each
    // row says which. Anchored on the act's CELEX literal, the REGEX only scans
    // that act's annotations — never all literals. The regex is built from
    // parsed digits/letters only. The anchor is a subquery with its own LIMIT,
    // which Virtuoso cannot inline, so it is evaluated first. Inline (and as a
    // subquery without LIMIT) a constant resource-type (type=JUDG) became the
    // driving pattern and timed out (live 2026-12-04, GDPR Art. 17(1), recital
    // 39); with the inner LIMIT the same query answers in seconds. It groups per
    // CELEX and keeps only sector 6, so its LIMIT counts rulings, not
    // annotation rows (EU trade mark regulation Art. 8: 3919 rows, 2192 works —
    // a row cap silently dropped rulings; fixed after review). Grouping on
    // ?celex rather than ?work (using a separate ?srcWork inside the subquery)
    // is required because Cellar sometimes stores all provision axioms on a
    // single-language duplicate work (the language of the case, e.g. DEU-only
    // for 62021CJ0667) while the 23/24-language expressions sit on a sibling
    // work with the same CELEX (#104).
    const provision = params.provision ? parseProvision(params.provision) : null;
    if (params.provision && !provision) {
      throw new Error(`Unrecognised provision "${params.provision}".`);
    }
    if (provision && !params.related_celex) {
      throw new Error('provision requires related_celex (the act the provision belongs to).');
    }
    if (provision && params.related_celex) {
      whereLines.unshift(
        '    {',
        '      SELECT ?celex (GROUP_CONCAT(DISTINCT ?hit; separator=";") AS ?hits) WHERE {',
        '        VALUES (?rel ?ann ?how) {',
        '          (cdm:case-law_interpretes_resource_legal annot:reference_to_modified_location "interprets")',
        '          (cdm:work_cites_work annot:fragment_cited_target "cites")',
        '        }',
        `        ?act cdm:resource_legal_id_celex "${escapeSparqlString(params.related_celex)}"^^xsd:string .`,
        '        ?ax owl:annotatedTarget ?act ; owl:annotatedProperty ?rel ; owl:annotatedSource ?srcWork ; ?ann ?prov .',
        `        FILTER(REGEX(STR(?prov), "${escapeSparqlString(provisionRegex(provision))}"))`,
        '        ?srcWork cdm:resource_legal_id_sector ?anchorSector .',
        '        FILTER(STR(?anchorSector) = "6")',
        '        ?srcWork cdm:resource_legal_id_celex ?celex .',
        '        OPTIONAL { ?ax annot:fragment_citing_source ?paras . }',
        '        BIND(CONCAT(?how, "|", STR(?prov), "|", COALESCE(STR(?paras), "")) AS ?hit)',
        `      } GROUP BY ?celex LIMIT ${CASE_LAW_PROVISION_WORK_LIMIT}`,
        '    }',
      );
    } else if (params.related_celex) {
      // Case law interpreting a given legal act (typed xsd:string anchor, #108).
      whereLines.push(
        `    ?act cdm:resource_legal_id_celex "${escapeSparqlString(params.related_celex)}"^^xsd:string .`,
        '    ?work cdm:case-law_interpretes_resource_legal ?act .',
      );
    }

    // Court filter via the authoring corporate body. params.court is a validated
    // enum, its mapped code is a fixed constant — safe to embed.
    if (params.court !== 'any') {
      const agent = CellarClient.COURT_AGENT_MAP[params.court];
      whereLines.push(
        `    ?work cdm:work_created_by_agent <http://publications.europa.eu/resource/authority/corporate-body/${agent}> .`,
      );
    }

    // Title (REQUIRED) in the requested language.
    whereLines.push(
      '    ?expr cdm:expression_belongs_to_work ?work .',
      `    ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${lang}> .`,
      '    ?expr cdm:expression_title ?title .',
    );

    // Date is OPTIONAL.
    whereLines.push('    OPTIONAL { ?work cdm:work_date_document ?date . }');

    // Title substring filter. Case numbers ("C-131/12") are spelled with
    // different hyphen characters across titles, so a query holding a hyphen
    // matches any of them (issue #87): an OR of literal CONTAINS, no regex.
    // Skipped when candidateCelexes already resolved the case number (#97).
    const parsedCase = params.query ? parseCaseNumber(params.query) : null;
    if (params.query && !hasCelexCandidates) {
      const clauses = caseNumberTitleQueries(params.query)
        .flatMap(hyphenVariants)
        .map((variant) => `CONTAINS(LCASE(STR(?title)), LCASE("${escapeSparqlString(variant)}"))`);
      // Next to another anchor the CELEX can confirm the case number as well.
      // Never add this to the broad title scan: it would test every CELEX.
      if (parsedCase && (params.celex_id || params.ecli || params.related_celex)) {
        clauses.push(`REGEX(STR(?celex), "${caseNumberCelexPattern(parsedCase)}")`);
      }
      whereLines.push(`    FILTER(${clauses.join(' || ')})`);
    }

    // Date filters. Omitted from SPARQL for provision queries (#107) and
    // applied client-side in caseLawQuery() after merging/ranking: Virtuoso
    // silently drops valid rulings when an outer FILTER(?date <= ...) is
    // evaluated over the grouped provision subquery (live-verified 2026-12-10
    // on GDPR Art. 6, date_to=2023-06-30: 14 of 18 returned). The provision
    // query already fetches all matching rulings up to its work/row caps.
    // Trade-off: the outer LIMIT (CASE_LAW_PROVISION_ROW_LIMIT = 10000) now
    // counts out-of-window rows too; hitting either cap sets `truncated: true`
    // before date filtering, so nothing is dropped silently (and the largest
    // known provision set, ~2200 rulings, stays well below the cap).
    if (!provision) {
      // For the interprets relation even a simple typed date comparison drops
      // judgments in Virtuoso (GDPR through 2023-06-30: 26–27 of 30, including
      // a missing 62021CJ0579). Compare ISO days on the act's small result set
      // before ORDER BY/LIMIT. Keep the indexed range for broad title scans.
      const day = params.related_celex ? 'SUBSTR(STR(?date), 1, 10)' : '?date';
      const datatype = params.related_celex ? '' : '^^xsd:date';
      if (params.date_from) {
        whereLines.push(
          `    FILTER(${day} >= "${escapeSparqlString(params.date_from)}"${datatype})`,
        );
      }
      if (params.date_to) {
        whereLines.push(`    FILTER(${day} <= "${escapeSparqlString(params.date_to)}"${datatype})`);
      }
    }

    const hasNarrowAnchor = Boolean(
      params.celex_id || params.ecli || params.related_celex || hasCelexCandidates,
    );
    // A case number has few rows, but some are other cases ("26/64" for "6/64")
    // that caseLawQuery drops afterwards. Do not let them use up a small limit.
    const oversampledLimit = parsedCase ? 150 : Math.min(params.limit * 3, 150);

    if (provision) {
      // All rows, no ORDER BY: caseLawQuery aggregates per ruling and ranks.
      // ?work is omitted from SELECT DISTINCT so duplicate Cellar works with
      // identical projected values collapse server-side; rows whose titles
      // differ across sibling works (e.g. in the language of the case) are
      // merged client-side in rankProvisionMatches (#104).
      return [
        'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
        'PREFIX annot: <http://publications.europa.eu/ontology/annotation#>',
        'PREFIX owl: <http://www.w3.org/2002/07/owl#>',
        'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
        '',
        'SELECT DISTINCT ?celex ?ecli ?title ?date ?resType ?hits WHERE {',
        ...whereLines,
        '}',
        `LIMIT ${CASE_LAW_PROVISION_ROW_LIMIT}`,
      ].join('\n');
    }

    const lines = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT DISTINCT ?work ?celex ?ecli ?title ?date ?resType WHERE {',
      ...whereLines,
      '}',
    ];
    // ORDER BY only for anchored (small) result sets — see method doc.
    if (hasNarrowAnchor) {
      lines.push('ORDER BY DESC(?date)');
    }
    lines.push(`LIMIT ${oversampledLimit}`);

    return lines.join('\n');
  }

  /**
   * Executes a case-law query and returns deduplicated, date-sorted results.
   * Uses the same sortDedupSlice() pipeline as sparqlQuery(): sort date-desc
   * (empty dates last), dedup by CELEX (a work can carry multiple
   * resource-types), slice to the requested limit (the SPARQL LIMIT was
   * oversampled).
   *
   * Case-number fast-path (#97): when `query` is a standalone CJEU case number
   * and no other narrow anchor (celex_id / ecli / related_celex) is given,
   * query its candidate CELEX IDs with VALUES first, falling back to the title
   * scan only when that returns zero rows (e.g. a later number in a joined
   * case, or a pending case with only an INFO_JUDICIAL notice). Errors from the
   * fast-path propagate without falling back.
   *
   * A later number in a joined case can also have its own opinion or order
   * (62005CC0415), while the judgment is filed under the lead case
   * (62005CJ0402). With type=any, direct hits without a judgment therefore
   * trigger a title scan for judgments. If that fails, the direct hits are
   * returned with a `note`.
   */
  async caseLawQuery(params: CaseLawQueryParams): Promise<CaseLawResult> {
    const hasOtherAnchor = Boolean(params.celex_id || params.ecli || params.related_celex);
    const parsedCase = params.query ? parseCaseNumber(params.query) : null;

    let data: CaseLawSparqlResponse | undefined;
    let note: string | undefined;
    if (parsedCase && !hasOtherAnchor) {
      const candidates = caseNumberToCelexCandidates(parsedCase, {
        court: params.court,
        type: params.type,
      });
      if (candidates.length === 0) {
        return { results: [], total: 0 };
      }
      const fastSparql = this.buildCaseLawQuery(params, candidates);
      const fastData = await this.executeSparql<CaseLawSparqlResponse>(fastSparql, 'lookup');
      const direct = fastData.results.bindings;
      if (direct.length > 0) {
        data = fastData;
        if (params.type === 'any' && !direct.some((b) => /^6\d{4}[CTF]J/.test(b.celex.value))) {
          const joined = await this.findJoinedJudgments(params);
          if (joined) data = { results: { bindings: [...direct, ...joined] } };
          else note = JOINED_JUDGMENT_NOTE;
        }
      }
    }

    if (!data) {
      const sparql = this.buildCaseLawQuery(params);
      const kind = params.celex_id || params.ecli ? 'lookup' : 'search';
      data = await this.executeSparql<CaseLawSparqlResponse>(sparql, kind);
    }

    const httpLang = LANGUAGE_ISO_MAP[params.language] ?? DEFAULT_ISO;

    // CONTAINS also finds the number inside a longer one, so check its boundaries.
    const bindings = parsedCase
      ? data.results.bindings.filter((b) =>
          matchesCaseNumber(parsedCase, { celex: b.celex.value, title: b.title.value }),
        )
      : data.results.bindings;

    const entries: CaseLawEntry[] = bindings.map((b) => ({
      celex: b.celex.value,
      ecli: b.ecli?.value ?? '',
      title: b.title.value,
      date: b.date?.value ?? '',
      type: b.resType.value,
      eurlex_url: `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${b.celex.value}`,
    }));

    if (params.provision) {
      const ranked = rankProvisionMatches(entries, bindings);
      // Either cap reached BEFORE date filtering: the match list may be
      // incomplete even if fewer rulings remain inside the date window (#107).
      const truncated =
        ranked.length >= CASE_LAW_PROVISION_WORK_LIMIT ||
        data.results.bindings.length >= CASE_LAW_PROVISION_ROW_LIMIT;
      // Client-side date filtering for provision queries (#107) — see
      // buildCaseLawQuery(). Matches SPARQL xsd:date FILTER semantics: undated
      // rulings are excluded when a date bound is active; bounds are inclusive
      // on the YYYY-MM-DD date prefix (tolerating optional tz suffixes).
      const filtered =
        params.date_from || params.date_to
          ? ranked.filter((r) => {
              const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(r.date);
              if (!dateMatch) return false;
              const day = dateMatch[1];
              if (params.date_from && day < params.date_from) return false;
              if (params.date_to && day > params.date_to) return false;
              return true;
            })
          : ranked;
      const results = filtered.slice(0, params.limit);
      return {
        results,
        total: results.length,
        total_matched: filtered.length,
        truncated,
      };
    }

    const limited = sortDedupSlice(entries, params.limit);
    return { results: limited, total: limited.length, ...(note ? { note } : {}) };
  }

  /**
   * Judgments whose title names the case number, or null if the lookup failed.
   * All attempts share one request timeout, because MCP clients give up after 60s
   * and would then lose the direct hits too.
   */
  private async findJoinedJudgments(
    params: CaseLawQueryParams,
  ): Promise<CaseLawSparqlResponse['results']['bindings'] | null> {
    const sparql = this.buildCaseLawQuery({ ...params, type: 'JUDG' });
    try {
      const data = await runWithSignal(
        withCurrentSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS)),
        () => this.executeSparql<CaseLawSparqlResponse>(sparql),
      );
      return data.results.bindings;
    } catch {
      currentSignal()?.throwIfAborted();
      return null;
    }
  }

  /**
   * Builds the shared WHERE block for the transposition (NIM) queries.
   *
   * Probed 2026-07-05 (NIS2 32022L2555, Data Protection Dir 31995L0046): a
   * national implementing measure links to the directive it transposes via
   * `cdm:measure_national_implementing_implements_resource_legal`. A single NIM
   * *work* can transpose several directives and then carries ONE CELEX per
   * directive (`72022L2555DEU_...`), so anchoring on the implements-relation
   * alone (then reading an arbitrary CELEX) would report the wrong reference.
   * We therefore also constrain `?celex` to this directive's NIM prefix
   * (`7` + the directive body, i.e. the sector-3 CELEX minus its leading sector
   * digit) so each row's CELEX is the one for THIS directive. Both anchors
   * agreed on 285 measures for NIS2 in probing. The country comes from
   * `cdm:measure_national_implementing_implemented_by_country` (an
   * alpha-3 country-authority URI); the title from `cdm:work_title`, which for
   * a NIM exists only in the member state's own language (no `expression_title`).
   *
   * The prefix constraint uses an ANCHORED `REGEX`, not `STRSTARTS` (fixed
   * post-review, mirrors findConsolidatedCelex's anchored REGEX below): a bare
   * prefix match would let a superstring directive body (e.g. body "2555" vs.
   * another directive's body "25551") through, since "72022L25551..." also
   * starts with "72022L2555". Per probe P6 (docs/sdd/r2-task-4-report.md),
   * after the directive body a NIM CELEX always continues with exactly a
   * 3-letter country code and an underscore, so anchoring on
   * `^<body>[A-Z]{3}_` rules out any such superstring. The body may contain
   * the parens CELEX_REGEX allows, so regex metacharacters are escaped first.
   */
  private transpositionWhereLines(params: TranspositionQueryParams): string[] {
    const escapedCelex = escapeSparqlString(params.celex_id);
    // NIM CELEX = 7 + <sector-3 body> + <alpha-3 country> + "_" + <number>.
    // Strip the single leading sector digit to get the body; prefix with 7.
    const nimPrefix = `7${params.celex_id.slice(1)}`;
    const nimCelexRegex = `^${escapeRegexMetachars(nimPrefix)}[A-Z]{3}_`;

    const lines = [
      `    ?dir cdm:resource_legal_id_celex "${escapedCelex}"^^xsd:string .`,
      '    ?nim cdm:measure_national_implementing_implements_resource_legal ?dir .',
      '    ?nim cdm:resource_legal_id_celex ?celex .',
      `    FILTER(REGEX(STR(?celex), "${escapeSparqlString(nimCelexRegex)}"))`,
      '    ?nim cdm:measure_national_implementing_implemented_by_country ?country .',
    ];

    if (params.country) {
      // params.country is a validated COUNTRY_ENUM value, so alpha3 is always
      // defined; guard for any internal (non-schema) caller.
      const alpha3 = MS_ALPHA2_TO_ALPHA3[params.country];
      if (!alpha3) {
        throw new Error(`Unknown member-state code: ${params.country}`);
      }
      lines.push(
        `    FILTER(?country = <http://publications.europa.eu/resource/authority/country/${alpha3}>)`,
      );
    }

    lines.push(
      '    BIND(REPLACE(STR(?country), "^.*/", "") AS ?cc)',
      '    OPTIONAL { ?nim cdm:work_title ?title . }',
      '    OPTIONAL { ?nim cdm:work_date_document ?date . }',
    );

    return lines;
  }

  /**
   * Builds the SPARQL SELECT returning a directive's national implementing
   * measures. The result set is anchored to one directive (bounded, indexed via
   * the implements-relation), so `ORDER BY DESC(?date)` is safe here — unlike
   * the broad title scans in buildSparqlQuery/buildCaseLawQuery.
   */
  buildTranspositionQuery(params: TranspositionQueryParams): string {
    return [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT DISTINCT ?celex ?cc ?title ?date WHERE {',
      ...this.transpositionWhereLines(params),
      '}',
      'ORDER BY DESC(?date)',
      `LIMIT ${params.limit}`,
    ].join('\n');
  }

  /** Builds the COUNT query (full match total, ignoring limit) for total_found. */
  private buildTranspositionCountQuery(params: TranspositionQueryParams): string {
    return [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT (COUNT(DISTINCT ?celex) AS ?n) WHERE {',
      ...this.transpositionWhereLines(params),
      '}',
    ].join('\n');
  }

  /**
   * Fetches the national implementing measures (NIMs) transposing an EU
   * directive. Runs the page query and the total-count query in parallel; the
   * count drives `total_found` so the caller can tell when `results` (capped at
   * `limit`) is a truncated view. Country codes returned by SPARQL are alpha-3
   * authority suffixes, mapped back to friendly 2-letter codes for output
   * (falling back to the raw alpha-3 for non-member-state codes such as "GBR"
   * on pre-Brexit directives).
   *
   * The optional count cannot delay a ready page beyond the time budget.
   * If it fails or contradicts the page, return null for total_found.
   */
  async transpositionQuery(params: TranspositionQueryParams): Promise<TranspositionResult> {
    const page = this.executeSparql<TranspositionSparqlResponse>(
      this.buildTranspositionQuery(params),
      'lookup',
    );
    const [data, countResult] = await Promise.all([
      page,
      runOptionalQuery(page, () =>
        this.executeSparql<CountSparqlResponse>(
          this.buildTranspositionCountQuery(params),
          'lookup',
        ),
      ).catch(() => null),
    ]);

    const httpLang = LANGUAGE_ISO_MAP[params.language] ?? DEFAULT_ISO;

    const entries: TranspositionEntry[] = data.results.bindings.map((b) => {
      const alpha3 = b.cc.value;
      return {
        country: MS_ALPHA3_TO_ALPHA2[alpha3] ?? alpha3,
        title: b.title?.value ?? '',
        date: b.date?.value ?? '',
        celex: b.celex.value,
        eurlex_url: `${EURLEX_BASE}/${httpLang}/TXT/?uri=CELEX:${b.celex.value}`,
      };
    });

    // Defensive dedup/sort (shared with the search/case-law pipeline): a NIM has
    // at most one work_title (verified), so this is normally a no-op, but it
    // guarantees one row per CELEX and a stable date-desc order.
    const results = sortDedupSlice(entries, params.limit);

    // Both queries must agree on the minimum count and on an exhausted page.
    const rows = countResult?.results?.bindings;
    const raw = rows?.length === 1 ? rows[0]?.n?.value : undefined;
    const count = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
    const total_found =
      Number.isSafeInteger(count) &&
      count >= results.length &&
      (entries.length >= params.limit || count === results.length)
        ? count
        : null;

    return {
      celex_id: params.celex_id,
      results,
      returned: results.length,
      total_found,
    };
  }

  /**
   * Builds the SPARQL SELECT that finds the LEGISSUM plain-language summaries of
   * an EU act. Probed 2026-07-05 (GDPR 32016R0679, DSA 32022R2065): summaries link
   * to the act through `cdm:summary_legislation_eu_summarizes_resource_legal` — the
   * property SPECIFIC to LEGISSUM (all 4679 subjects are resource-type LEGIS_SUM,
   * 0 exceptions), unlike the broader `cdm:summary_summarizes_work` (43028 subjects,
   * many non-LEGISSUM). The summary work carries no CELEX of its own, so we select
   * its Cellar URI (?summary) to fetch content from, plus its LEGISSUM id, date and
   * obsolete flag, and its title in the requested language. The set is anchored to
   * one act (bounded — max 54 observed), so ORDER BY is unnecessary; selection of a
   * primary is done client-side (selectPrimarySummary in tools/summary.ts).
   */
  buildSummaryQuery(celexId: string, language: string): string {
    // The Cellar 3-letter code IS the language-authority URI suffix (no mapping).
    const lang = language;
    const escaped = escapeSparqlString(celexId);

    return [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      '',
      'SELECT DISTINCT ?summary ?legissumId ?date ?obsolete ?title WHERE {',
      `  ?act cdm:resource_legal_id_celex "${escaped}"^^xsd:string .`,
      '  ?summary cdm:summary_legislation_eu_summarizes_resource_legal ?act .',
      '  OPTIONAL { ?summary cdm:summary_legislation_eu_id_legissum ?legissumId . }',
      '  OPTIONAL { ?summary cdm:work_date_document ?date . }',
      '  OPTIONAL { ?summary cdm:summary_legislation_eu_obsolete ?obsolete . }',
      '  OPTIONAL {',
      '    ?expr cdm:expression_belongs_to_work ?summary .',
      `    ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${lang}> .`,
      '    ?expr cdm:expression_title ?title .',
      '  }',
      '}',
      `LIMIT ${SUMMARY_LOOKUP_LIMIT}`,
    ].join('\n');
  }

  /**
   * Finds the LEGISSUM summaries of an act (see buildSummaryQuery). Returns one
   * SummaryMeta per summary work; missing optionals become '' and an absent/
   * non-truthy obsolete flag becomes false. An empty list means the act has no
   * LEGISSUM summary — a legitimate result, not an error.
   */
  async findSummaries(celexId: string, language: string): Promise<SummaryMeta[]> {
    const sparql = this.buildSummaryQuery(celexId, language);
    const data = await this.executeSparql<SummarySparqlResponse>(sparql, 'lookup');

    return data.results.bindings.map((b) => ({
      uri: b.summary.value,
      legissum_id: b.legissumId?.value ?? '',
      title: b.title?.value ?? '',
      date: b.date?.value ?? '',
      // Cellar returns the xsd:boolean as "1"/"0" (also tolerate "true").
      obsolete: b.obsolete?.value === '1' || b.obsolete?.value === 'true',
    }));
  }

  /**
   * Fetches a LEGISSUM summary's content by dereferencing its Cellar work URI with
   * the strict xhtml5 content MIME (see CELLAR_SUMMARY_MIME) and an Accept-Language
   * for the requested language variant. Retries on network errors/timeouts/5xx like
   * the other Cellar fetches; a 404/406 means that language variant is unavailable.
   *
   * `summaryUri` is not user input — it comes from findSummaries' SPARQL results —
   * but we still assert it is a publications.europa.eu resource URI as defense in
   * depth before dereferencing it.
   */
  async fetchSummaryDocument(summaryUri: string, language: string): Promise<string> {
    if (!/^https?:\/\/publications\.europa\.eu\/resource\//.test(summaryUri)) {
      throw new Error(`Refusing to fetch a non-Cellar summary URI: ${summaryUri}`);
    }
    const httpLang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;

    return this.withRetry(async () => {
      const response = await fetch(summaryUri, {
        method: 'GET',
        headers: {
          Accept: CELLAR_SUMMARY_MIME,
          'Accept-Language': httpLang,
        },
        redirect: 'follow',
        signal: requestSignal(),
      });

      if (response.status === 404 || response.status === 406) {
        throw new HttpStatusError(
          `Summary content is not available in the requested language (${httpLang}). ` +
            'Try another language, or read the full act with eurlex_fetch.',
          response.status,
        );
      }
      return this.readRendition(response);
    });
  }

  async resolveEurovocLabel(label: string, language: string): Promise<string | null> {
    return (await this.resolveEurovocConcept(label, language))?.uri ?? null;
  }

  async resolveEurovocConcept(input: string, language: string): Promise<EurovocConcept | null> {
    const label = input.trim();
    const uri = eurovocUri(label);
    const key = `${uri ?? label.toLowerCase()}|${language}`;
    const concept = await this.eurovocLabelCache.getOrLoad(key, async () => {
      const lang = LANGUAGE_ISO_MAP[language] ?? DEFAULT_ISO;
      if (!uri) return this.loadEurovocLabel(label, lang);

      const query = [
        'PREFIX skos: <http://www.w3.org/2004/02/skos/core#>',
        'SELECT ?label WHERE {',
        `  <${uri}> skos:prefLabel ?label .`,
        `  FILTER(LANG(?label) = "${lang}")`,
        '} LIMIT 1',
      ].join('\n');
      const data = await this.executeSparql<{
        results: { bindings: { label: SparqlBindingValue }[] };
      }>(query);
      return { uri, label: data.results.bindings[0]?.label.value ?? null, match: 'uri' };
    });
    return concept && { ...concept };
  }

  private async loadEurovocLabel(label: string, lang: string): Promise<EurovocConcept | null> {
    const escaped = escapeSparqlString(label);
    const equality = `LCASE(STR(?label)) = LCASE("${escaped}")`;
    const filter =
      label.length <= 3 ? equality : `CONTAINS(LCASE(STR(?label)), LCASE("${escaped}"))`;

    // Rank labels within each concept before limiting to two distinct URIs.
    // MIN selects an exact spelling (prefix 0) ahead of partial matches (1).
    // For example, 2515 has both "Regionalpolitik" and "regionalpolitik".
    const rankedLabel = `CONCAT(IF(${equality}, "0", "1"), STR(?label))`;

    // Keep the indexed literal lookup first. On a miss, also match differences
    // in capitalization. Never expand short labels like "AI" into "AIDS".
    for (const mode of ['exact', 'local', 'all']) {
      const exact = mode === 'exact';
      const query = [
        'PREFIX skos: <http://www.w3.org/2004/02/skos/core#>',
        exact
          ? 'SELECT DISTINCT ?concept WHERE {'
          : `SELECT ?concept (SUBSTR(MIN(${rankedLabel}), 2) AS ?name) WHERE {`,
        '  ?concept a <http://eurovoc.europa.eu/schema#ThesaurusConcept> .',
        exact
          ? `  ?concept skos:prefLabel "${escaped}"@${lang} .`
          : '  ?concept skos:prefLabel ?label .',
        '  FILTER(STRSTARTS(STR(?concept), "http://eurovoc.europa.eu/"))',
        mode === 'local' ? `  FILTER(LANG(?label) = "${lang}")` : '',
        exact ? '' : `  FILTER(${filter})`,
        '}',
        exact ? '' : 'GROUP BY ?concept',
        exact ? '' : `ORDER BY DESC(MAX(IF(${equality}, 1, 0))) ?concept`,
        'LIMIT 2',
      ]
        .filter(Boolean)
        .join('\n');

      const data = await this.executeSparql<{
        results: { bindings: { concept: SparqlBindingValue; name?: SparqlBindingValue }[] };
      }>(query);
      const [first, second] = data.results.bindings;
      if (!first) continue;

      // Two candidates suffice to detect a tie. A complete label outranks
      // partial matches, but the shortest partial match is not a safe default.
      const name = exact ? label : first.name?.value;
      if (!name) return null;
      const full = name.toLowerCase() === label.toLowerCase();
      if (!full && label.length <= 3) return null;
      if (
        second &&
        (!full || !second.name || second.name.value.toLowerCase() === label.toLowerCase())
      ) {
        return null;
      }
      const match = full ? 'exact' : 'substring';
      return {
        uri: first.concept.value,
        label: name,
        match: mode === 'all' ? `cross_language_${match}` : match,
      };
    }
    return null;
  }

  /**
   * Builds a SPARQL query to find EU legal acts by EuroVoc concept URI.
   * Only accepts a direct EuroVoc URI — label resolution must be done beforehand
   * via resolveEurovocLabel().
   */
  buildEurovocQuery(
    conceptUri: string,
    resourceType: string,
    language: string,
    limit: number,
  ): string {
    const uri = eurovocUri(conceptUri);
    if (!uri) throw new Error('Invalid EuroVoc URI. Resolve the label first.');

    // A work can have several resource types. Bind the requested one, and
    // group by CELEX before LIMIT so duplicate works never consume a slot.
    const typePatterns =
      resourceType === 'any'
        ? [
            '  ?work cdm:work_has_resource-type ?resTypeUri .',
            '  BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?resTypeRaw)',
          ]
        : [
            `  ?work cdm:work_has_resource-type <http://publications.europa.eu/resource/authority/resource-type/${resourceType}> .`,
            `  BIND("${resourceType}" AS ?resTypeRaw)`,
          ];
    return [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      // Virtuoso can leak another CELEX's date into MAX(xsd:date) here (concept
      // 3030). ISO dates sort lexically, so aggregate strings before ORDER BY/LIMIT.
      'SELECT ?celex (SAMPLE(?titleRaw) AS ?title) (MAX(STR(?dateRaw)) AS ?date) (MIN(?resTypeRaw) AS ?resType) WHERE {',
      `  ?work cdm:work_is_about_concept_eurovoc <${uri}> .`,
      ...typePatterns,
      '  ?work cdm:resource_legal_id_celex ?celex .',
      '  ?expr cdm:expression_belongs_to_work ?work .',
      `  ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${language}> .`,
      '  ?expr cdm:expression_title ?titleRaw .',
      '  OPTIONAL { ?work cdm:work_date_document ?dateRaw . }',
      '  FILTER NOT EXISTS { ?work cdm:do_not_index "true"^^xsd:boolean }',
      '}',
      'GROUP BY ?celex',
      'ORDER BY DESC(?date) ?celex',
      `LIMIT ${limit}`,
    ].join('\n');
  }

  /**
   * Executes a EuroVoc concept query against the SPARQL endpoint and returns search results.
   * For label-based concepts, first resolves the label to a URI via a lightweight query.
   */
  async eurovocQuery(
    concept: string,
    resourceType: string,
    language: string,
    limit: number,
  ): Promise<SearchResult[]> {
    const conceptUri = eurovocUri(concept) ?? (await this.resolveEurovocLabel(concept, language));
    if (!conceptUri) return [];

    const sparql = this.buildEurovocQuery(conceptUri, resourceType, language, limit);
    const data = await this.executeSparql<SparqlResponse>(sparql);
    return this.searchResults(data, language, limit);
  }

  /**
   * Resolves a document identifier to its CELEX ID. Exactly one of `celex_id`,
   * `eli`, or `oj_ref` is expected (the calling tool schema enforces the XOR via
   * superRefine before this runs). A `celex_id` is returned as-is with no network
   * call; `eli`/`oj_ref` are looked up against Cellar SPARQL.
   */
  async resolveCelexId(input: {
    celex_id?: string;
    eli?: string;
    oj_ref?: string;
  }): Promise<string> {
    if (input.celex_id !== undefined) return input.celex_id;
    if (input.eli !== undefined) return this.resolveEliToCelex(input.eli);
    if (input.oj_ref !== undefined) return this.resolveOjRefToCelex(input.oj_ref);
    throw new Error('No identifier provided. Give one of: celex_id, eli, or oj_ref.');
  }

  // Canonical ELI and OJ URIs have distinct namespaces. Share only the lookup:
  // a miss must retain each caller's own input in its diagnostic and stay retryable.
  private lookupIdentifier(uri: string, sparql: string): Promise<string | undefined> {
    return this.identifierCache.getOrLoad(uri, async () => {
      const data = await this.executeSparql<{
        results: { bindings: { celex: { value: string } }[] };
      }>(sparql, 'lookup');
      return data.results.bindings[0]?.celex.value;
    });
  }

  /**
   * Resolves an ELI (full URL or short `type/year/number`) to its CELEX ID via
   * SPARQL. ELI is stored as the typed literal `cdm:resource_legal_eli`
   * (xsd:anyURI) — matched directly as a typed literal so Virtuoso uses the
   * index (#108). Probed 2026-07-05: GDPR ELI resolves to 32016R0679, AI Act
   * ELI to 32024R1689.
   *
   * @throws with example ELI formats when the ELI is malformed or unresolvable.
   */
  async resolveEliToCelex(eli: string): Promise<string> {
    const canonical = normalizeEliToCanonicalUri(eli);

    const sparql = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      'SELECT ?celex WHERE {',
      // Exact typed xsd:anyURI literal (50k/50k live sample, 2026-12-10; #108).
      `  ?work cdm:resource_legal_eli "${escapeSparqlString(canonical)}"^^xsd:anyURI .`,
      '  ?work cdm:resource_legal_id_celex ?celex .',
      '}',
      'LIMIT 1',
    ].join('\n');

    const celex = await this.lookupIdentifier(canonical, sparql);
    if (celex === undefined) {
      const lastSegment = canonical.slice(canonical.lastIndexOf('/') + 1);
      if (isEliVersionDate(lastSegment)) {
        throw new Error(
          `Could not resolve ELI "${eli}" (${canonical}) to a CELEX ID: no consolidated version has this ELI ` +
            `(wrong act, or no consolidation of it dated exactly ${lastSegment}). ` +
            'A dated ELI resolves only on the exact date of a consolidated version. For the version that applied on a given date, ' +
            'call eurlex_consolidated with date set to that date; its consolidated_celex works as celex_id in eurlex_fetch and eurlex_structure.',
        );
      }
      throw new Error(
        `Could not resolve ELI "${eli}" (${canonical}) to a CELEX ID: no matching EU act found. ` +
          'Examples: "reg/2016/679" (GDPR), "dir/2022/2555" (NIS2).',
      );
    }
    return celex;
  }

  /**
   * Resolves an OJ reference in the post-2023 scheme (e.g. "OJ:L_202401689") to
   * its CELEX ID via SPARQL. The work is linked to the OJ resource URI through
   * `owl:sameAs` (probed 2026-07-05: L_202401689 -> 32024R1689, unique). The OJ
   * reference alone cannot yield the CELEX arithmetically — its "L" is the OJ
   * series, not the R/L/D act type — so this lookup is mandatory.
   *
   * @throws with an example OJ format when the reference is malformed or unresolvable.
   */
  async resolveOjRefToCelex(ojRef: string): Promise<string> {
    // normalizeOjRefToResourceUri only emits [A-Za-z0-9_] in the id, so the URI is
    // IRI-safe and embeds directly (like the validated URIs in buildEurovocQuery).
    const ojUri = normalizeOjRefToResourceUri(ojRef);

    const sparql = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX owl: <http://www.w3.org/2002/07/owl#>',
      'SELECT ?celex WHERE {',
      `  ?work owl:sameAs <${ojUri}> .`,
      '  ?work cdm:resource_legal_id_celex ?celex .',
      '}',
      'LIMIT 1',
    ].join('\n');

    const celex = await this.lookupIdentifier(ojUri, sparql);
    if (celex === undefined) {
      throw new Error(
        `Could not resolve OJ reference "${ojRef}" (${ojUri}) to a CELEX ID: no matching EU act found. ` +
          'Example: "OJ:L_202401689" (AI Act).',
      );
    }
    return celex;
  }

  /** Maps doc_type (reg/dir/dec) to CELEX type letter (R/L/D) */
  private static readonly DOC_TYPE_CELEX_MAP: Record<string, string> = {
    reg: 'R',
    dir: 'L',
    dec: 'D',
  };

  /**
   * Lists every consolidated CELEX ID of an act via SPARQL, newest first.
   * Consolidated CELEX IDs have prefix 0, e.g. 02024R1689-20240712. The list
   * includes consolidations dated in the future (Cellar publishes them before
   * the amendments apply), so callers must pick by date — see
   * findConsolidatedVersions(). Cached per act; an empty list ("no
   * consolidated version") is cached too.
   */
  async listConsolidatedCelexes(docType: string, year: number, number: number): Promise<string[]> {
    return (await this.consolidatedVersions(docType, year, number)).map(({ celex }) => celex);
  }

  private consolidatedVersions(
    docType: string,
    year: number,
    number: number,
  ): Promise<readonly ConsolidatedVersion[]> {
    return this.consolidatedVersionsCache.getOrLoad(`${docType}/${year}/${number}`, () =>
      this.loadConsolidatedVersions(docType, year, number),
    );
  }

  private async loadConsolidatedVersions(
    docType: string,
    year: number,
    number: number,
  ): Promise<ConsolidatedVersion[]> {
    const typeLetter = CellarClient.DOC_TYPE_CELEX_MAP[docType] ?? 'R';
    const paddedNumber = String(number).padStart(4, '0');
    const baseCelex = `3${year}${typeLetter}${paddedNumber}`;
    const celexBody = `0${year}${typeLetter}${paddedNumber}`;

    // Anchored on the base act, NOT a REGEX over every CELEX literal in Cellar:
    // that full scan was intermittently slow and, on 2026-12-03, timed out on
    // every call (504 / 30s) while anchored queries stayed fast.
    // cdm:act_consolidated_consolidates_resource_legal links each consolidated
    // version to the act it consolidates — and also to the acts that act amends
    // (e.g. AI Act → 02018R1139-…), so the STRSTARTS filter keeps this act's
    // own versions. year/typeLetter/number are Zod-validated numbers/enums
    // (not user-controlled free text), so no escaping is required.
    // The path is transitive (+) because some versions link only to an earlier
    // version, not to the act (live 2026-12-30: 02002R0881-20180827 and three
    // more; 304 versions across Cellar).
    // No LIMIT: the anchor bounds the result (largest history 157 versions), and
    // a cut-off list would pick or report a wrong earliest version.
    const sparql = [
      'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>',
      'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
      // No SELECT DISTINCT (it slowed the old REGEX scan); duplicates are
      // collapsed client-side below.
      `SELECT ?celex ?eli WHERE {`,
      `  ?base cdm:resource_legal_id_celex "${baseCelex}"^^xsd:string .`,
      `  ?cons cdm:act_consolidated_consolidates_resource_legal+ ?base .`,
      `  ?cons cdm:resource_legal_id_celex ?celex .`,
      `  FILTER(STRSTARTS(STR(?celex), "${celexBody}"))`,
      `  OPTIONAL { ?cons cdm:resource_legal_eli ?eli . }`,
      `}`,
      // Invariant: the "-YYYYMMDD" suffix sorts lexicographically, so DESC
      // order is newest consolidation first (a bare body sorts last).
      `ORDER BY DESC(?celex)`,
    ].join('\n');

    const data = await this.executeSparql<{
      results: { bindings: { celex: { value: string }; eli?: { value: string } }[] };
    }>(sparql, 'lookup');
    // STRSTARTS alone would also admit a longer document number (0679 →
    // 06791): keep only the bare body or the body plus a "-YYYYMMDD" date.
    // Dedup and re-sort client-side so the newest-first invariant does not
    // depend on the endpoint honouring ORDER BY.
    const ownVersion = new RegExp(`^${celexBody}(-\\d{8})?$`);
    const eliByCelex = new Map<string, string | null>();
    for (const { celex, eli } of data.results.bindings) {
      if (!ownVersion.test(celex.value)) continue;
      eliByCelex.set(celex.value, eliByCelex.get(celex.value) ?? eli?.value ?? null);
    }
    return [...eliByCelex]
      .map(([celex, eli]) => ({ celex, eli }))
      .sort((a, b) => (a.celex < b.celex ? 1 : a.celex > b.celex ? -1 : 0));
  }

  /**
   * Splits an act's consolidations into the one that applies on the as-of
   * date and the next one dated after it (issues #85, #86).
   *
   * The date of a consolidated version is the date from which the latest
   * amendment it includes applies (EUR-Lex "start date"), so the newest
   * version dated on or before a day is the one that applied on that day.
   *
   * - `asOf`: the date used, "YYYY-MM-DD" — the `asOfDate` argument, or today
   *   in Brussels (see CONSOLIDATION_TIME_ZONE) when it is omitted.
   * - `current`: the newest consolidation dated on or before `asOf`, or `null`
   *   when there is none (every consolidation is dated later). Without an
   *   `asOfDate` an undated bare CELEX counts as current; with one it is never
   *   picked, because its date is unknown.
   * - `upcoming`: the earliest consolidation dated after `asOf`, or `null`.
   *
   * Every as-of date is served from the same cached version list.
   */
  async findConsolidatedVersions(
    docType: string,
    year: number,
    number: number,
    asOfDate?: string,
  ): Promise<{ current: string | null; upcoming: string | null; asOf: string }> {
    const all = await this.listConsolidatedCelexes(docType, year, number);
    const asOfStamp =
      asOfDate !== undefined ? asOfDate.replace(/-/g, '') : consolidationDateStamp(this.now());
    const asOf = stampToIsoDate(asOfStamp);

    let upcoming: string | null = null;
    for (const celex of all) {
      const stamp = consolidatedCelexStamp(celex);
      if (stamp === null) {
        // Undated bare CELEX: sorts last, so it is only reached when no dated
        // version qualifies. Its date is unknown, so it cannot answer an
        // explicit as-of date.
        if (asOfDate !== undefined) continue;
        return { current: celex, upcoming, asOf };
      }
      if (stamp > asOfStamp) {
        // Newest-first order: the last later one seen is the earliest.
        upcoming = celex;
        continue;
      }
      return { current: celex, upcoming, asOf };
    }
    return { current: null, upcoming, asOf };
  }

  /**
   * Finds the consolidated CELEX ID that applies today, or `null`. Thin wrapper
   * over findConsolidatedVersions() for callers that need only that one.
   */
  async findConsolidatedCelex(
    docType: string,
    year: number,
    number: number,
  ): Promise<string | null> {
    return (await this.findConsolidatedVersions(docType, year, number)).current;
  }

  /**
   * Fetches the consolidated version of an EU legal act that applies on
   * `asOfDate` ("YYYY-MM-DD"), or today when it is omitted.
   * Step 1: Find the consolidated CELEX ID dated on or before that date via
   *         SPARQL (cached list); the earliest later one (if any) is returned
   *         alongside.
   * Step 2: Fetch document from Cellar REST (same endpoint as fetchDocument).
   */
  async fetchConsolidated(
    docType: string,
    year: number,
    number: number,
    language: string,
    asOfDate?: string,
    format: 'plain' | 'xhtml' = 'xhtml',
  ): Promise<{
    content: string;
    eliUrl: string | null;
    consolidatedCelex: string;
    upcomingConsolidatedCelex: string | null;
    asOf: string;
  }> {
    // Step 1: Find the consolidated CELEX ID that applies on the as-of date
    const {
      current: consolidatedCelex,
      upcoming: upcomingConsolidatedCelex,
      asOf,
    } = await this.findConsolidatedVersions(docType, year, number, asOfDate);

    if (!consolidatedCelex) {
      const upcomingStamp = upcomingConsolidatedCelex
        ? consolidatedCelexStamp(upcomingConsolidatedCelex)
        : null;
      if (upcomingConsolidatedCelex && upcomingStamp && asOfDate !== undefined) {
        throw new Error(
          `No consolidated version of ${docType}/${year}/${number} is dated on or before ${asOf}: the earliest consolidation (${upcomingConsolidatedCelex}) is dated ${stampToIsoDate(upcomingStamp)}. ` +
            'EUR-Lex may not hold consolidations for earlier periods. Use eurlex_fetch with the CELEX ID for the original OJ version.',
        );
      }
      if (asOfDate !== undefined) {
        const undated = (await this.listConsolidatedCelexes(docType, year, number)).find(
          (celex) => consolidatedCelexStamp(celex) === null,
        );
        if (undated) {
          throw new Error(
            `The only consolidated version of ${docType}/${year}/${number} (${undated}) is undated, so it cannot be matched to ${asOf}. ` +
              'Call eurlex_consolidated without date to read it, or eurlex_fetch with the CELEX ID for the original OJ version.',
          );
        }
      }
      if (upcomingConsolidatedCelex && upcomingStamp) {
        throw new Error(
          `No consolidated version of ${docType}/${year}/${number} applies yet: the earliest consolidation (${upcomingConsolidatedCelex}) is dated ${stampToIsoDate(upcomingStamp)}, which is in the future. ` +
            'Use eurlex_fetch with the CELEX ID for the original OJ version.',
        );
      }
      throw new Error(
        `No consolidated version available for ${docType}/${year}/${number}. ` +
          'Use eurlex_fetch with the CELEX ID for the original OJ version.',
      );
    }

    // Step 2: Fetch from Cellar REST via the shared helper (same as fetchDocument)
    const { content } = await this.fetchCellarDocument(consolidatedCelex, language, format, {
      notFoundError:
        `No consolidated version available for ${docType}/${year}/${number} (${consolidatedCelex} could not be retrieved). ` +
        'Use eurlex_fetch with the CELEX ID for the original OJ version.',
      notAcceptableError: `Consolidated document ${consolidatedCelex} is not available in XHTML format. Older documents may only exist as PDF on EUR-Lex.`,
    });

    // The ELI type cannot be derived from the CELEX: "R" covers reg, reg_impl
    // and reg_del. Return the stored ELI, or null rather than a guess.
    const versions = await this.consolidatedVersions(docType, year, number);
    const eliUrl = versions.find(({ celex }) => celex === consolidatedCelex)?.eli ?? null;
    return { content, eliUrl, consolidatedCelex, upcomingConsolidatedCelex, asOf };
  }
}

/**
 * All tool handlers share one client per process, including its caches and in-flight loads.
 */
export const sharedCellarClient = new CellarClient();

/**
 * Aggregates provision-filter rows (one per ruling x resource type x title, each
 * carrying the ruling's `hits`) into one entry per ruling and ranks them (#89). Relevance: "subject" when the
 * ruling is tagged as interpreting the provision or cites it in paragraph 1 —
 * where the Court states what the case concerns ("This request ... concerns the
 * interpretation of ..."); "discussed" when cited in two or more paragraphs;
 * else "mentioned". The paragraph-1 signal is a heuristic, spot-checked live on
 * 2026-12-04 (C-200/23 cites GDPR Art. 17 in para. 1 without an interprets tag;
 * C-416/23 cites it once, in para. 45, and is about Art. 57). Sorted by
 * relevance, then number of citing paragraphs, then date (newest first).
 * `entries` and `bindings` are index-aligned.
 */
function rankProvisionMatches(
  entries: CaseLawEntry[],
  bindings: CaseLawSparqlResponse['results']['bindings'],
): CaseLawEntry[] {
  const byCelex = new Map<
    string,
    { entry: CaseLawEntry; relations: Set<string>; provisions: Set<string>; paras: Set<number> }
  >();

  entries.forEach((entry, i) => {
    const b = bindings[i];
    let agg = byCelex.get(entry.celex);
    if (!agg) {
      agg = { entry, relations: new Set(), provisions: new Set(), paras: new Set() };
      byCelex.set(entry.celex, agg);
    } else {
      // Sibling works for the same CELEX can carry slightly different titles in
      // the language of the case (one with the referring-court clause, one
      // without), or omit/vary optional metadata such as date/ecli. Without
      // ORDER BY, merge deterministically and order-independently: prefer the
      // fuller (longer) title (breaking equal-length ties lexicographically,
      // #104), and for date/ecli prefer any non-empty value, breaking ties by
      // earliest date / lexicographically smallest ECLI (#107).
      const pickTitle =
        entry.title.length > agg.entry.title.length ||
        (entry.title.length === agg.entry.title.length && entry.title < agg.entry.title);
      const pickDate = entry.date !== '' && (agg.entry.date === '' || entry.date < agg.entry.date);
      const pickEcli = entry.ecli !== '' && (agg.entry.ecli === '' || entry.ecli < agg.entry.ecli);
      if (pickTitle || pickDate || pickEcli) {
        agg.entry = {
          ...agg.entry,
          ...(pickTitle ? { title: entry.title } : {}),
          ...(pickDate ? { date: entry.date } : {}),
          ...(pickEcli ? { ecli: entry.ecli } : {}),
        };
      }
    }
    for (const hit of (b.hits?.value ?? '').split(';')) {
      const [how, prov, paras] = hit.split('|');
      if (!how || !prov) continue;
      agg.relations.add(how);
      agg.provisions.add(prov);
      for (const n of parseCitingParagraphs(paras ?? '')) agg.paras.add(n);
    }
  });

  const ranked: (CaseLawEntry & { provision_match: ProvisionMatch })[] = [...byCelex.values()].map(
    ({ entry, relations, provisions, paras }) => {
      const citing = [...paras].sort((a, b) => a - b);
      const relevance: ProvisionMatch['relevance'] =
        relations.has('interprets') || paras.has(1)
          ? 'subject'
          : citing.length >= 2
            ? 'discussed'
            : 'mentioned';
      return {
        ...entry,
        provision_match: {
          relevance,
          relations: (['interprets', 'cites'] as const).filter((r) => relations.has(r)),
          provisions: [...provisions].sort(),
          citing_paragraphs: citing,
        },
      };
    },
  );

  return ranked.sort((a, b) => {
    const ma = a.provision_match;
    const mb = b.provision_match;
    const byRank = PROVISION_RELEVANCE_RANK[ma.relevance] - PROVISION_RELEVANCE_RANK[mb.relevance];
    if (byRank !== 0) return byRank;
    const byParas = mb.citing_paragraphs.length - ma.citing_paragraphs.length;
    if (byParas !== 0) return byParas;
    if (a.date === b.date) return 0;
    if (a.date === '') return 1;
    if (b.date === '') return -1;
    return a.date < b.date ? 1 : -1;
  });
}
