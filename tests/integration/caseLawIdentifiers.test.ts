import { describe, expect, it } from 'vitest'

import { metadataInputSchema } from '../../src/schemas/metadataSchema.js'
import { CellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexFetch } from '../../src/tools/fetch.js'

const client = new CellarClient()

describe('Cellar case law and identifiers', () => {
  it.each(['ENG', 'DEU', 'FRA'])(
    'keeps every GDPR judgment through June 2023 in %s',
    async (language) => {
      const params = {
        related_celex: '32016R0679',
        court: 'COURT_JUSTICE',
        type: 'JUDG',
        language,
        limit: 50,
      }
      // Read the unfiltered SPARQL rows before the public 50-result slice. Check
      // both caps so this comparison cannot quietly pass with a partial baseline.
      const query = client.buildCaseLawQuery(params)
      const raw = (await client.executeRawSparql(query)) as {
        results: { bindings: { celex: { value: string }; date?: { value: string } }[] }
      }
      const rows = raw.results.bindings
      expect(rows.length).toBeLessThan(150)
      const date_to = '2023-06-30'
      const expected = new Set(
        rows
          .filter((r) => r.date && r.date.value.slice(0, 10) <= date_to)
          .map((r) => r.celex.value),
      )
      expect(expected.size).toBeLessThanOrEqual(params.limit)
      expect(expected.has('62021CJ0579')).toBe(true)
      const actual = await client.caseLawQuery({ ...params, date_to })
      expect(new Set(actual.results.map((r) => r.celex))).toEqual(expected)
      const day = await client.caseLawQuery({
        ...params,
        limit: 1,
        date_from: '2023-06-22',
        date_to: '2023-06-22',
      })
      expect(day.results.map((r) => r.celex)).toContain('62021CJ0579')
      expect(day.results.every((r) => r.date.startsWith('2023-06-22'))).toBe(true)
    },
    60_000,
  )

  it('applies date_from inclusively to the Data Protection Directive', async () => {
    const params = {
      related_celex: '31995L0046',
      court: 'COURT_JUSTICE',
      type: 'JUDG',
      language: 'ENG',
      limit: 50,
    }
    const all = await client.caseLawQuery(params)
    expect(all.total).toBeLessThan(params.limit)
    const date_from = '2014-05-13'
    const expected = all.results.filter((r) => r.date.slice(0, 10) >= date_from)
    expect(expected.map((r) => r.celex)).toContain('62012CJ0131')
    expect(expected.length).toBeLessThan(all.total)
    const actual = await client.caseLawQuery({ ...params, date_from })
    expect(new Set(actual.results.map((r) => r.celex))).toEqual(
      new Set(expected.map((r) => r.celex)),
    )
  }, 60_000)

  it('resolves a localized EUR-Lex link to the same act as its short ELI', async () => {
    expect(
      await client.resolveEliToCelex('https://eur-lex.europa.eu/eli/REG/2016/679/OJ/eng'),
    ).toBe('32016R0679')
  }, 60_000)

  it.each([
    ['C/1999/202/1/oj', '41999A0716(01)'],
    ['http://data.europa.eu/eli/C/2016/101/1/corrigendum/2016-06-01/oj', '52016XC0317(01)R(01)'],
  ])(
    'resolves case-sensitive OJ series C ELI %s',
    async (eli, celex) => {
      expect(await client.resolveEliToCelex(eli)).toBe(celex)
    },
    60_000,
  )

  it('reads the Charter using its literal CELEX', async () => {
    const result = await handleEurlexFetch({
      celex_id: '12016P/TXT',
      language: 'ENG',
      format: 'plain',
      max_chars: 1000,
      offset: 0,
    })
    expect(result.structuredContent?.source_url).toMatch(/12016P%2FTXT$/)
    expect(result.structuredContent?.content).toMatch(/Charter of Fundamental Rights/i)
  }, 60_000)

  it.each(['32022L2555', '32002F0584'])(
    'accepts national measure IDs for %s',
    async (celex_id) => {
      const { results } = await client.transpositionQuery({
        celex_id,
        language: 'ENG',
        limit: 20,
      })
      expect(results.length).toBeGreaterThan(0)
      for (const { celex } of results) {
        expect(metadataInputSchema.parse({ celex_id: celex }).celex_id).toBe(celex)
      }
    },
    60_000,
  )
})
