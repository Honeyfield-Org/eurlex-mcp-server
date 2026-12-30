/**
 * Pure (network-free) helpers for the `provision` filter of eurlex_case_law (#89).
 *
 * Cellar tags the links between a ruling and the act it interprets or cites with
 * the provision concerned, as `owl:Axiom` annotations on the relation:
 * `annot:reference_to_modified_location` on `cdm:case-law_interpretes_resource_legal`
 * and `annot:fragment_cited_target` on `cdm:work_cites_work` (which also carries
 * `annot:fragment_citing_source`, the ruling's citing paragraphs, e.g. "N 1 26 34 - 36").
 *
 * Provision codes, probed live on the GDPR (32016R0679) on 2026-12-04:
 *   A17          Article 17 (single-digit articles are zero-padded: A06)
 *   A17P1        Article 17(1)
 *   A04PT7       Article 4(7) — numbered points ("PT") stand where paragraphs would
 *   A17P1LB      Article 17(1)(b) — sometimes "PT" instead of "L": A06P1PTB
 *   A06P1L1LF    Article 6(1), first subparagraph, point (f)
 *   A07LF        Article 7(f) — a point directly under the article (Directive 95/46)
 *   A45P1SNT2    Article 45(1), second sentence
 *   C39          Recital 39
 * Inserted articles carry a Latin suffix: 3a = A03BIS, 3b = A03TER (#89).
 *
 * The user-facing input ("17(1)(b)", "Art. 3a", "recital 39", or a raw code) is
 * parsed into a ParsedProvision, which is turned into an anchored regular
 * expression. The regex only ever contains digits, A–Z and fixed punctuation
 * built here, so no user text reaches the SPARQL query.
 */

/** Latin suffixes of inserted articles, indexed by the letter's position (a = BIS). */
const LATIN_SUFFIXES = [
  'BIS',
  'TER',
  'QUATER',
  'QUINQUIES',
  'SEXIES',
  'SEPTIES',
  'OCTIES',
  'NONIES',
  'DECIES',
] as const;

export type ParsedProvision =
  | {
      kind: 'article';
      article: number;
      /** Latin suffix of an inserted article ("BIS" for 3a), or undefined. */
      suffix?: string;
      paragraph?: number;
      /** Subparagraph of a raw code (A06P1L2LF = 2). Human input leaves it open. */
      subparagraph?: number;
      /** Point letter, uppercase ("B" for point (b)); directly under the article when no paragraph. */
      point?: string;
    }
  | { kind: 'recital'; recital: number }
  /** Any other Cellar code ("A45P1SNT2", "C14SNT2"), matched as an exact prefix. */
  | { kind: 'code'; code: string };

// A subparagraph code (L1) is only taken as part of a point (A06P1L1LF); a code
// that ends in one (A17L1) falls through to the exact-code form below.
const RAW_ARTICLE_RE = new RegExp(
  `^A0*(\\d{1,3})(${LATIN_SUFFIXES.join('|')})?(?:(?:PT|P)0*(\\d{1,3}))?(?:(?:L0*(\\d{1,2}))?(?:PT|L)([A-Z]))?$`,
);
const RAW_RECITAL_RE = /^C0*(\d{1,3})$/;
// Codes the tool itself returns in provision_match.provisions, e.g. A45P1SNT2.
const RAW_CODE_RE = /^[AC]\d[A-Z0-9]{0,30}$/;
const HUMAN_ARTICLE_RE = /^(\d{1,3})([A-I])?(?:\((\d{1,3})\))?(?:\(([A-Z])\))?$/;
const HUMAN_RECITAL_RE = /^(?:RECITAL|REC|ERWÄGUNGSGRUND|EWG)\.?(\d{1,3})$/;
// Only the prefix may carry a dot ("Art."): "17.1" must not become Article 171.
const ARTICLE_PREFIX_RE = /^(?:ARTICLE|ARTIKEL|ART)\.?/;

/**
 * Parses a provision reference. Accepts "17", "17(1)", "17(1)(b)", "7(f)", "3a", an
 * optional "Art."/"Article"/"Artikel" prefix, "recital 39", and Cellar's own
 * codes ("A17P1LB", "A03BIS", "C39", "A45P1SNT2"). Case and whitespace are
 * ignored. Returns null for anything else, including deeper levels such as
 * "(1)(b)(ii)" and dotted numbering such as "17.1".
 */
export function parseProvision(input: string): ParsedProvision | null {
  const s = input.toUpperCase().replace(/\s/g, '');
  if (s === '' || s.length > 40) return null;

  const rawRecital = RAW_RECITAL_RE.exec(s);
  if (rawRecital) return { kind: 'recital', recital: Number(rawRecital[1]) };

  const rawArticle = RAW_ARTICLE_RE.exec(s);
  if (rawArticle) {
    return {
      kind: 'article',
      article: Number(rawArticle[1]),
      suffix: rawArticle[2],
      paragraph: rawArticle[3] === undefined ? undefined : Number(rawArticle[3]),
      ...(rawArticle[4] === undefined ? {} : { subparagraph: Number(rawArticle[4]) }),
      point: rawArticle[5],
    };
  }

  if (RAW_CODE_RE.test(s)) return { kind: 'code', code: s };

  const humanRecital = HUMAN_RECITAL_RE.exec(s);
  if (humanRecital) return { kind: 'recital', recital: Number(humanRecital[1]) };

  const human = HUMAN_ARTICLE_RE.exec(s.replace(ARTICLE_PREFIX_RE, ''));
  if (human) {
    return {
      kind: 'article',
      article: Number(human[1]),
      suffix: human[2] === undefined ? undefined : LATIN_SUFFIXES[human[2].charCodeAt(0) - 65],
      paragraph: human[3] === undefined ? undefined : Number(human[3]),
      point: human[4],
    };
  }
  return null;
}

/**
 * Anchored regex matching the provision's Cellar code and every code below it,
 * but no sibling: Article 17 matches A17, A17P1 and A17P1LB, but not A170 or
 * A17BIS; Article 17(1) does not match A17P10.
 */
export function provisionRegex(p: ParsedProvision): string {
  if (p.kind === 'recital') return `^C0*${p.recital}([^0-9]|$)`;
  if (p.kind === 'code') {
    return /\d$/.test(p.code) ? `^${p.code}([^0-9]|$)` : `^${p.code}([^A-Z]|L[0-9]|PT|SNT|$)`;
  }

  const article = `^A0*${p.article}${p.suffix ?? ''}`;
  if (p.paragraph === undefined && p.point === undefined) return `${article}(P|L|SNT|$)`;

  // A subparagraph (L1) or sentence (SNT1) code may sit before the point:
  // A06P1L1LF, A06P3SNT1LB. A code that names its subparagraph must keep it.
  const between =
    p.subparagraph === undefined ? '((SNT|L)[0-9]+)*' : `L0*${p.subparagraph}(SNT[0-9]+)*`;
  const point = `${between}(PT|L)${p.point}([^A-Z]|L[0-9]|PT|SNT|$)`;
  if (p.paragraph === undefined) return `${article}${point}`;

  const paragraph = `${article}(PT|P)0*${p.paragraph}`;
  if (p.point === undefined) return `${paragraph}([^0-9]|$)`;
  return `${paragraph}${point}`;
}

/** Human-readable label of a parsed provision, e.g. "Article 17(1)(b)". */
export function provisionLabel(p: ParsedProvision): string {
  if (p.kind === 'recital') return `Recital ${p.recital}`;
  if (p.kind === 'code') return `provision ${p.code}`;
  const suffix = p.suffix
    ? String.fromCharCode(97 + LATIN_SUFFIXES.indexOf(p.suffix as (typeof LATIN_SUFFIXES)[number]))
    : '';
  const paragraph = p.paragraph === undefined ? '' : `(${p.paragraph})`;
  const point = p.point === undefined ? '' : `(${p.point.toLowerCase()})`;
  const separator = p.subparagraph === undefined ? '' : `, subparagraph ${p.subparagraph}, point `;
  return `Article ${p.article}${suffix}${paragraph}${separator}${point}`;
}

/** Upper bound for one "a - b" range, guarding against malformed annotations. */
const MAX_RANGE_SPAN = 500;

/**
 * Parses an `annot:fragment_citing_source` value ("N 1 26 34 - 36 49") into the
 * cited paragraph numbers ([1, 26, 34, 35, 36, 49]). Unknown tokens are ignored.
 */
export function parseCitingParagraphs(value: string): number[] {
  const tokens = value.trim().split(/\s+/);
  if (tokens[0] === 'N') tokens.shift();

  const out: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '-' && out.length > 0 && i + 1 < tokens.length) {
      const from = out[out.length - 1];
      const to = Number(tokens[i + 1]);
      if (Number.isInteger(to) && to > from && to - from <= MAX_RANGE_SPAN) {
        for (let n = from + 1; n <= to; n++) out.push(n);
      }
      i++; // the range end is consumed either way
      continue;
    }
    if (/^\d+$/.test(token)) out.push(Number(token));
  }
  return out;
}
