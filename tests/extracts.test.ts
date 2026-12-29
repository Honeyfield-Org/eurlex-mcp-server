import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchOutputSchema } from '../src/schemas/fetchSchema.js'
import { structureOutputSchema } from '../src/schemas/structureSchema.js'

// General Court judgments and orders published only as extracts (#133).
const CASES = [
  ['62024TJ0414', '62024TJ0414_EXT'],
  ['62023TO0025(01)', '62023TO0025%2801%29_EXT'],
] as const
const TJ = CASES[0][0]
const RAW =
  '<p>JUDGMENT &amp; EXTRACTS</p>\n<p>Grounds</p>\n' +
  '\n<p>1</p>\n\n<p>First paragraph.</p>\n\n<p>2</p>\n\n<p>Second paragraph.</p>'

const fetchMock = vi.fn()
const urlOf = (segment: string) => `https://publications.europa.eu/resource/celex/${segment}`
const requested = () => fetchMock.mock.calls.map(([url]) => String(url))
const extractRequests = () => requested().filter((url) => url.endsWith('_EXT'))

/** Status per request URL suffix: `base` for the plain CELEX, `ext` for `_EXT`. */
function respond(base: number, ext: number) {
  fetchMock.mockImplementation(async (url: string) => {
    const status = String(url).endsWith('_EXT') ? ext : base
    return new Response(status === 200 ? RAW : 'error', { status })
  })
}

type Handlers = {
  fetch: typeof import('../src/tools/fetch.js').handleEurlexFetch
  structure: typeof import('../src/tools/structure.js').handleEurlexStructure
}
let handlers: Handlers

const run = (tool: keyof Handlers, celex_id: string, offset = 0) =>
  tool === 'fetch'
    ? handlers.fetch({ celex_id, language: 'ENG', format: 'plain', max_chars: 1000, offset })
    : handlers.structure({ celex_id, language: 'ENG' })

beforeEach(async () => {
  vi.stubGlobal('fetch', fetchMock.mockReset())
  // The handlers share a process-wide client, so reload it to start with an empty cache.
  vi.resetModules()
  handlers = {
    fetch: (await import('../src/tools/fetch.js')).handleEurlexFetch,
    structure: (await import('../src/tools/structure.js')).handleEurlexStructure,
  }
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each(['fetch', 'structure'] as const)('eurlex_%s with extracts (#133)', (tool) => {
  const outputSchema = tool === 'fetch' ? fetchOutputSchema : structureOutputSchema

  it.each(CASES)('accepts the extract of %s directly', async (base, segment) => {
    respond(404, 200)
    const result = await run(tool, `${base}_EXT`)
    expect(result.structuredContent).toMatchObject({
      celex_id: `${base}_EXT`,
      source_url: urlOf(segment),
      note: expect.stringMatching(/extract/i),
    })
    expect(requested()).toEqual([urlOf(segment)])
  })

  it.each(CASES)('falls back from %s to its extract on 404', async (base, segment) => {
    respond(404, 200)
    const result = await run(tool, base)
    expect(result.structuredContent).toMatchObject({
      celex_id: `${base}_EXT`,
      source_url: urlOf(segment),
    })
    // Parsing strips undeclared fields, so this also requires `note` in the output schema.
    const { note } = outputSchema.parse(result.structuredContent)
    expect(note).toMatch(/extract/i)
    expect(note?.replaceAll(`${base}_EXT`, '')).toContain(base)
    expect(requested()).toEqual([urlOf(segment.replace('_EXT', '')), urlOf(segment)])
  })

  it.each([
    'Only the paragraphs of the present judgment which the Court considers it appropriate to publish are reproduced here.',
    'Es werden nur die Randnummern wiedergegeben, deren Veröffentlichung das Gericht für zweckdienlich erachtet.',
    'Ne sont reproduits que les points du présent arrêt dont le Tribunal estime la publication utile.',
  ])(
    'recognizes an extract from the publication note alone under the original CELEX %#',
    async (notice) => {
      const celex_id = '62009TJ0286'
      const raw = `<p>Text</p><p>(1) - ${notice}</p>`
      fetchMock.mockResolvedValueOnce(new Response(raw))
      const result = await run(tool, celex_id)
      expect(result.structuredContent).toMatchObject({
        celex_id,
        note: expect.stringMatching(/extract/i),
      })
      expect(requested()).toEqual([urlOf(celex_id)])
    },
  )

  it('prefers the full text when it exists', async () => {
    respond(200, 200)
    const { structuredContent } = await run(tool, TJ)
    expect(structuredContent).toMatchObject({ celex_id: TJ, source_url: urlOf(TJ) })
    expect(structuredContent).not.toHaveProperty('note')
    expect(requested()).toEqual([urlOf(TJ)])
  })

  it.each([
    [TJ, 406],
    [TJ, 403],
    ['62012CJ0131', 404],
    ['32016R0679', 404],
    [`${TJ}_EXT`, 404],
  ])('does not fall back for %s with HTTP %i', async (celex, status) => {
    respond(status, celex.endsWith('_EXT') ? status : 200)
    const result = await run(tool, celex)
    expect(result.isError).toBe(true)
    expect(requested()).toEqual([urlOf(celex)])
  })

  it('reports the original CELEX when both are missing', async () => {
    respond(404, 404)
    const result = await run(tool, TJ)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(`Document not found: ${TJ}.`)
    expect(requested()).toEqual([urlOf(TJ), urlOf(`${TJ}_EXT`)])
  })

  it.each([
    [406, 'not available in XHTML'],
    [403, 'Fetch error: 403'],
  ])('preserves HTTP %i from the extract', async (status, message) => {
    respond(404, status)
    const result = await run(tool, TJ)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(message)
    expect(extractRequests()).toHaveLength(1)
  })

  it.each([`${TJ}_ext`, `${TJ}_EXT_EXT`, `${TJ}_EXT1`, '32016R0679_EXT', '62012CJ0131_EXT'])(
    'rejects %s',
    async (id) => {
      respond(200, 200)
      expect((await run(tool, id)).isError).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )
})

it.each([
  ['original first', TJ, `${TJ}_EXT`],
  ['extract first', `${TJ}_EXT`, TJ],
])('shares offsets and one cached extract between IDs, %s (#133)', async (_, first, second) => {
  respond(404, 200)
  const structure = (await handlers.structure({ celex_id: first, language: 'ENG' }))
    .structuredContent!
  const paragraph = structure?.outline.find(({ label }) => label === 'Paragraph 2')
  expect(paragraph).toBeDefined()
  const page = await run('fetch', second, paragraph!.offset)
  expect(page.structuredContent).toMatchObject({
    celex_id: `${TJ}_EXT`,
    content: expect.stringMatching(/^2\s+Second paragraph\./),
    total_chars: structure.total_chars,
  })
  expect(extractRequests()).toHaveLength(1)
})

it('marks extracts served under the original CELEX without another download (#133)', async () => {
  const raw = '<p>Text</p><a id="c-ECR_62018TJ0101_EXT_EN_01-E0001">*</a>'
  fetchMock.mockResolvedValueOnce(new Response(raw))
  const input = { celex_id: '62018TJ0101', language: 'ENG' }
  const expected = { ...input, note: expect.stringMatching(/extract/i) }
  for (const format of ['plain', 'xhtml'] as const) {
    const result = await handlers.fetch({ ...input, format, max_chars: 1000, offset: 0 })
    expect(result.structuredContent).toMatchObject(expected)
  }
  const structure = await handlers.structure(input)
  expect(structure.structuredContent).toMatchObject(expected)
  expect(structure.structuredContent?.note).toContain('No numbered paragraphs')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})
