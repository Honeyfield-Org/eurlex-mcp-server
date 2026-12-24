import { beforeEach, expect, it, vi } from 'vitest'

import { DEFAULT_LANGUAGE } from '../src/languages.js'
import { preparatoryOutputSchema, preparatorySchema } from '../src/schemas/preparatorySchema.js'
import { handleEurlexPreparatory } from '../src/tools/preparatory.js'

const { preparatoryQuery } = vi.hoisted(() => ({ preparatoryQuery: vi.fn() }))
vi.mock('../src/services/cellarClient.js', () => ({ sharedCellarClient: { preparatoryQuery } }))

const celex_id = '32016R0679'

beforeEach(() => {
  preparatoryQuery.mockReset()
})

it('applies defaults and returns empty results as structured JSON', async () => {
  const empty = { celex_id, results: [], returned: 0, truncated: false }
  preparatoryQuery.mockResolvedValueOnce(empty)
  const result = await handleEurlexPreparatory({ celex_id })
  expect(preparatoryQuery).toHaveBeenCalledWith({ celex_id, language: DEFAULT_LANGUAGE, limit: 20 })
  expect(preparatoryOutputSchema.parse(result.structuredContent)).toEqual(empty)
  expect(JSON.parse(result.content[0].text)).toEqual(empty)
})

it('forwards locale and limit and preserves the document CELEX and truncation flag', async () => {
  const input = { celex_id, language: 'DEU', limit: 1 }
  const output = {
    celex_id,
    results: [
      {
        celex: '52016AG0006(01)',
        type: 'POSIT',
        date: '2016-04-08',
        eurlex_url: 'https://eur-lex.europa.eu/legal-content/de/TXT/?uri=CELEX:52016AG0006(01)',
      },
    ],
    returned: 1,
    truncated: true,
  }
  preparatoryQuery.mockResolvedValueOnce(output)
  const result = await handleEurlexPreparatory(input)
  expect(preparatoryQuery).toHaveBeenCalledWith(input)
  expect(preparatoryOutputSchema.parse(result.structuredContent)).toEqual(output)
  expect(JSON.parse(result.content[0].text)).toEqual(output)
})

it('requires a sector-3 CELEX and accepts the maximum limit', () => {
  expect(preparatorySchema.safeParse({}).success).toBe(false)
  expect(preparatorySchema.safeParse({ celex_id: '32022L2555', limit: 100 }).success).toBe(true)
})

it.each([
  { celex_id: '52012PC0011' },
  { celex_id: '32016R0679/' },
  { celex_id, language: 'de' },
  { celex_id, limit: 0 },
  { celex_id, limit: 1.5 },
  { celex_id, limit: 101 },
  { celex_id, extra: true },
])('rejects invalid input %j before querying Cellar', async (input) => {
  const result = await handleEurlexPreparatory(input)
  expect(result.isError).toBe(true)
  expect(preparatoryQuery).not.toHaveBeenCalled()
})

it('reports lookup errors without emitting an empty success payload', async () => {
  preparatoryQuery.mockRejectedValueOnce(new Error('SPARQL endpoint error: 503'))
  const result = await handleEurlexPreparatory({ celex_id })
  expect(result.isError).toBe(true)
  expect(result.structuredContent).toBeUndefined()
  expect(result.content[0].text).toContain('SPARQL endpoint error: 503')
})
