import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CELLAR_SUMMARY_MIME } from '../src/constants.js';
import { CellarClient } from '../src/services/cellarClient.js';

const work = 'http://publications.europa.eu/resource/cellar/e0649735-a372-11eb-9585-01aa75ed71a1';
const celex = '52021PC0206';
const request = vi.fn();
let client: CellarClient;

function rendition(body: string, status = 200, mime = CELLAR_SUMMARY_MIME) {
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

const invalid = [
  [206, 'text/html', 'Partial'],
  [200, 'application/pdf', '%PDF-1.7'],
] as const;

it.each(invalid)('rejects summary HTTP %i (%s)', async (status, mime, body) => {
  request.mockResolvedValueOnce(rendition(body, status, mime));
  await expect(client.fetchSummaryDocument(work, 'ENG')).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

for (const source of ['direct', 'multipart']) {
  it.each(invalid)(
    `rejects ${source} HTTP %i (%s) and leaves the cache empty`,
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
      await expect(client.fetchDocument(celex, 'ENG')).rejects.toThrow();
      await expect(client.fetchDocument(celex, 'ENG')).resolves.toBe('Complete');
      expect(request).toHaveBeenCalledTimes(source === 'multipart' ? 4 : 2);
    },
  );
}
