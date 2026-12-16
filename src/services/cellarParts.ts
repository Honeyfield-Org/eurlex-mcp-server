const CELLAR_ITEM =
  /^https?:\/\/publications\.europa\.eu\/resource\/cellar\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.\d+\.\d+)\/DOC_([1-9]\d{0,5})$/i;

/**
 * A Cellar HTTP 300 can list numbered streams of ONE manifestation, or
 * alternatives (e.g. multiple manifestations). Only the former can be joined.
 * 52021PC0206 has DOC_1 and DOC_3. Do not infer the URLs of missing numbers.
 */
export function cellarPartUrls(html: string): string[] | null {
  const parts = new Map<number, string>();
  let manifestation: string | undefined;
  for (const [anchor] of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(anchor)?.[2];
    const match = href && CELLAR_ITEM.exec(href);
    if (!match || (manifestation && manifestation !== match[1])) return null;
    manifestation = match[1];
    // Fetch only canonical HTTPS item URLs, never arbitrary links from the body.
    parts.set(
      Number(match[2]),
      `https://publications.europa.eu/resource/cellar/${manifestation}/DOC_${match[2]}`,
    );
  }
  if (!parts.has(1)) return null;
  return [...parts.entries()].sort(([a], [b]) => a - b).map(([, url]) => url);
}
