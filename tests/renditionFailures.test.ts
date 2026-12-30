import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CELLAR_SUMMARY_MIME } from '../src/constants.js';
import { CellarClient } from '../src/services/cellarClient.js';

const work = 'http://publications.europa.eu/resource/cellar/e0649735-a372-11eb-9585-01aa75ed71a1';
const celex = '52021PC0206';
const request = vi.fn();
let client: CellarClient;

function rendition(body: string, status = 200, mime: string | null = CELLAR_SUMMARY_MIME) {
  // A string body would make Response supply text/plain when the header is absent.
  if (mime === null) return new Response(new TextEncoder().encode(body), { status });
  return new Response(body, { status, headers: { 'Content-Type': mime } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', request.mockReset());
  client = new CellarClient({ retryDelayFn: async () => {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  [202, 'Pending'],
  [200, '  \n '],
] as const)('retries unfinished summary (HTTP %i)', async (status, body) => {
  request.mockResolvedValueOnce(rendition(body, status)).mockResolvedValueOnce(rendition('Ready'));
  await expect(client.fetchSummaryDocument(work, 'ENG')).resolves.toBe('Ready');
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  '<html><body><p> &nbsp; </p></body></html>',
  '<html><head><title>Foo</title></head></html>',
  '<html><head><title>Pending</title></head>' +
    '<body><script>void 0</script><style>body{}</style></body></html>',
])('retries HTML without visible text before caching the document %#', async (html) => {
  request.mockResolvedValueOnce(rendition(html)).mockResolvedValueOnce(rendition('<p>Ready</p>'));
  await expect(client.fetchDocument(celex, 'ENG', 'plain')).resolves.toBe('Ready');
  await expect(client.fetchDocument(celex, 'ENG')).resolves.toBe('<p>Ready</p>');
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([404, 406])('keeps the language error for HTTP %i without retry', async (status) => {
  request.mockResolvedValueOnce(rendition('Unavailable', status));
  await expect(client.fetchSummaryDocument(work, 'ENG')).rejects.toThrow(/not available/);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  'PDF documents start with %PDF-1.7 in this example.',
  'An example PDF header follows.\n%PDF-1.7\nThe version number is 1.7.',
])('keeps a PDF signature mentioned inside ordinary text %#', async (text) => {
  request.mockResolvedValueOnce(rendition(text, 200, null));
  await expect(client.fetchDocument(celex, 'ENG', 'plain')).resolves.toBe(text);
});

const invalid = [
  [206, 'text/html', 'Partial'],
  [200, 'application/pdf', '%PDF-1.7'],
  [200, null, '%PDF-1.7\n%%EOF'],
  [200, null, '\u0000%PDF-1.7\n%%EOF'],
  [200, null, 'junk\n%PDF-1.7\n%%EOF'],
  [200, 'text/plain', '%PDF-1.7\n%%EOF'],
  [200, 'text/html', '%PDF-1.7\n%%EOF'],
] as const;

it.each(invalid)('rejects summary HTTP %i (%s) case %#', async (status, mime, body) => {
  request.mockResolvedValueOnce(rendition(body, status, mime));
  await expect(client.fetchSummaryDocument(work, 'ENG')).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

for (const source of ['direct', 'multipart']) {
  it.each(invalid)(
    `rejects ${source} HTTP %i (%s) and leaves the cache empty, case %#`,
    async (status, mime, body) => {
      if (source === 'multipart') {
        const links = [1, 3].map((n) => `<a href="${work}.0001.03/DOC_${n}">Part</a>`);
        request
          .mockResolvedValueOnce(new Response(links.join(''), { status: 300 }))
          .mockResolvedValueOnce(rendition('First part'));
      }
      request
        .mockResolvedValueOnce(rendition(body, status, mime))
        .mockResolvedValueOnce(rendition('Complete'));
      await expect(client.fetchDocument(celex, 'ENG', 'plain')).rejects.toThrow();
      await expect(client.fetchDocument(celex, 'ENG')).resolves.toBe('Complete');
      expect(request).toHaveBeenCalledTimes(source === 'multipart' ? 4 : 2);
    },
  );
}
