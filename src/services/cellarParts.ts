const CELLAR_ITEM =
  /^https?:\/\/publications\.europa\.eu\/resource\/cellar\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.\d+)\.(\d+)\/DOC_([1-9]\d{0,5})$/i;

/**
 * HTTP 300 can list parts to concatenate or two alternative renditions (#134).
 * Only accept one expression (work UUID + language-specific expression number).
 */
export function parseCellarChoices(
  html: string,
): { kind: 'parts' | 'alternatives'; urls: string[] } | null {
  const groups = new Map<string, Map<number, string>>();
  let expression: string | undefined;
  for (const [anchor] of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(anchor)?.[2];
    const match = href && CELLAR_ITEM.exec(href);
    if (!match || (expression && expression !== match[1])) return null;
    const [, id, manifestation, number] = match;
    expression = id;
    const items = groups.get(manifestation) ?? new Map<number, string>();
    // Fetch only canonical HTTPS item URLs, never arbitrary links from the body.
    items.set(
      Number(number),
      `https://publications.europa.eu/resource/cellar/${id}.${manifestation}/DOC_${number}`,
    );
    groups.set(manifestation, items);
  }

  const [first, second] = groups.values();
  if (groups.size === 1 && first.has(1)) {
    // 52021PC0206 has DOC_1 and DOC_3. Do not infer missing numbers.
    return { kind: 'parts', urls: [...first].sort(([a], [b]) => a - b).map(([, url]) => url) };
  }
  if (groups.size === 2 && first.size === 1 && second.size === 1) {
    return { kind: 'alternatives', urls: [...first.values(), ...second.values()] };
  }
  return null;
}
