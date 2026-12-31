import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { decodeHTMLStrict } from 'entities';

import { EU_LANGUAGES } from './languages.js';

// A single line of legacy HTML can hold a whole directive (#112). Keep block
// boundaries without splitting inline markup inside a name or an article label.
const BLOCK_TAG = /^<\/?(?:p|div|hr|h[1-6]|li|dt|dd|tr|th|td|table|section|article)(?=[\s/>])/i;

/** Tag-stripping passes applied by {@link stripMarkup}. End tags match through
 * `\b[^>]*>` — a browser treats `</script` (or `</style`) followed by
 * whitespace/attributes/junk up to the next `>` as the closing tag (e.g.
 * `</script\t\n bar>`), which a plain `<\/script>` literal misses. */
const TAG_STRIPPERS: RegExp[] = [
  /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi,
  /<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi,
];

// Older opinions repeat the note after a date, as in 62008CC0203:
// 17. Dezember 2009<SUP>1</SUP>(<A HREF="#Footnote1" ...>1</A>).
const REPEATED_NOTE =
  /(<sup\b[^>]*>)\s*(\d+)\s*(?=<\/sup>\s*\(\s*<a\b[^>]*\shref=["']#Footnote\2["'][^>]*>\s*\2\s*<\/a>\s*\))/gi;

// "10 times 2000" has the shape of a date but may end in a real power.
// Build the month vocabulary only when a repeated note follows a candidate date.
let monthNames: Set<string> | undefined;
function isMonth(word: string): boolean {
  if (!monthNames) {
    // Older Estonian and Latvian opinions use inflections absent from Intl dates.
    monthNames = new Set(
      `jaanuaril veebruaril märtsil aprillil mail juunil juulil augustil
       septembril oktoobril novembril detsembril
       janvārī februārī martā aprīlī maijā jūnijā jūlijā augustā
       septembrī oktobrī novembrī decembrī`.split(/\s+/),
    );
    for (const { iso } of EU_LANGUAGES) {
      // Include the day so inflected month names such as Finnish "joulukuuta" match.
      const format = new Intl.DateTimeFormat(iso, {
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      });
      for (let i = 0; i < 12; i++) {
        const month = format.formatToParts(Date.UTC(2000, i, 1)).find((p) => p.type === 'month');
        if (month) monthNames.add(month.value.toLowerCase());
      }
    }
  }
  return monthNames.has(word.toLowerCase());
}

// Capture the month in day-first dates and Hungarian, Lithuanian and Latvian year-first dates.
const NOTE_DATES = [
  /\b\d{1,2}(?:er|ης|[°º])?\.?\s+(?:(?:de|päivänä|ta['’])\s+)?(\p{L}+)\.?\s+(?:de\s+)?(?:19|20)\d{2}(?:\s+(?:година|r\.))?$/iu,
  /\b(?:19|20)\d{2}\.\s+(\p{L}+)\s+(?:\d{1,2}\.|1[-‐‑]j(?:e|én))$/iu,
  /\b(?:19|20)\d{2}\s+m\.\s+(\p{L}+)\s+\d{1,2}\s+d\.$/iu,
  /\b(?:19|20)\d{2}\.\s+gada\s+\d{1,2}\.\s+(\p{L}+)$/iu,
];

function deduplicateDateNotes(html: string): string {
  return html.replace(REPEATED_NOTE, (match, tag: string, _number: string, at: number) => {
    // Decode only the context for matching (M&auml;rz, &nbsp;). Keep the
    // source encoded until stripHtml decodes the final text once.
    const context = stripMarkup(html.slice(Math.max(0, at - 300), at));
    const before = decodeHTMLStrict(context.slice(context.lastIndexOf('\r') + 1)).trimEnd();
    for (const pattern of NOTE_DATES) {
      const month = pattern.exec(before)?.[1];
      if (month && isMonth(month)) return tag;
    }
    return match;
  });
}

// A superscript that holds nothing but a (signed) number. The callback in
// markPowers decides whether the tag is a superscript and whether it is a power.
const SUPERSCRIPT_NUMBER =
  /<(sup|span)\b([^>]*)>(?:\s*<(?:span|i|b|em|strong)\b[^>]*>)*\s*(?=([+\-−–]|&minus;|&ndash;|&#8211;|&#8722;|&#x2013;|&#x2212;)?\s?\d+(?:[.,]\d+)?\s*(?:<\/(?:span|i|b|em|strong)>\s*)*<\/\1>(?!\s*[/⁄]\s*<(?:sub\b|span[^>]*\bsub)))/gi;
const SUBSCRIPT =
  /<sub\b[^>]*>[^<]*<\/sub>|<span\b[^>]*\bclass="[^"]*\bsub(?:script)?\b[^>]*>[^<]*<\/span>/gi;
const UNIT = '(?:[cdkmnµμN]?m|k?g|min|mol|h|s|sec)';
// A number, a lone letter, a unit or a ratio of units. A longer word carries a note.
const POWER_BASE = new RegExp(`(?:\\d|(?<!\\p{L})(?:\\p{L}|${UNIT})|\\(${UNIT}/${UNIT}\\))$`, 'u');

/**
 * Writes numeric powers as `10^25`: dropping the tag alone turns 10²⁵ into the
 * number 1025. Footnote references, ordinals and subscripts stay as they are.
 */
function markPowers(html: string): string {
  return html.replace(
    SUPERSCRIPT_NUMBER,
    (match, tag: string, attrs: string, sign: string | undefined, at: number) => {
      if (/note/i.test(attrs)) return match;
      if (tag.toLowerCase() === 'span' && !/\bsuper(?:script)?\b/i.test(attrs)) return match;
      // The base ends right before the tag. A window keeps this linear on large acts.
      const before = html.slice(Math.max(0, at - 300), at).replace(SUBSCRIPT, '\n');
      if (/<a\b[^>]*>(?:(?!<\/a>)[^])*$/i.test(before)) return match;
      const text = decodeHTMLStrict(stripMarkup(before));
      // Recognize a coefficient and variable after an operator (Bv + Cv²).
      // A reference after an abbreviation like "Region = EU" stays a note.
      if (/[=+×−][ \t\n\u00a0]*[A-Z][a-z]$/.test(text)) return '^';
      // Signed powers also occur after compound units (Jmol, μScm) and
      // parenthesized variables. An unsigned number after °C can be a note.
      if (sign && /[\p{L})]$/u.test(text)) return '^';
      return POWER_BASE.test(text) && !/°[CF]$/.test(text) ? '^' : match;
    },
  );
}

/**
 * Strips tags until a pass changes nothing, so a tag split by another tag
 * (`<scr<script>ipt>` → one pass removes the inner `<script>`, leaving
 * `<scr...ipt>` behind) cannot survive stripHtml (CodeQL
 * js/incomplete-multi-character-sanitization).
 */
function stripMarkup(text: string): string {
  for (;;) {
    const before = text;
    for (const re of TAG_STRIPPERS) text = text.replace(re, '');
    text = text.replace(/<[^>]*>/g, (tag) => {
      // Protect explicit breaks and legacy paragraph numbers (<dt>) from
      // folding. The block cleanup below drops the CR but keeps the LF.
      if (/^<(?:br|dt)(?=[\s/>])/i.test(tag)) return '\r\n';
      return BLOCK_TAG.test(tag) ? '\r' : '';
    });
    if (text === before) return text;
  }
}

function stripTags(html: string): string {
  // Reserve CR for block boundaries so source newlines remain distinguishable.
  const source = markPowers(deduplicateDateNotes(html.replace(/\r\n?/g, '\n')));
  let text = stripMarkup(source);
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

interface ParagraphMarker {
  number: number;
  line: number;
  labelStart: number;
}

// Headnotes can use the same style and numbering as the judgment (#132).
// Find the length going forwards, then pick the latest matching sequence
// going backwards. A short list after the body cannot displace the body.
function latestSequence(markers: ParagraphMarker[]): ParagraphMarker[] {
  let end = 0;
  for (const { number } of markers) {
    if (number === end + 1) end++;
  }
  const result: ParagraphMarker[] = [];
  for (let i = markers.length - 1; i >= 0; i--) {
    if (markers[i].number !== end) continue;
    result.push(markers[i]);
    end--;
  }
  return result.reverse();
}

/**
 * Prefer the next consecutive number over intervening table cells (62000CJ0003)
 * or quotations (Kadi). If it never occurs, accept a gap: published extracts
 * may omit entire sections. Index the last occurrence to keep this linear.
 */
function paragraphSequence(markers: ParagraphMarker[], inline: boolean): ParagraphMarker[] {
  const last = new Map(markers.map(({ number, line }) => [number, line]));
  const result: ParagraphMarker[] = [];
  let previous = 0;
  let consecutive = false;
  for (const [i, marker] of markers.entries()) {
    const { number, line } = marker;
    if (number <= previous) continue;
    if (inline && !previous) {
      // When an extract starts above 1, require a pair to establish its start.
      const next = markers[i + 1]?.number;
      if (next !== number + 1 && (number !== 1 || next === 1)) continue;
    } else if (number > previous + 1 && (last.get(previous + 1) ?? -1) > line) {
      continue;
    }
    if (previous && number === previous + 1) consecutive = true;
    result.push(marker);
    previous = number;
  }
  return inline && !consecutive ? [] : result;
}

/** Shorter dotted lists in the grounds are submissions or quotations (61964CJ0021). */
const MIN_DOTTED_PARAGRAPHS = 10;

// 62007CJ0303 uses a left single quote at both ends of a passage.
// Dutch and Polish close „ with ”, German with “.
const QUOTE_ENDINGS: Record<string, string> = {
  '‘': '’‘',
  '‚': '‘’',
  '’': '’',
  "'": "'",
  '«': '»',
  '“': '”',
  '„': '“”',
  '»': '«',
  '”': '”',
  '"': '"',
};

// A closing mark can precede footnotes or several source references.
const EMPHASIS_NOTE = /[,–—]\s+(?:emphasis added|Hervorhebung nur hier)[.,;:!?]?$/i;
const QUOTE_END =
  /([’‘»”“«"'])(?:\s*(?:\[[^[\]]*\]|\((?:[^()]|\([^()]*\))*\)))*\s*[).,;:!?·…]{0,2}$/;

// A definition such as „Protocol” can end before the sentence does.
// A nested term or a possessive apostrophe does not close the passage.
function closesInline(text: string, open: string): boolean {
  const close = Math.max(...[...QUOTE_ENDINGS[open]].map((c) => text.lastIndexOf(c)));
  if (close < 0 || !/[\s\p{P}]/u.test(text[close + 1] ?? '')) return false;
  if (text.slice(0, close).includes(open)) return false;
  return !/^[sS]’\s+\p{Ll}/u.test(text.slice(close - 1));
}

// A quoted provision can contain the next expected number (62008CJ0075).
// Track the outer quotation across nested passages (62007CJ0203).
function quotedLines(lines: string[], grounds: (line: number) => boolean): Set<number> {
  const quoted = new Set<number>();
  let start = -1;
  let open = '';
  for (const [i, line] of lines.entries()) {
    if (!grounds(i)) continue;
    // Paired apostrophes stand for a double quote. Only normalize the scan.
    let text = line.trim().replaceAll("''", '"');
    if (!open) {
      // Prefer a numbered passage over a short quoted term in its introduction.
      const intro =
        /(?:^|\s)([‘‚’«“„»”"'])(?=\s*\d{1,4}\.\s)/.exec(text) ??
        // Dutch 's-Gravenhage and 't Hof do not open quotations.
        /(?:^|:\s+)(?!['’][st](?!\p{L}))([‘‚’«“„»”"'])(?=.)/u.exec(text);
      if (!intro) continue;
      text = text.slice(intro.index + intro[0].length);
      if (intro.index > 0 && closesInline(text, intro[1])) continue;
      start = i;
      open = intro[1];
    }
    const end = QUOTE_END.exec(text.replace(EMPHASIS_NOTE, ''));
    if (!end || !QUOTE_ENDINGS[open].includes(end[1])) continue;
    // An inline pair within a quotation closes only itself (62006CJ0341 DEU).
    const before = text.slice(0, end.index);
    if (QUOTE_ENDINGS[open] === open) {
      // With identical delimiters an odd number of earlier marks leaves
      // an inner quote open. Ignore apostrophes within words.
      const marks = before.replace(/(?<=\p{L})['’](?=\p{L})/gu, '');
      if (marks.split(open).length % 2 === 0) continue;
    } else if (before.lastIndexOf(open) > before.lastIndexOf(end[1])) continue;
    for (let j = start + 1; j <= i; j++) quoted.add(j);
    const next = lines[i + 1] ?? '';
    // "Members’ rights" may wrap after the apostrophe. Before punctuation,
    // require a numbered continuation with its own closing mark.
    const wrapped = /s’$/i.test(text) && /^\s*\p{Ll}/u.test(next);
    const continued =
      open === '‘' &&
      /s’(?:\)|\s+[.,;:!?])$/i.test(text) &&
      /^\s*\d{1,4}\.\s[^‘]*’[.,;:!?]?$/.test(next);
    if (wrapped || continued) start = i;
    else open = '';
  }
  return quoted;
}

function dottedJudgment(markers: ParagraphMarker[], quoted: Set<number>): ParagraphMarker[] {
  const outside = new Set<number>();
  for (const { line, number } of markers) {
    if (!quoted.has(line)) outside.add(number);
  }

  const body: ParagraphMarker[] = [];
  let confirmed = 0;
  for (const marker of markers) {
    const { number, line } = marker;
    const inQuote = quoted.has(line);
    // A numbered subheading can precede paragraph 1 (62006TJ0170).
    if (number === 1 && body.length === 1 && !inQuote) body[0] = marker;
    if (number !== body.length + 1) continue;
    // An unclosed quote can run into a later inline quote (62007CJ0337).
    // Bridge a gap only when the number has no unquoted counterpart.
    // A quoted list alone must never start or extend the outline.
    if (inQuote && (!body.length || outside.has(number))) continue;
    body.push(marker);
    if (!inQuote) confirmed = body.length;
  }
  return body.slice(0, confirmed);
}

/**
 * Competing layouts must stay separate: a summary or list can also start at 1.
 * `grounds` tells whether a line belongs to the grounds of a judgment.
 */
function paragraphMarkers(
  lines: string[],
  opinion: boolean,
  grounds: (line: number) => boolean,
): Map<number, ParagraphMarker> {
  const bare: ParagraphMarker[] = [];
  const inline: ParagraphMarker[] = [];
  const dotted: ParagraphMarker[] = [];
  const brackets: ParagraphMarker[] = [];
  const standalone = new Map<number, number>();
  for (const [i, line] of lines.entries()) {
    // A section numeral can share the line with its first paragraph (61976CV0001).
    const match = /^(\s*(?:[IVX]+\s+(?=\d+\s+\p{L}))?)([1-9]\d{0,3})(?!\d)(.*)$/u.exec(line);
    if (!match) continue;
    const number = Number(match[2]);
    const marker = { number, line: i, labelStart: match[1].length };
    const rest = match[3];
    if (!rest.trim()) {
      if (!lines[i - 1]?.trim() && !lines[i + 1]?.trim()) bare.push(marker);
    } else if (/^\s*[\p{L}\p{N}\p{Pi}\p{Ps}'"§]/u.test(rest)) {
      // 62006TJ0310 ENG prints "10 2." between 101 and 103. Keep the
      // original offset and join digits only when both neighbours agree.
      const split = !opinion && /^\s+(\d{1,3})\.(?:\s|$)/.exec(rest);
      if (split && grounds(i)) {
        const joined = Number(match[2] + split[1]);
        const next = /^\s*(\d{1,4})\.(?:\s|$)/.exec(lines[i + 1] ?? '');
        if (dotted.at(-1)?.number === joined - 1 && Number(next?.[1]) === joined + 1) {
          dotted.push({ ...marker, number: joined });
          continue;
        }
      }
      // A date like "29 December 2014 (*1)" can precede paragraph 30.
      if (number <= 31 && /^\s+\p{L}+\s+\d{4}(?:\s*\(.*\))?$/u.test(rest)) continue;
      // Legacy judgments include both "1 By order" and "1BY ORDER".
      inline.push(marker);
    } else if ((opinion || grounds(i)) && /^\s*\.(?:\s|$)/.test(rest)) {
      dotted.push(marker);
      if (opinion && rest.trim() === '.' && !standalone.has(number)) standalone.set(number, i);
    } else if (opinion && /^\)\s/.test(rest)) {
      brackets.push(marker);
    }
  }

  const prefix = latestSequence(inline);
  const start = prefix.length > 1 ? inline.indexOf(prefix[0]) : 0;
  const longest = (layouts: ParagraphMarker[][]): ParagraphMarker[] =>
    layouts.reduce((a, b) => (a.length >= b.length ? a : b));
  let best = longest([
    paragraphSequence(bare, false),
    paragraphSequence(inline.slice(start), true),
    paragraphSequence(brackets, true),
  ]);
  if (opinion) {
    // Prefer standalone "N." to the contents (#112), unless these markers
    // belong to a short list after the actual opinion (62002CC0385) or are
    // isolated quotations in an opinion with "N. Text" paragraphs (62002CC0414).
    const isBody = standalone.size * 2 > new Set(dotted.map(({ number }) => number)).size;
    const preferred = isBody
      ? dotted.filter(({ number, line }) => (standalone.get(number) ?? line) === line)
      : [];
    best = longest([latestSequence(preferred), latestSequence(dotted), best]);
  } else if (dotted.length >= MIN_DOTTED_PARAGRAPHS) {
    const quoted = quotedLines(lines, grounds);
    // Undotted numbers may themselves be a quotation (62006CJ0373).
    if (best.every(({ line }) => quoted.has(line))) {
      const body = dottedJudgment(dotted, quoted);
      if (body.length >= MIN_DOTTED_PARAGRAPHS) best = body;
    }
  }
  return new Map(best.map((marker) => [marker.line, marker]));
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
 * Lines of the plain text that start where one of `starts` ends in the markup.
 * Marks these places before stripping tags and verifies that stripping still
 * produces the exact text served by fetch. Otherwise the result is empty.
 */
function markedLines(raw: string, plain: string, ...starts: RegExp[]): number[] {
  const tagged = starts.reduce((text, re) => text.replace(re, '$&\uE000'), raw);
  if (tagged === raw) return [];
  const marked = stripHtml(tagged);
  if (marked.replaceAll('\uE000', '') !== plain) return [];
  return marked.split('\n').flatMap((line, i) => (/^\s*\uE000/.test(line) ? [i] : []));
}

/**
 * A quoted ruling can repeat an entire run of numbers (62016CJ0611). Cellar
 * anchors only the ruling's own paragraphs.
 */
function anchoredParagraphs(
  raw: string,
  plain: string,
  lines: string[],
): Map<number, ParagraphMarker> | undefined {
  // Legacy C01 paragraphs use named anchors. S01 headnotes repeat their names.
  // Read the displayed number: in 62021TJ0360, point1 is paragraph 2.
  const anchored = markedLines(
    raw,
    plain,
    /<p\b[^>]*\sid="point([1-9]\d{0,3})"[^>]*>\s*(?=\1(?!\d))/gi,
    /<p class="C01Point(?:numerote)?AltN">\s*<a name="point\d+">(?=[1-9]\d{0,3}(?!\d))/gi,
  );
  const points = new Map<number, ParagraphMarker>();
  let previous = 0;
  for (const line of anchored) {
    const match = /^(\s*)(\d+)/.exec(lines[line]);
    if (!match) continue;
    const number = Number(match[2]);
    if (number <= previous) return;
    points.set(line, { line, number, labelStart: match[1].length });
    previous = number;
  }
  return points.size ? points : undefined;
}

/**
 * Legacy judgments anchor their grounds ("MO") and operative part ("DI") in
 * every language. Dotted numbers outside the grounds are headnotes or orders.
 */
function groundsOf(raw: string, plain: string): (line: number) => boolean {
  const first = (name: string): number | undefined =>
    markedLines(
      raw,
      plain,
      new RegExp(`<a\\b[^>]*\\bname="${name}"[^>]*>(?:\\s|<[^>]*>)*(?=[^\\s<])`, 'i'),
    )[0];
  const start = first('MO') ?? Infinity;
  const end = first('DI') ?? Infinity;
  return (line) => line > start && line < end;
}

/**
 * Contents and correlation tables name articles and annexes in cells of their
 * own (32022L2555, 32004L0018). OJ markup gives these a table class, while a
 * heading inside a layout table keeps its heading class.
 */
const TABLE_TEXT =
  /<(?:p\b[^>]*\bclass="(?:oj-)?(?:tbl-\w+|ti-tbl|toc-item)"|td\b[^>]*\bclass="oj-[^"]*")[^>]*>(?:\s|<(?:span|a|i|b|em|strong)\b[^>]*>)*(?=[^\s<])/gi;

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
  opts: { numberedParagraphs?: boolean | 'opinion'; raw?: string } = {},
): Outline {
  const lines = plainText.split('\n');
  let markers: Map<number, ParagraphMarker> | undefined;
  if (opts.numberedParagraphs) {
    // Quotes can outnumber the real paragraphs in an extract. Never fill
    // gaps in an anchored outline with numbers inferred from the text.
    const { raw } = opts;
    markers = raw ? anchoredParagraphs(raw, plainText, lines) : undefined;
    markers ??= paragraphMarkers(
      lines,
      opts.numberedParagraphs === 'opinion',
      raw ? groundsOf(raw, plainText) : (): boolean => false,
    );
  }
  // Headings between the paragraphs of a ruling belong to a quoted act.
  const numbered = [...(markers?.keys() ?? [])];
  const [firstParagraph, lastParagraph] = [numbered[0] ?? Infinity, numbered.at(-1) ?? -1];
  const tableLines = new Set(opts.raw ? markedLines(opts.raw, plainText, TABLE_TEXT) : []);
  const entries: OutlineEntry[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const quoted = tableLines.has(i) || (i > firstParagraph && i < lastParagraph);
    const h = quoted ? null : matchHeading(line);
    if (h) {
      // Word-headings take precedence and are detected regardless of the flag.
      entries.push({
        level: h.level,
        label: h.label,
        title: subtitleAfter(lines, i),
        offset: offset + h.labelStart,
      });
    } else {
      const p = markers?.get(i);
      if (p) {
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
