import { CELLAR_REST_BASE } from '../constants.js';
import { LANGUAGE_CODES } from '../languages.js';

/**
 * Pure (network-free) normalization of the two alternative document identifiers
 * accepted by eurlex_fetch / eurlex_metadata next to a raw CELEX ID:
 *
 *   - ELI  (European Legislation Identifier), e.g. "reg/2016/679" or the full
 *     "http://data.europa.eu/eli/reg/2016/679/oj" (GDPR).
 *   - OJ reference in the post-2023 Official-Journal scheme, e.g. "OJ:L_202401689"
 *     (AI Act).
 *
 * These functions only produce the canonical URI to match in SPARQL; the actual
 * ELI/OJ -> CELEX resolution (which needs the network) lives in CellarClient.
 * Keeping the parsing here makes it fully unit-testable without mocking fetch,
 * and keeps this module free of any CellarClient import (no dependency cycle).
 *
 * Why resolve via SPARQL rather than deriving the CELEX arithmetically (probed
 * against live Cellar, 2026-07-05):
 *   - ELI numbers are the *natural* act number, unpadded (e.g. the 1995 Data
 *     Protection Directive is ELI "dir/1995/46/oj" but CELEX "31995L0046" — 4-digit
 *     zero-padded). Matching the stored ELI literal sidesteps the padding rules.
 *   - An OJ reference like "L_202401689" encodes only the OJ *series* ("L" =
 *     legislation) and a running number — NOT the act type. Directives share the
 *     same L series (e.g. "L_202401346" -> CELEX "32024L1346"), so R/L/D cannot be
 *     inferred from the OJ reference. A SPARQL lookup is the only correct path.
 */

/** Keep a CELEX such as 12016E/TXT in one REST path segment. */
export function cellarDocumentUrl(celexId: string): string {
  // Cellar returns 404 for literal parentheses, which encodeURIComponent leaves intact.
  const segment = encodeURIComponent(celexId).replaceAll('(', '%28').replaceAll(')', '%29');
  return `${CELLAR_REST_BASE}/${segment}`;
}

/** Base of the ELI literal stored in `cdm:resource_legal_eli`. */
const ELI_LITERAL_BASE = 'http://data.europa.eu/eli/';

/** Base of the OJ resource URI linked via `owl:sameAs`. */
const OJ_RESOURCE_BASE = 'http://publications.europa.eu/resource/oj/';

/**
 * An ELI path is `{type}/{year}/{number}` (e.g. "reg/2016/679"), optionally with
 * further segments such as the "/oj" OJ-version marker. `type` uses letters
 * and underscores (reg, dir, dec, reg_impl, C, …); `year` is four digits; the
 * remaining segments are the natural number and any qualifier.
 */
const ELI_PATH_REGEX = /^[a-z][a-z_]*\/\d{4}\/[0-9a-z()._-]+(\/[0-9a-z()._-]+)*$/i;

/** A full ELI URL on a recognized EU host, optionally with a query or fragment. */
const ELI_URL_REGEX =
  /^https?:\/\/(?:(?:data|eur-lex)\.europa\.eu\/eli|publications\.europa\.eu\/resource\/eli)\/([^?#]+)(?:[?#].*)?$/i;

/**
 * OJ reference in the post-2023 scheme: an "OJ:" prefix (case-insensitive)
 * followed by the OJ resource id, e.g. "OJ:L_202401689". The id part is
 * restricted to characters that are safe inside a SPARQL IRI (letters, digits,
 * underscore), so the resulting URI never needs escaping.
 */
const OJ_REF_REGEX = /^OJ:([A-Za-z0-9_]+)$/i;

const ELI_EXAMPLES =
  'Examples: "reg/2016/679" (GDPR), "dir/2022/2555" (NIS2), or the full form "http://data.europa.eu/eli/reg/2016/679/oj".';

const OJ_EXAMPLES = 'Example: "OJ:L_202401689" (AI Act).';

/** True for a "YYYY-MM-DD" ELI segment: the date of a consolidated version. */
export function isEliVersionDate(segment: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(segment);
}

/**
 * Normalizes an ELI (full URL or short `type/year/number` form) to the canonical
 * literal stored in `cdm:resource_legal_eli`, i.e. an absolute
 * `http://data.europa.eu/eli/…/oj` URI. The base-act ELI always carries the "/oj"
 * OJ-version suffix (probed for reg/dir/dec), so it is appended when absent.
 *
 * @throws if the input does not look like an ELI, with example formats.
 */
export function normalizeEliToCanonicalUri(input: string): string {
  const trimmed = input.trim();

  const urlMatch = ELI_URL_REGEX.exec(trimmed);
  let path = urlMatch ? urlMatch[1] : trimmed;

  // Strip surrounding slashes so "/reg/2016/679/" and "reg/2016/679" agree.
  path = path.replace(/^\/+/, '').replace(/\/+$/, '');

  if (!ELI_PATH_REGEX.test(path)) {
    throw new Error(`Invalid ELI "${input}". ${ELI_EXAMPLES}`);
  }

  // Cellar matches ELI paths exactly. Fold only known act types and the OJ
  // marker. Series C (e.g. C/1999/202/1/oj) and qualifiers can be case-sensitive.
  const segments = path.split('/');
  if (/^(?:reg|dir|dec)(?:_[a-z]+)*$/i.test(segments[0])) {
    segments[0] = segments[0].toLowerCase();
  }

  // Localized ELIs end in /oj/eng or /YYYY-MM-DD/deu. The
  // expression language is not part of the work-level ELI stored in Cellar.
  const version = segments.at(-2)?.toLowerCase();
  const language = segments.at(-1)?.toUpperCase();
  if (
    version &&
    (version === 'oj' || isEliVersionDate(version)) &&
    LANGUAGE_CODES.some((code) => code === language)
  ) {
    segments.pop();
  }
  const last = segments[segments.length - 1];
  // Dated consolidations end in the date itself (#86).
  if (last.toLowerCase() === 'oj') segments[segments.length - 1] = 'oj';
  else if (!isEliVersionDate(last)) segments.push('oj');

  return ELI_LITERAL_BASE + segments.join('/');
}

/**
 * Normalizes an OJ reference like "OJ:L_202401689" to the OJ resource URI that a
 * work is linked to via `owl:sameAs`, e.g.
 * "http://publications.europa.eu/resource/oj/L_202401689". The series letter is
 * upper-cased (the canonical resource id form); digits are unaffected.
 *
 * @throws if the input is not an "OJ:"-prefixed reference, with an example.
 */
export function normalizeOjRefToResourceUri(input: string): string {
  const trimmed = input.trim();

  const match = OJ_REF_REGEX.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid OJ reference "${input}". ${OJ_EXAMPLES}`);
  }

  // Only letters/digits/underscore survived the regex, so upper-casing yields the
  // canonical "L_…"/"C_…" id and the URI is guaranteed IRI-safe (no escaping).
  const resourceId = match[1].toUpperCase();
  return `${OJ_RESOURCE_BASE}${resourceId}`;
}

/** EuroVoc uses HTTP identifiers in the RDF graph, even for HTTPS links. */
export function eurovocUri(input: string): string | null {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value)) return null;
  const match = /^https?:\/\/eurovoc\.europa\.eu\/([a-z0-9_-]+)\/?$/i.exec(value);
  if (!match) throw new Error('Invalid EuroVoc URI. Use e.g. http://eurovoc.europa.eu/3030.');
  return 'http://eurovoc.europa.eu/' + match[1];
}
