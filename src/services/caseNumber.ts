/**
 * Pure (network-free) CJEU case-number parser and CELEX candidate builder (#97).
 *
 * A CJEU case number determines its sector-6 CELEX identifier(s):
 *   - C-131/12  → 62012CJ0131 (judgment), 62012CO0131 (order), 62012CC0131 (AG opinion),
 *                 62012CP0131 (AG view in PPU cases, resource-type VIEW_AG)
 *   - T-548/25  → 62025TJ0548 (judgment), 62025TO0548 (order), 62025TC0548 (AG opinion, since 2024)
 *   - F-1/11    → 62011FJ0001 (judgment), 62011FO0001 (order) — Civil Service Tribunal (2005–2016)
 *   - 26/62     → 61962CJ0026 / CO / CC / CP (pre-1989 unprefixed Court of Justice cases)
 *
 * Multi-document cases (e.g. T-201/04 with orders 62004TO0201, 62004TO0201(02),
 * 62004TO0201(03)) carry parenthesised sequence suffixes on the CELEX ID, so each
 * judgment/order/opinion code also expands to its `(01)`–`(05)` variants.
 *
 * Procedural notices (`CN` / `TN`, resource-type `INFO_JUDICIAL`) are intentionally
 * omitted from the candidate list: a second number in a joined case (e.g. C-594/12
 * in Digital Rights Ireland, joined with C-293/12) carries a `62012CN0594` notice
 * but no `CJ` work of its own. Including `CN` would match that notice and suppress
 * the title-scan fallback that finds the joined judgment (`62012CJ0293`).
 */

/** Court prefix letter in CJEU case numbers and sector-6 CELEX IDs. */
export type CaseCourtCode = 'C' | 'T' | 'F';

export interface ParsedCaseNumber {
  court: CaseCourtCode;
  /** Four-digit case year, e.g. 2012 or 1962. */
  year: number;
  /** Positive case sequence number (1–9999). */
  number: number;
}

/**
 * First year of the Court of Justice (established 1952). Used as the century
 * pivot for two-digit years (`52`–`99` → 1952–1999, `00`–`51` → 2000–2051) and
 * the lower bound of unprefixed pre-1989 case numbers.
 */
const COURT_FOUNDED_YEAR = 1952;
const COURT_FOUNDED_YY = 52;
const PRE_PREFIX_LAST_YY = 89;
const MAX_CASE_YEAR = 2099;

/**
 * Parenthesised CELEX suffixes emitted for multi-order / multi-ruling cases
 * (e.g. `62004TO0201(02)`, `62004TO0201(03)` for T-201/04).
 */
const MULTI_DOCUMENT_SUFFIXES = ['(01)', '(02)', '(03)', '(04)', '(05)'] as const;

/**
 * Optional leading word prefix commonly copied from citations ("Case C-131/12",
 * "Rechtssache C-131/12", "Rs. C-131/12", "Affaire C-131/12", "Aff. 26/62").
 */
const CASE_WORD_PREFIX_RE = /^(?:case|rechtssache|rs\.?|affaire|aff\.?)\s+/i;

/**
 * Prefixed case number: C-131/12, T-548/25, F-1/11, optional 4-digit year
 * (C-131/2012), any common hyphen/en-dash character (with optional spaces) or
 * whitespace separator ("C 131/12"), and optional P (appeal) or PPU (urgent
 * preliminary ruling) suffix — both identify the case as a whole. Ancillary
 * suffixes (R, DEP, INT, REV, AJ, P(R)) are deliberately NOT matched so they
 * fall back to title search rather than matching the main-proceedings judgment.
 */
const PREFIXED_CASE_RE =
  /^([CTF])(?:\s*[-\u2010\u2011\u2013]\s*|\s+)(\d{1,4})\/(\d{2}|\d{4})(?:\s*(?:P|PPU))?$/i;

/**
 * Pre-1989 unprefixed case number, e.g. "26/62" (Van Gend en Loos) or "6/64"
 * (Costa v ENEL). Note: in this case-law tool, bare pre-1989 forms like "17/62"
 * are treated as case numbers rather than old legislation (use `related_celex`
 * to look up rulings on a legislative act).
 */
const PRE_1989_CASE_RE = /^(\d{1,4})\/(\d{2})$/;

/**
 * Maps each court code to its sector-6 CELEX document-type codes per
 * `eurlex_case_law` procedure type. Order defines candidate ordering for `type='any'`.
 */
const COURT_DOC_CODES: Record<
  CaseCourtCode,
  Partial<Record<'JUDG' | 'ORDER' | 'OPIN_AG', string>>
> = {
  C: { JUDG: 'CJ', ORDER: 'CO', OPIN_AG: 'CC' },
  T: { JUDG: 'TJ', ORDER: 'TO', OPIN_AG: 'TC' },
  // The Civil Service Tribunal had no Advocate General.
  F: { JUDG: 'FJ', ORDER: 'FO' },
};

/**
 * Additional substantive document codes included only when `type === 'any'`.
 * `CP` is an Advocate General's "View" (`VIEW_AG`), used in PPU proceedings
 * (e.g. `62015CP0601` for C-601/15 PPU).
 */
const EXTRA_ANY_TYPE_CODES: Partial<Record<CaseCourtCode, readonly string[]>> = {
  C: ['CP'],
};

/** Maps a CaseCourtCode to the `eurlex_case_law` `court` filter value, or null for CST (`F`). */
const COURT_FILTER_FOR_PREFIX: Record<CaseCourtCode, string | null> = {
  C: 'COURT_JUSTICE',
  T: 'GENERAL_COURT',
  F: null,
};

/**
 * Parses a standalone CJEU case number into court, 4-digit year, and sequence
 * number. Returns null for party names, mixed text, legislative numbers like
 * "95/46" or "2016/679", ancillary-procedure suffixes like "T-201/04 R", or
 * out-of-range numbers/years.
 */
export function parseCaseNumber(input: string): ParsedCaseNumber | null {
  const trimmed = input.trim().replace(CASE_WORD_PREFIX_RE, '');
  if (trimmed === '') return null;

  const prefixed = PREFIXED_CASE_RE.exec(trimmed);
  if (prefixed) {
    const court = prefixed[1].toUpperCase() as CaseCourtCode;
    const number = Number(prefixed[2]);
    if (number < 1) return null;

    const rawYear = prefixed[3];
    const year =
      rawYear.length === 2
        ? Number(rawYear) >= COURT_FOUNDED_YY
          ? 1900 + Number(rawYear)
          : 2000 + Number(rawYear)
        : Number(rawYear);
    if (year < COURT_FOUNDED_YEAR || year > MAX_CASE_YEAR) return null;

    return { court, year, number };
  }

  const pre1989 = PRE_1989_CASE_RE.exec(trimmed);
  if (pre1989) {
    const number = Number(pre1989[1]);
    const yy = Number(pre1989[2]);
    if (number < 1 || yy < COURT_FOUNDED_YY || yy > PRE_PREFIX_LAST_YY) return null;
    return { court: 'C', year: 1900 + yy, number };
  }

  return null;
}

/**
 * A joined case can lack its own judgment CELEX. Search its title using the
 * usual short number even when the citation includes a localized prefix,
 * spacing or a four-digit year. Leave free text and ancillary suffixes alone.
 */
export function caseNumberTitleQuery(input: string): string {
  const parsed = parseCaseNumber(input);
  if (!parsed) return input;
  const citation = input.trim().replace(CASE_WORD_PREFIX_RE, '');
  const prefix = PRE_1989_CASE_RE.test(citation) ? '' : `${parsed.court}-`;
  const suffix = /(?:PPU|P)$/i.exec(citation)?.[0];
  const year = String(parsed.year).slice(-2);
  return `${prefix}${parsed.number}/${year}${suffix ? ' ' + suffix.toUpperCase() : ''}`;
}

/** Until 1989, titles name cases without a court prefix and often as "6-64" instead of "6/64". */
function hasUnprefixedTitle(parsed: ParsedCaseNumber): boolean {
  return parsed.court === 'C' && parsed.year <= 1900 + PRE_PREFIX_LAST_YY;
}

/** Title spellings to search for, before hyphen variants. Free text is returned unchanged. */
export function caseNumberTitleQueries(input: string): string[] {
  const query = caseNumberTitleQuery(input);
  const parsed = parseCaseNumber(input);
  if (!parsed || !hasUnprefixedTitle(parsed)) return [query];
  const year = String(parsed.year).slice(-2);
  return [...new Set([query, `${parsed.number}/${year}`, `${parsed.number}-${year}`])];
}

/** SPARQL-safe pattern for every sector-6 CELEX of the case, whatever its document type. */
export function caseNumberCelexPattern(parsed: ParsedCaseNumber): string {
  return `^6${parsed.year}${parsed.court}[A-Z]${String(parsed.number).padStart(4, '0')}`;
}

/**
 * True if a ruling belongs to the case, by its CELEX or by its title (joined
 * cases). The title must hold the whole number: "26-64" is not case 6/64.
 */
export function matchesCaseNumber(
  parsed: ParsedCaseNumber,
  ruling: { celex: string; title: string },
): boolean {
  if (new RegExp(caseNumberCelexPattern(parsed)).test(ruling.celex)) return true;
  const hyphen = '[-\u2010\u2011\u2013]';
  const year = String(parsed.year).slice(-2);
  const number = hasUnprefixedTitle(parsed)
    ? `(?<!\\d)(?<![TF]${hyphen})${parsed.number}(?:/|${hyphen})${year}`
    : `(?<![A-Za-z0-9])${parsed.court}${hyphen}${parsed.number}/${year}`;
  return new RegExp(`${number}(?!\\d)`, 'i').test(ruling.title);
}

/**
 * Expands a parsed CJEU case number into the candidate sector-6 CELEX IDs that
 * match the requested `court` and `type` filters (including `(01)`–`(05)`
 * multi-document variants, plus `CP` AG views for `C` cases under `type='any'`).
 * Returns an empty array when the filter contradicts the case prefix (e.g.
 * `C-131/12` with `GENERAL_COURT`, or `F-1/11` with `OPIN_AG`).
 */
export function caseNumberToCelexCandidates(
  parsed: ParsedCaseNumber,
  options: { court: string; type: string },
): string[] {
  const expectedCourt = COURT_FILTER_FOR_PREFIX[parsed.court];
  if (options.court !== 'any' && options.court !== expectedCourt) {
    return [];
  }

  const codes = COURT_DOC_CODES[parsed.court];
  let primaryCodes: string[];
  if (options.type === 'any') {
    primaryCodes = Object.values(codes);
  } else {
    const single = codes[options.type as 'JUDG' | 'ORDER' | 'OPIN_AG'];
    primaryCodes = single ? [single] : [];
  }

  const paddedNumber = String(parsed.number).padStart(4, '0');
  const candidates: string[] = [];

  for (const docCode of primaryCodes) {
    const base = `6${parsed.year}${docCode}${paddedNumber}`;
    candidates.push(base);
    for (const suffix of MULTI_DOCUMENT_SUFFIXES) {
      candidates.push(`${base}${suffix}`);
    }
  }

  if (options.type === 'any') {
    for (const extraCode of EXTRA_ANY_TYPE_CODES[parsed.court] ?? []) {
      candidates.push(`6${parsed.year}${extraCode}${paddedNumber}`);
    }
  }

  return candidates;
}
