import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { decodeHTMLStrict } from 'entities';

// A single line of legacy HTML can hold a whole directive (#112). Keep block
// boundaries without splitting inline markup inside a name or an article label.
const BLOCK_TAG = /^<\/?(?:p|div|hr|h[1-6]|li|dt|dd|tr|th|td|table|section|article)(?=[\s/>])/i;

/** Tag-stripping passes applied by {@link stripTags}. End tags match through
 * `\b[^>]*>` — a browser treats `</script` (or `</style`) followed by
 * whitespace/attributes/junk up to the next `>` as the closing tag (e.g.
 * `</script\t\n bar>`), which a plain `<\/script>` literal misses. */
const TAG_STRIPPERS: RegExp[] = [
  /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi,
  /<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi,
];

/**
 * Strips tags until a pass changes nothing, so a tag split by another tag
 * (`<scr<script>ipt>` → one pass removes the inner `<script>`, leaving
 * `<scr...ipt>` behind) cannot survive stripHtml (CodeQL
 * js/incomplete-multi-character-sanitization).
 */
function stripTags(html: string): string {
  // Reserve CR for block boundaries so source newlines remain distinguishable.
  const source = html.replace(/\r\n?/g, '\n');
  let text = source;
  for (;;) {
    const before = text;
    for (const re of TAG_STRIPPERS) text = text.replace(re, '');
    text = text.replace(/<[^>]*>/g, (tag) => {
      // Protect explicit breaks and legacy paragraph numbers (<dt>) from
      // folding. The block cleanup below drops the CR but keeps the LF.
      if (/^<(?:br|dt)(?=[\s/>])/i.test(tag)) return '\r\n';
      return BLOCK_TAG.test(tag) ? '\r' : '';
    });
    if (text === before) break;
  }
  // Fold source wraps only between text on both sides, after inline tags
  // are gone. Keep unmarked plain text and the blank lines around judgment
  // numbers at block boundaries intact (#123).
  if (text !== source) text = text.replace(/(\S)[ \t]*\n[ \t\n]*(?=\S)/g, '$1 ');

  // Adjacent blocks need just one break, and none at an existing line edge.
  // Multiline anchors also treat CR as a line edge, so collapse adjacent CRs first.
  return text
    .replace(/^[ \t]+(?=\r)/gm, '')
    .replace(/\r[ \t\r]*/g, '\r')
    .replace(/^\r|\r$/gm, '')
    .replace(/\r/g, '\n');
}

/**
 * Converts HTML/XHTML into compact plain text: strips tags, decodes HTML
 * entities, collapses runs of horizontal whitespace, trims trailing
 * whitespace per line, and collapses 3+ consecutive newlines to 2.
 *
 * Live finding: EUR-Lex table-layout markup (e.g. GDPR) renders as long runs
 * of blank lines once tags are removed — collapsing those is the single
 * biggest token saving for `plain` format output.
 */
export function stripHtml(content: string): string {
  // Decode once, after stripping, so &amp;lt; remains literal &lt; (#113).
  return decodeHTMLStrict(stripTags(content))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
}

/**
 * Sorts rows by date descending (empty/missing dates last), deduplicates by
 * `celex` (a work can carry multiple resource-types, so the same CELEX may
 * appear more than once), then slices to `limit`.
 *
 * Shared by CellarClient.sparqlQuery() and CellarClient.caseLawQuery(): both
 * oversample the SPARQL `LIMIT` to allow this client-side dedup. sparqlQuery
 * avoids `ORDER BY` entirely; caseLawQuery adds it only for anchored queries
 * (see buildSparqlQuery / buildCaseLawQuery for why — `ORDER BY DESC(?date)`
 * forces Virtuoso to materialize the full result set before applying LIMIT,
 * which times out for broad queries). The client-side sort is still needed to
 * handle dedup correctly across the oversampled result set.
 *
 * ISO date strings sort lexicographically = chronologically. Array.sort is
 * stable, so equal-date rows (including same-CELEX duplicates) keep their
 * original order — dedup then keeps the first (newest, or original-order for
 * ties) occurrence per CELEX.
 */
export function sortDedupSlice<T extends { celex: string; date: string }>(
  rows: T[],
  limit: number,
): T[] {
  const sorted = [...rows].sort((a, b) => {
    if (a.date === b.date) return 0;
    if (a.date === '') return 1;
    if (b.date === '') return -1;
    return a.date < b.date ? 1 : -1;
  });

  const seen = new Set<string>();
  const deduped = sorted.filter((r) => {
    if (seen.has(r.celex)) return false;
    seen.add(r.celex);
    return true;
  });

  return deduped.slice(0, limit);
}

export function toolError(error: unknown): {
  content: { type: 'text'; text: string }[];
  isError: true;
} {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: 'text' as const, text: `Error: ${message}` }],
    isError: true as const,
  };
}

/**
 * Widens a handler's precisely-typed ToolResult to the SDK's CallToolResult at
 * the registration boundary. Our result types are exact interfaces (so each
 * handler body is type-checked against the shape its outputSchema declares), but
 * a TS interface is not assignable to the SDK's `structuredContent`
 * (`Record<string, unknown>`) — only object-literal types get an implicit index
 * signature. This one documented widening cast at the boundary keeps the
 * handler-side type-safety without loosening every result type. The runtime
 * value is unchanged; validity is enforced by the registered outputSchema.
 */
export function toCallToolResult(result: {
  content: { type: 'text'; text: string }[];
  structuredContent?: unknown;
  isError?: true;
}): CallToolResult {
  return result as unknown as CallToolResult;
}

export interface ProcessedContent {
  content: string;
  truncated: boolean;
  /** Length of `content` in this response. */
  returned_chars: number;
  /** Length of the full processed (post-strip) document. */
  total_chars: number;
  /** The offset this response was sliced from. */
  offset: number;
  /** Offset to request next to continue reading, or `null` when there is no more content. */
  next_offset: number | null;
}

/**
 * Processes raw document content for a tool response: strips HTML first (for
 * `plain` format), then slices out an `[offset, offset + maxChars)` window of
 * the processed text. Offsets at or beyond the end of the document return
 * empty content with `truncated: false`.
 */
export function processContent(
  raw: string,
  format: 'plain' | 'xhtml',
  maxChars: number,
  offset = 0,
): ProcessedContent {
  return sliceContent(format === 'plain' ? stripHtml(raw) : raw, maxChars, offset);
}

/** Slice an already formatted rendition. Never strip or decode cached plain text again. */
export function sliceContent(processed: string, maxChars: number, offset = 0): ProcessedContent {
  const total_chars = processed.length;
  const content = processed.slice(offset, offset + maxChars);
  const returned_chars = content.length;
  const truncated = offset + returned_chars < total_chars;
  const next_offset = truncated ? offset + returned_chars : null;
  return { content, truncated, returned_chars, total_chars, offset, next_offset };
}

/** One heading of a document's outline. */
export interface OutlineEntry {
  /**
   * Nesting-depth hint derived from the heading kind:
   * 1 = part / title / annex (top-level divisions), 2 = chapter, 3 = section,
   * 4 = article (or a numbered case-law paragraph). Not a
   * strict tree — a compact ordering cue for rendering.
   */
  level: number;
  /** Normalized heading label, e.g. "Article 5", "CHAPTER I", "ANNEX III". */
  label: string;
  /** The heading's subtitle (the following non-empty line), or '' when there is none. */
  title: string;
  /**
   * Zero-based position of the heading in the plain rendition returned by
   * `fetchDocument(…, 'plain')`. Passing it to `eurlex_fetch` for the same
   * CELEX, language and plain format starts the page at this heading.
   */
  offset: number;
}

export interface Outline {
  /** Headings in document order, capped at `maxEntries`. */
  entries: OutlineEntry[];
  /** Total headings detected before the cap. */
  total: number;
  /** True when `entries` was truncated to `maxEntries` (total > maxEntries). */
  truncated: boolean;
}

/**
 * Whitespace inside/around a heading line. EUR-Lex OJ markup separates a label
 * from its designator with either an ASCII space (e.g. GDPR "Article 5") or a
 * literal U+00A0 no-break space (AI Act). Accept both even on unnormalized input.
 */
const HWS = ' \\t\\u00A0';
const ROMAN = '[IVXLCDM]+';

/**
 * A CJEU numbered-paragraph line: a whole line that is nothing but a 1–4 digit
 * number (optionally leading whitespace). Group 1 = leading whitespace, group 2
 * = the number — mirroring the heading rules' capture convention.
 */
const NUMBERED_PARAGRAPH_RE = new RegExp(`^([${HWS}]*)(\\d{1,4})[${HWS}]*$`);

// AG opinions use both "1." on its own line and "1. Text" (#112).
const OPINION_PARAGRAPH_RE = new RegExp(`^([${HWS}]*)(\\d{1,4})\\.(?=[${HWS}]|$)`);

// Contents and subheadings can start with the expected "N. Text" (62018CC0311).
// Prefer a standalone "N." for that number, keeping inline markers for the rest.
function standaloneOpinionMarkers(lines: string[]): Map<number, number> {
  const markers = new Map<number, number>();
  for (const [i, line] of lines.entries()) {
    const match = /^(\d{1,4})\.$/.exec(line.trim());
    if (!match) continue;
    const number = Number(match[1]);
    if (!markers.has(number)) markers.set(number, i);
  }
  return markers;
}

/**
 * Ordered heading rules. Each matches a WHOLE plain-text line — the line must be
 * nothing but the marker word plus its designator — which is what distinguishes a
 * real heading (its own line in the stripped text) from a mid-sentence
 * cross-reference like "as referred to in Article 5(1)". First match wins;
 * the keyword sets are disjoint so order only fixes the reported `level`.
 *
 * Keywords cover English, German and French — the languages whose structural
 * vocabulary this server verifies. A document fetched in another language yields
 * a sparse or empty outline (still offset-correct); fetch in English for the
 * fullest structure. Casing variants ("SECTION"/"Section") are listed explicitly
 * rather than using the `i` flag, so a word is only ever a heading in a form
 * EUR-Lex actually emits.
 *
 * Capture groups (uniform across rules): 1 = leading whitespace, 2 = keyword,
 * 3 = designator (undefined only for a bare "ANNEX").
 */
interface HeadingRule {
  level: number;
  re: RegExp;
}
const HEADING_RULES: HeadingRule[] = [
  {
    level: 1,
    re: new RegExp(
      `^([${HWS}]*)(PART|Part|TEIL|Teil|PARTIE|Partie)[${HWS}]+(${ROMAN}|\\d+)[${HWS}]*$`,
    ),
  },
  {
    level: 1,
    re: new RegExp(
      `^([${HWS}]*)(TITLE|Title|TITEL|Titel|TITRE|Titre)[${HWS}]+(${ROMAN}|\\d+)[${HWS}]*$`,
    ),
  },
  {
    level: 2,
    re: new RegExp(
      `^([${HWS}]*)(CHAPTER|Chapter|KAPITEL|Kapitel|CHAPITRE|Chapitre)[${HWS}]+(${ROMAN}|\\d+)[${HWS}]*$`,
    ),
  },
  {
    level: 3,
    re: new RegExp(
      `^([${HWS}]*)(SECTION|Section|ABSCHNITT|Abschnitt)[${HWS}]+(\\d+|${ROMAN})[${HWS}]*$`,
    ),
  },
  {
    level: 4,
    re: new RegExp(
      `^([${HWS}]*)(ARTICLE|Article|article|ARTIKEL|Artikel)[${HWS}]+(\\d+[a-z]{0,2}|\\d+[${HWS}]+(?:bis|ter|quater)|premier)[${HWS}]*$`,
    ),
  },
  {
    level: 1,
    re: new RegExp(
      `^([${HWS}]*)(ANNEX|Annex|ANHANG|Anhang|ANNEXE|Annexe)(?:[${HWS}]+(${ROMAN}[a-z]?|\\d+[a-z]?|[A-Z]))?[${HWS}]*$`,
    ),
  },
];

interface MatchedHeading {
  level: number;
  label: string;
  /** Offset of the label's first char within its line (length of leading whitespace). */
  labelStart: number;
}

/** Tests a single plain-text line against the heading rules; null when it is not a heading. */
function matchHeading(line: string): MatchedHeading | null {
  for (const { level, re } of HEADING_RULES) {
    const m = re.exec(line);
    if (!m) continue;
    const [, lead, keyword, designator] = m;
    const label = designator ? `${keyword} ${designator.replace(/\s+/g, ' ')}` : keyword;
    return { level, label, labelStart: lead.length };
  }
  return null;
}

/**
 * AG paragraphs must follow the sequence from 1, ignoring unrelated numbers.
 * Judgments instead have a line that is ONLY a 1–4 digit
 * number whose previous AND next line are both blank (empty after trim). CJEU
 * judgments number their paragraphs as bare-number lines set off by blank lines;
 * the blank-line adjacency is the false-positive guard against numbers that
 * appear mid-text (e.g. a numbered list item flush against surrounding prose).
 * A document edge (no previous / no next line) counts as blank. Only enabled for
 * case law — the caller gates on CELEX sector 6.
 */
function matchNumberedParagraph(
  lines: string[],
  i: number,
  expectedOpinionNumber?: number,
): { number: string; labelStart: number } | null {
  const dotted = expectedOpinionNumber !== undefined && OPINION_PARAGRAPH_RE.exec(lines[i]);
  const m = dotted || NUMBERED_PARAGRAPH_RE.exec(lines[i]);
  if (!m) return null;
  const [, lead, number] = m;
  if (expectedOpinionNumber !== undefined && number !== String(expectedOpinionNumber)) return null;
  if (dotted) return { number, labelStart: lead.length };
  const prevBlank = i === 0 || lines[i - 1].trim() === '';
  const nextBlank = i === lines.length - 1 || lines[i + 1].trim() === '';
  if (!prevBlank || !nextBlank) return null;
  return { number, labelStart: lead.length };
}

/**
 * The subtitle of a heading: the next non-empty line, unless that line is itself
 * a heading (then there is no subtitle). Scans a few lines ahead to skip the
 * blank lines OJ markup leaves between a heading and its title. U+00A0 is
 * normalized to a space and the result capped so a title-less heading followed
 * by a long body paragraph does not drag the whole paragraph into the outline.
 */
function subtitleAfter(lines: string[], i: number): string {
  for (let j = i + 1; j <= i + 4 && j < lines.length; j++) {
    const norm = lines[j]
      .replace(/\u00A0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim();
    if (!norm) continue;
    if (matchHeading(lines[j])) return '';
    return norm.length > 160 ? norm.slice(0, 160).trimEnd() : norm;
  }
  return '';
}

/**
 * Extracts headings from the plain text that `eurlex_fetch` passes to
 * `sliceContent`. Measure offsets after entity decoding and whitespace
 * normalization so they point directly into the cached plain rendition.
 *
 * `maxEntries` caps the returned list (the outline stays compact for huge acts);
 * `total` still reports the full count and `truncated` flags the cap.
 */
export function parseOutline(
  plainText: string,
  maxEntries = 300,
  opts: { numberedParagraphs?: boolean | 'opinion' } = {},
): Outline {
  const lines = plainText.split('\n');
  const markers =
    opts.numberedParagraphs === 'opinion' ? standaloneOpinionMarkers(lines) : undefined;
  const entries: OutlineEntry[] = [];
  let offset = 0;
  let nextParagraph = 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = matchHeading(line);
    if (h) {
      // Word-headings take precedence and are detected regardless of the flag.
      entries.push({
        level: h.level,
        label: h.label,
        title: subtitleAfter(lines, i),
        offset: offset + h.labelStart,
      });
    } else if (opts.numberedParagraphs) {
      const p = matchNumberedParagraph(lines, i, markers ? nextParagraph : undefined);
      const preferredLine = markers?.get(nextParagraph);
      if (p && (preferredLine === undefined || preferredLine === i)) {
        nextParagraph = Number(p.number) + 1;
        entries.push({
          level: 4,
          label: `Paragraph ${p.number}`,
          title: '',
          offset: offset + p.labelStart,
        });
      }
    }
    // split('\n') consumed exactly one '\n' (1 char) after each line but the last.
    offset += line.length + 1;
  }
  const total = entries.length;
  const truncated = total > maxEntries;
  return { entries: truncated ? entries.slice(0, maxEntries) : entries, total, truncated };
}
