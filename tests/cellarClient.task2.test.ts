import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CellarClient } from '../src/services/cellarClient.js'

// ---------------------------------------------------------------------------
// Task 2: SPARQL query fixes
//   1. search timeout root cause (no ORDER BY, oversampled LIMIT, client sort)
//   2. L4 filtered-type BIND
//   3. EuroVoc label precision (language + deterministic order)
//   4. citations `both` balance (two directional queries + counts)
//   5. consolidated CELEX anchored-regex matching
// ---------------------------------------------------------------------------

const mockFetch = vi.fn()

beforeEach(() => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
})

function sparqlBody(callIndex: number): string {
  return mockFetch.mock.calls[callIndex][1].body as string
}

// ===========================================================================
// 1. Search timeout root cause
// ===========================================================================
describe('buildSparqlQuery() – search timeout fix', () => {
  const baseParams = {
    query: 'data protection',
    resource_type: 'any' as const,
    language: 'DEU',
    limit: 10,
  }

  it('T2-1a – contains no ORDER BY (streaming abort instead of full materialization)', () => {
    const client = new CellarClient()
    const sparql = client.buildSparqlQuery(baseParams)
    expect(sparql).not.toContain('ORDER BY')
  })

  it('T2-1b – oversamples LIMIT to min(limit*3, 150)', () => {
    const client = new CellarClient()
    // limit 10 -> 30
    expect(client.buildSparqlQuery({ ...baseParams, limit: 10 })).toContain('LIMIT 30')
    // limit 60 -> capped at 150
    expect(client.buildSparqlQuery({ ...baseParams, limit: 60 })).toContain('LIMIT 150')
    // limit 5 -> 15
    expect(client.buildSparqlQuery({ ...baseParams, limit: 5 })).toContain('LIMIT 15')
  })
})

describe('sparqlQuery() – client-side date sort + slice', () => {
  it('T2-1c – sorts by date desc (empty dates last), dedups, slices to limit', async () => {
    const body = {
      results: {
        bindings: [
          { work: { value: 'w1' }, celex: { value: 'C1' }, title: { value: 'T1' }, date: { value: '2020-01-01' }, resType: { value: 'REG' } },
          // no date -> should end up last, then dropped by slice
          { work: { value: 'w2' }, celex: { value: 'C2' }, title: { value: 'T2' }, resType: { value: 'REG' } },
          { work: { value: 'w3' }, celex: { value: 'C3' }, title: { value: 'T3' }, date: { value: '2023-05-05' }, resType: { value: 'REG' } },
          { work: { value: 'w4' }, celex: { value: 'C4' }, title: { value: 'T4' }, date: { value: '2021-07-07' }, resType: { value: 'REG' } },
        ],
      },
    }
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body })

    const client = new CellarClient()
    const { results } = await client.sparqlQuery('x', { limit: 3 })

    expect(results.map((r) => r.celex)).toEqual(['C3', 'C4', 'C1'])
  })

  it('T2-1d – dedup keeps the newest occurrence per CELEX after sorting', async () => {
    const body = {
      results: {
        bindings: [
          { work: { value: 'w1' }, celex: { value: 'DUP' }, title: { value: 'Old' }, date: { value: '2019-01-01' }, resType: { value: 'DIR' } },
          { work: { value: 'w2' }, celex: { value: 'DUP' }, title: { value: 'New' }, date: { value: '2024-01-01' }, resType: { value: 'REG' } },
        ],
      },
    }
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body })

    const client = new CellarClient()
    const { results } = await client.sparqlQuery('x', { limit: 10 })

    expect(results).toHaveLength(1)
    expect(results[0].type).toBe('REG') // the 2024 entry wins after date-desc sort
  })
})

// ===========================================================================
// 2. L4 filtered-type BIND
// ===========================================================================
describe('buildSparqlQuery() – filtered resource type binding', () => {
  const baseParams = {
    query: 'x',
    resource_type: 'REG' as const,
    language: 'DEU',
    limit: 10,
  }

  it('T2-2a – binds the filtered type directly, not via ?resTypeUri', () => {
    const client = new CellarClient()
    const sparql = client.buildSparqlQuery(baseParams)

    expect(sparql).toContain('BIND("REG" AS ?resType)')
    // The generic URI-extraction binding must not appear when a type is filtered
    expect(sparql).not.toContain('?resTypeUri')
  })

  it('T2-2b – uses the generic ?resTypeUri binding for resource_type=any', () => {
    const client = new CellarClient()
    const sparql = client.buildSparqlQuery({ ...baseParams, resource_type: 'any' })

    expect(sparql).toContain('?resTypeUri')
    expect(sparql).toContain('BIND(REPLACE(STR(?resTypeUri)')
    expect(sparql).not.toContain('BIND("any" AS ?resType)')
  })
})

// ===========================================================================
// 3. EuroVoc label precision
// ===========================================================================
describe('resolveEurovocLabel() – language + deterministic order', () => {
  it('T2-3a – filters label language to the request language lowercase code', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [{ concept: { value: 'http://eurovoc.europa.eu/1' } }] } }),
    })
    const client = new CellarClient()
    await client.resolveEurovocLabel('Datenschutz', 'DEU')

    const body = sparqlBody(1)
    expect(body).toContain('FILTER(LANG(?label) = "de")')
  })

  it('T2-3b – orders concepts with exact case-insensitive matches first', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [] } }))
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [{ concept: { value: 'http://eurovoc.europa.eu/1' } }] } }),
    })
    const client = new CellarClient()
    await client.resolveEurovocLabel('data protection', 'ENG')

    const body = sparqlBody(1)
    expect(body).toContain('ORDER BY DESC(MAX(IF(LCASE(STR(?label)) = LCASE("data protection"), 1, 0))) ?concept')
    expect(body).toContain('LIMIT 2')
    // Still namespace-scoped for performance
    expect(body).toContain('STRSTARTS(STR(?concept), "http://eurovoc.europa.eu/")')
  })
})

// ===========================================================================
// 4. Citations `both` balance
// ===========================================================================
describe('citationsQuery() – both-direction split', () => {
  function citesResponse() {
    return {
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            { celex: { value: '32016R0679' }, title: { value: 'GDPR' }, date: { value: '2016-04-27' }, resType: { value: 'REG' }, rel: { value: 'cites' } },
            { celex: { value: '31995L0046' }, title: { value: 'DPD' }, date: { value: '1995-10-24' }, resType: { value: 'DIR' }, rel: { value: 'based_on' } },
          ],
        },
      }),
    }
  }
  function citedByResponse() {
    return {
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            { celex: { value: '32023R1234' }, title: { value: 'Later' }, date: { value: '2023-01-01' }, resType: { value: 'REG' }, rel: { value: 'cited_by' } },
          ],
        },
      }),
    }
  }

  it('T2-4a – fetches one extra row per side of the split to detect truncation', async () => {
    mockFetch.mockResolvedValueOnce(citesResponse()).mockResolvedValueOnce(citedByResponse())

    const client = new CellarClient()
    const result = await client.citationsQuery('32024R1689', 'DEU', 'both', 20)

    expect(mockFetch).toHaveBeenCalledTimes(2)
    // cites-side query first, cited_by-side second
    expect(sparqlBody(0)).toContain('BIND("cites" AS ?rel)')
    expect(sparqlBody(0)).toContain('LIMIT 11')
    expect(sparqlBody(1)).toContain('BIND("cited_by" AS ?rel)')
    expect(sparqlBody(1)).toContain('LIMIT 11')

    // merged: cites-side entries first, then cited_by-side
    expect(result.citations.map((c) => c.celex)).toEqual(['32016R0679', '31995L0046', '32023R1234'])
    expect(result.total).toBe(3)
    expect(result.counts).toEqual({ cites: 2, cited_by: 1 })
  })

  it('T2-4b – splits an odd limit as ceil/floor', async () => {
    mockFetch.mockResolvedValueOnce(citesResponse()).mockResolvedValueOnce(citedByResponse())

    const client = new CellarClient()
    await client.citationsQuery('32024R1689', 'DEU', 'both', 21)

    expect(sparqlBody(0)).toContain('LIMIT 12') // ceil(21/2) + 1
    expect(sparqlBody(1)).toContain('LIMIT 11') // floor(21/2) + 1
  })

  it('marks both directions truncated at limit 1 when matches were omitted on both sides', async () => {
    mockFetch.mockResolvedValueOnce(citesResponse()).mockResolvedValueOnce(citedByResponse())
    const result = await new CellarClient().citationsQuery('32016R0679', 'ENG', 'both', 1)

    expect(sparqlBody(1)).toContain('LIMIT 2')
    expect(result.total).toBe(1)
    expect(result.counts).toEqual({ cites: 1, cited_by: 0 })
    expect(result.truncated).toEqual({ cites: true, cited_by: true })
  })

  it('returns an incoming match at limit 1 when there is no outgoing match', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })
      .mockResolvedValueOnce(citedByResponse())
    const result = await new CellarClient().citationsQuery('32016R0679', 'ENG', 'both', 1)

    expect(result.counts).toEqual({ cites: 0, cited_by: 1 })
    expect(result.truncated).toEqual({ cites: false, cited_by: false })
  })

  it('groups by CELEX and relation before LIMIT and drops any remaining duplicate edges', async () => {
    const [row] = (await citesResponse().json()).results.bindings
    const bindings = [row, { ...row, title: { value: 'Variant' } }, { ...row, rel: { value: 'amends' } }]
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings } }) })
    const result = await new CellarClient().citationsQuery('32024R1689', 'ENG', 'cites', 2)

    expect(sparqlBody(0)).toMatch(/GROUP BY \?celex \?rel\s+ORDER BY DESC\(\?date\) \?celex \?rel\s+LIMIT 3/)
    expect(result.citations.map(c => c.relationship)).toEqual(['cites', 'amends'])
    expect(result.truncated).toEqual({ cites: false, cited_by: null })
  })

  it('T2-4c – single-direction cites: one call, counts.cited_by = 0', async () => {
    mockFetch.mockResolvedValueOnce(citesResponse())

    const client = new CellarClient()
    const result = await client.citationsQuery('32024R1689', 'DEU', 'cites', 20)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(result.counts).toEqual({ cites: 2, cited_by: 0 })
  })

  it('T2-4d – single-direction cited_by: one call, counts.cites = 0', async () => {
    mockFetch.mockResolvedValueOnce(citedByResponse())

    const client = new CellarClient()
    const result = await client.citationsQuery('32024R1689', 'DEU', 'cited_by', 20)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(result.counts).toEqual({ cites: 0, cited_by: 1 })
  })
})

// ===========================================================================
// 5. Consolidated CELEX lookup: anchored on the base act, filtered client-side
// ===========================================================================
describe('findConsolidatedCelex() – anchored lookup', () => {
  it('T2-5a – anchors on the base act via act_consolidated_consolidates_resource_legal, no REGEX scan', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [{ celex: { value: '02024R1689-20240712' } }] } }),
    })

    const client = new CellarClient()
    await client.findConsolidatedCelex('reg', 2024, 1689)

    const body = sparqlBody(0)
    // A REGEX over every CELEX literal in Cellar times out live (2026-12-03);
    // the query must start from the base act's exact typed CELEX literal instead.
    expect(body).toContain('PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>')
    expect(body).toContain('?base cdm:resource_legal_id_celex "32024R1689"^^xsd:string .')
    expect(body).not.toContain('FILTER(STR(?baseCelex)')
    expect(body).toContain('?cons cdm:act_consolidated_consolidates_resource_legal+ ?base .')
    expect(body).toContain('FILTER(STRSTARTS(STR(?celex), "02024R1689"))')
    expect(body).not.toContain('REGEX')
    expect(body).not.toContain('DISTINCT')
    expect(body).toContain('ORDER BY DESC(?celex)')
    expect(body).not.toContain('LIMIT')
  })

  it('T2-5b – zero-pads the number to 4 digits in base and prefix', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [] } }),
    })

    const client = new CellarClient()
    await client.findConsolidatedCelex('reg', 2016, 679)

    expect(sparqlBody(0)).toContain('?base cdm:resource_legal_id_celex "32016R0679"^^xsd:string .')
    expect(sparqlBody(0)).toContain('FILTER(STRSTARTS(STR(?celex), "02016R0679"))')
  })

  it('T2-5c – drops a longer document number and other acts\' consolidations client-side', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            { celex: { value: '02016R06791-20200101' } },
            { celex: { value: '02016R0679-20160504' } },
            { celex: { value: '02016R0679' } },
            { celex: { value: '02013L0034-20270130' } },
          ],
        },
      }),
    })

    const client = new CellarClient()
    expect(await client.listConsolidatedCelexes('reg', 2016, 679)).toEqual([
      '02016R0679-20160504',
      '02016R0679',
    ])
  })
})
