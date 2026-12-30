import { describe, it, expect, vi, beforeEach } from 'vitest'
import { caseLawOutputSchema } from '../src/schemas/caseLawSchema.js'
import { runWithSignal } from '../src/services/cancellation.js'
import { CellarClient, hyphenVariants } from '../src/services/cellarClient.js'
import type { CaseLawQueryParams } from '../src/types.js'

const mockFetch = vi.fn()

beforeEach(() => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
})

// Minimal params factory: 'any' court/type, DEU, limit 10 — override per test.
function params(overrides: Partial<CaseLawQueryParams> = {}): CaseLawQueryParams {
  return { court: 'any', type: 'any', language: 'DEU', limit: 10, ...overrides }
}

describe('buildCaseLawQuery()', () => {
  const client = new CellarClient()

  it('CL1 – restricts to the case-law sector (6) via STR filter', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems' }))
    expect(sparql).toContain('cdm:resource_legal_id_sector ?sector')
    expect(sparql).toContain('FILTER(STR(?sector) = "6")')
  })

  it('CL2 – query-only mode: title CONTAINS filter, NO ORDER BY, oversampled LIMIT', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', limit: 10 }))
    expect(sparql).toContain('FILTER(CONTAINS(LCASE(STR(?title)), LCASE("Schrems")))')
    expect(sparql).not.toContain('ORDER BY')
    expect(sparql).toContain('LIMIT 30') // 10 * 3
  })

  it('CL3 – celex_id anchor: typed VALUES CELEX lookup at top and ORDER BY (small result set)', () => {
    const sparql = client.buildCaseLawQuery(params({ celex_id: '62012CJ0131' }))
    expect(sparql).toContain('VALUES ?celex { "62012CJ0131"^^xsd:string }')
    expect(sparql).toContain('?work cdm:resource_legal_id_celex ?celex .')
    expect(sparql.indexOf('VALUES ?celex')).toBeLessThan(
      sparql.indexOf('cdm:work_has_resource-type'),
    )
    expect(sparql).not.toContain('FILTER(STR(?celex)')
    expect(sparql).toContain('ORDER BY DESC(?date)')
  })

  it('CL4 – ecli anchor: typed VALUES ECLI lookup at top and ORDER BY', () => {
    const sparql = client.buildCaseLawQuery(params({ ecli: 'ECLI:EU:C:2014:317' }))
    expect(sparql).toContain('VALUES ?ecli { "ECLI:EU:C:2014:317"^^xsd:string }')
    expect(sparql).toContain('?work cdm:case-law_ecli ?ecli .')
    expect(sparql.indexOf('VALUES ?ecli')).toBeLessThan(
      sparql.indexOf('cdm:work_has_resource-type'),
    )
    expect(sparql).not.toContain('FILTER(STR(?ecli)')
    expect(sparql).toContain('ORDER BY DESC(?date)')
  })

  it('CL5 – without an ecli input, ECLI is fetched OPTIONALly for output', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems' }))
    expect(sparql).toContain('OPTIONAL { ?work cdm:case-law_ecli ?ecli . }')
  })

  it('CL6 – related_celex uses the interpretes relation and anchors on the act via typed CELEX literal', () => {
    const sparql = client.buildCaseLawQuery(params({ related_celex: '32016R0679' }))
    expect(sparql).toContain('?act cdm:resource_legal_id_celex "32016R0679"^^xsd:string .')
    expect(sparql).not.toContain('FILTER(STR(?actCelex)')
    expect(sparql).toContain('cdm:case-law_interpretes_resource_legal ?act')
    expect(sparql).toContain('ORDER BY DESC(?date)')
  })

  it('CL7 – type filter binds the resource-type URI and BINDs ?resType', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', type: 'JUDG' }))
    expect(sparql).toContain('resource-type/JUDG')
    expect(sparql).toContain('BIND("JUDG" AS ?resType)')
  })

  it('CL8 – type=any derives ?resType from the URI', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', type: 'any' }))
    expect(sparql).toContain('?work cdm:work_has_resource-type ?resTypeUri')
    expect(sparql).toContain('BIND(REPLACE(STR(?resTypeUri), "^.*/", "") AS ?resType)')
  })

  it('CL9 – court=COURT_JUSTICE maps to corporate-body/CJ', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', court: 'COURT_JUSTICE' }))
    expect(sparql).toContain('corporate-body/CJ>')
    expect(sparql).toContain('cdm:work_created_by_agent')
  })

  it('CL10 – court=GENERAL_COURT maps to corporate-body/GCEU', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', court: 'GENERAL_COURT' }))
    expect(sparql).toContain('corporate-body/GCEU>')
  })

  it('CL11 – court=any adds no work_created_by_agent triple', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', court: 'any' }))
    expect(sparql).not.toContain('work_created_by_agent')
  })

  it('CL12 – date_from / date_to add xsd:date filters', () => {
    const sparql = client.buildCaseLawQuery(
      params({ query: 'Schrems', date_from: '2020-01-01', date_to: '2021-12-31' }),
    )
    expect(sparql).toContain('FILTER(?date >= "2020-01-01"^^xsd:date)')
    expect(sparql).toContain('FILTER(?date <= "2021-12-31"^^xsd:date)')
  })

  it('compares ISO days for interpreting judgments before applying the row limit', () => {
    const sparql = client.buildCaseLawQuery(
      params({
        related_celex: '32016R0679',
        date_from: '2023-06-22',
        date_to: '2023-06-30',
        limit: 1,
      }),
    )
    expect(sparql).toContain('FILTER(SUBSTR(STR(?date), 1, 10) >= "2023-06-22")')
    expect(sparql).toContain('FILTER(SUBSTR(STR(?date), 1, 10) <= "2023-06-30")')
    expect(sparql).not.toContain('^^xsd:date')
    expect(sparql).toMatch(/ORDER BY DESC\(\?date\)\nLIMIT 3$/)
  })

  it('CL13 – language code is embedded as the language-authority URI suffix', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems', language: 'POL' }))
    expect(sparql).toContain('authority/language/POL>')
  })

  it('CL14 – combined query + related_celex: both constraints present, anchored ORDER BY', () => {
    const sparql = client.buildCaseLawQuery(
      params({ query: 'Schrems', related_celex: '32016R0679' }),
    )
    expect(sparql).toContain('FILTER(CONTAINS(LCASE(STR(?title)), LCASE("Schrems")))')
    expect(sparql).toContain('cdm:case-law_interpretes_resource_legal ?act')
    expect(sparql).toContain('ORDER BY DESC(?date)')
  })

  it('CL15 – escapes double-quotes in the query term (defense-in-depth)', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'a"b' }))
    expect(sparql).toContain('a\\"b')
    expect(sparql).not.toMatch(/LCASE\("a"b"\)/)
  })

  it('CL16 – escapes double-quotes in celex_id and ecli anchors', () => {
    const sparql = client.buildCaseLawQuery(
      params({ celex_id: '6"x', ecli: 'ECLI:EU:C:2014:317' }),
    )
    expect(sparql).toContain('6\\"x')
  })

  it('CL22 – lowercase ecli input is normalized to uppercase in the SPARQL VALUES block', () => {
    const sparql = client.buildCaseLawQuery(params({ ecli: 'ecli:eu:c:2014:317' }))
    expect(sparql).toContain('VALUES ?ecli { "ECLI:EU:C:2014:317"^^xsd:string }')
    expect(sparql).not.toContain('ecli:eu:c:2014:317')
  })

  it('CL23 – mixed-case ecli input is normalized to uppercase in the SPARQL VALUES block', () => {
    const sparql = client.buildCaseLawQuery(params({ ecli: 'Ecli:Eu:C:2014:317' }))
    expect(sparql).toContain('VALUES ?ecli { "ECLI:EU:C:2014:317"^^xsd:string }')
  })
})

describe('caseLawQuery()', () => {
  it('CL17 – maps bindings to CaseLawEntry with ecli and eurlex_url', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            {
              celex: { type: 'literal', value: '62012CJ0131' },
              ecli: { type: 'literal', value: 'ECLI:EU:C:2014:317' },
              title: { type: 'literal', value: 'Google Spain' },
              date: { type: 'literal', value: '2014-05-13' },
              resType: { type: 'literal', value: 'JUDG' },
            },
          ],
        },
      }),
    })

    const client = new CellarClient()
    const result = await client.caseLawQuery({
      ecli: 'ECLI:EU:C:2014:317',
      court: 'any',
      type: 'any',
      language: 'DEU',
      limit: 10,
    })

    expect(result.total).toBe(1)
    expect(result.results[0].celex).toBe('62012CJ0131')
    expect(result.results[0].ecli).toBe('ECLI:EU:C:2014:317')
    expect(result.results[0].type).toBe('JUDG')
    expect(result.results[0].eurlex_url).toContain('/de/')
    expect(result.results[0].eurlex_url).toContain('CELEX:62012CJ0131')
  })

  it('CL18 – missing ecli/date bindings become empty strings', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            {
              celex: { type: 'literal', value: '62014CN0362' },
              title: { type: 'literal', value: 'Notice' },
              resType: { type: 'literal', value: 'INFO_JUDICIAL' },
            },
          ],
        },
      }),
    })

    const client = new CellarClient()
    const result = await client.caseLawQuery(
      { query: 'Schrems', court: 'any', type: 'any', language: 'ENG', limit: 10 },
    )

    expect(result.results[0].ecli).toBe('')
    expect(result.results[0].date).toBe('')
  })

  it('CL19 – dedups by CELEX (multi-type work) and sorts date-descending', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            // older
            {
              celex: { type: 'literal', value: '62016CJ0498' },
              ecli: { type: 'literal', value: 'ECLI:EU:C:2018:37' },
              title: { type: 'literal', value: 'Schrems v Facebook' },
              date: { type: 'literal', value: '2018-01-25' },
              resType: { type: 'literal', value: 'JUDG' },
            },
            // newer, appears twice (two resource-types on the same work)
            {
              celex: { type: 'literal', value: '62018CJ0311' },
              ecli: { type: 'literal', value: 'ECLI:EU:C:2020:559' },
              title: { type: 'literal', value: 'Schrems II' },
              date: { type: 'literal', value: '2020-07-16' },
              resType: { type: 'literal', value: 'JUDG' },
            },
            {
              celex: { type: 'literal', value: '62018CJ0311' },
              ecli: { type: 'literal', value: 'ECLI:EU:C:2020:559' },
              title: { type: 'literal', value: 'Schrems II' },
              date: { type: 'literal', value: '2020-07-16' },
              resType: { type: 'literal', value: 'CASE_LAW' },
            },
          ],
        },
      }),
    })

    const client = new CellarClient()
    const result = await client.caseLawQuery(
      { query: 'Schrems', court: 'any', type: 'any', language: 'ENG', limit: 10 },
    )

    expect(result.total).toBe(2)
    // newest first
    expect(result.results[0].celex).toBe('62018CJ0311')
    expect(result.results[1].celex).toBe('62016CJ0498')
  })

  it('CL20 – slices to the requested limit after dedup', async () => {
    const bindings = Array.from({ length: 5 }, (_, i) => ({
      celex: { type: 'literal', value: `620${20 + i}CJ000${i}` },
      title: { type: 'literal', value: 'x' },
      date: { type: 'literal', value: `20${20 + i}-01-01` },
      resType: { type: 'literal', value: 'JUDG' },
    }))
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings } }),
    })

    const client = new CellarClient()
    const result = await client.caseLawQuery(
      { query: 'x', court: 'any', type: 'any', language: 'ENG', limit: 2 },
    )
    expect(result.results).toHaveLength(2)
    expect(result.total).toBe(2)
  })

  it('CL21 – empty bindings yield an empty result', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [] } }),
    })
    const client = new CellarClient()
    const result = await client.caseLawQuery(
      { query: 'zzznope', court: 'any', type: 'any', language: 'DEU', limit: 10 },
    )
    expect(result.total).toBe(0)
    expect(result.results).toEqual([])
  })

  it('CL24 – caseLawQuery() sends the uppercase ECLI in the SPARQL request body given lowercase input', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [] } }),
    })
    const client = new CellarClient()
    await client.caseLawQuery({
      ecli: 'ecli:eu:c:2014:317',
      court: 'any',
      type: 'any',
      language: 'DEU',
      limit: 10,
    })
    const [, options] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(options.body).toContain('VALUES ?ecli { "ECLI:EU:C:2014:317"^^xsd:string }')
    expect(options.body).not.toContain('ecli:eu:c:2014:317')
  })
})

// ===========================================================================
// Issue #87 — case-number queries must not depend on the hyphen character
// ===========================================================================
describe('buildCaseLawQuery() – hyphen-insensitive title query (issue #87)', () => {
  const client = new CellarClient()
  const ASCII = '-'
  const HYPHEN = '‐'
  const NB_HYPHEN = '‑'

  const containsClause = (text: string) => `CONTAINS(LCASE(STR(?title)), LCASE("${text}"))`

  it('CL-H1 – an ASCII hyphen query also matches U+2010 and U+2011 titles', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'C-131/12' }))
    expect(sparql).toContain(
      `FILTER(${containsClause(`C${ASCII}131/12`)} || ${containsClause(`C${HYPHEN}131/12`)} || ${containsClause(`C${NB_HYPHEN}131/12`)})`,
    )
  })

  it('CL-H2 – a non-breaking-hyphen query (U+2011) also matches the ASCII form', () => {
    const sparql = client.buildCaseLawQuery(params({ query: `C${NB_HYPHEN}311/18` }))
    expect(sparql).toContain(containsClause(`C${ASCII}311/18`))
    expect(sparql).toContain(containsClause(`C${NB_HYPHEN}311/18`))
  })

  it('CL-H3 – every hyphen in the query is replaced uniformly', () => {
    const sparql = client.buildCaseLawQuery(params({ query: `C-${NB_HYPHEN}x` }))
    expect(sparql).toContain(containsClause('C--x'))
    expect(sparql).toContain(containsClause(`C${NB_HYPHEN}${NB_HYPHEN}x`))
    expect(sparql).not.toContain(containsClause(`C-${NB_HYPHEN}x`))
  })

  it('CL-H4 – a query without a hyphen keeps the single CONTAINS filter', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'Schrems' }))
    expect(sparql).toContain(`FILTER(${containsClause('Schrems')})`)
    expect(sparql).not.toContain('||')
  })

  it('CL-H5 – variants are still SPARQL-escaped', () => {
    const sparql = client.buildCaseLawQuery(params({ query: 'C-1/"x' }))
    expect(sparql).toContain(containsClause('C-1/\\"x'))
    expect(sparql).toContain(containsClause(`C${NB_HYPHEN}1/\\"x`))
  })
})

describe('hyphenVariants()', () => {
  it('HV1 – returns the input unchanged when it holds no hyphen', () => {
    expect(hyphenVariants('Schrems')).toEqual(['Schrems'])
  })

  it('HV2 – returns one variant per hyphen character, ASCII first', () => {
    expect(hyphenVariants('C‑131/12')).toEqual(['C-131/12', 'C‐131/12', 'C‑131/12'])
  })
})

describe('provision filter (#89)', () => {
  const client = new CellarClient()

  // One SPARQL row of the provision query: a ruling with its grouped hits
  // ("how|code|paragraphs").
  function ruling(celex: string, date: string, hits: string[], resType = 'JUDG') {
    return {
      celex: { type: 'literal', value: celex },
      title: { type: 'literal', value: `Ruling ${celex}` },
      date: { type: 'literal', value: date },
      resType: { type: 'literal', value: resType },
      hits: { type: 'literal', value: hits.join(';') },
    }
  }

  function mockRows(rows: ReturnType<typeof ruling>[]) {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: rows } }) })
  }

  it('PF1 – anchors a per-CELEX subquery on the act and both annotated relations (#89, #104)', () => {
    const sparql = client.buildCaseLawQuery(
      params({ related_celex: '32016R0679', provision: '17(1)(b)' }),
    )
    expect(sparql).toContain(
      'SELECT ?celex (GROUP_CONCAT(DISTINCT ?hit; separator=";") AS ?hits) WHERE {',
    )
    expect(sparql).toContain('?act cdm:resource_legal_id_celex "32016R0679"^^xsd:string .')
    expect(sparql).toContain(
      '(cdm:case-law_interpretes_resource_legal annot:reference_to_modified_location "interprets")',
    )
    expect(sparql).toContain('(cdm:work_cites_work annot:fragment_cited_target "cites")')
    expect(sparql).toContain(
      '?ax owl:annotatedTarget ?act ; owl:annotatedProperty ?rel ; owl:annotatedSource ?srcWork ; ?ann ?prov .',
    )
    expect(sparql).toContain(
      'FILTER(REGEX(STR(?prov), "^A0*17(PT|P)0*1((SNT|L)[0-9]+)*(PT|L)B([^A-Z]|L[0-9]|PT|SNT|$)"))',
    )
    expect(sparql).toContain('OPTIONAL { ?ax annot:fragment_citing_source ?paras . }')
    expect(sparql).toContain(
      'BIND(CONCAT(?how, "|", STR(?prov), "|", COALESCE(STR(?paras), "")) AS ?hit)',
    )
    // Only case law counts toward the inner cap, mapped to ?celex so tags sitting on a
    // single-language duplicate work still join the multilingual work's expression (#104).
    expect(sparql).toContain('?srcWork cdm:resource_legal_id_sector ?anchorSector .')
    expect(sparql).toContain('FILTER(STR(?anchorSector) = "6")')
    expect(sparql).toContain('?srcWork cdm:resource_legal_id_celex ?celex .')
    // Grouped per CELEX, with an inner LIMIT that keeps Virtuoso from inlining
    // the anchor (timeout with type=JUDG).
    expect(sparql).toMatch(/      \} GROUP BY \?celex LIMIT 5000\n    \}/)
    // Outer query joins ?work through ?celex rather than sharing the inner ?srcWork URI.
    const subqueryMatch = /\{\n      SELECT \?celex[\s\S]*?LIMIT 5000\n    \}/.exec(sparql)
    expect(subqueryMatch).not.toBeNull()
    expect(subqueryMatch![0]).not.toContain('?work')
    expect(sparql).toContain('?work cdm:resource_legal_id_celex ?celex .')
    expect(sparql).toContain('PREFIX annot: <http://publications.europa.eu/ontology/annotation#>')
    expect(sparql).toContain('PREFIX owl: <http://www.w3.org/2002/07/owl#>')
  })

  it('PF2 – replaces the plain interprets anchor, fetches all rows without ?work, no ORDER BY', () => {
    const sparql = client.buildCaseLawQuery(
      params({ related_celex: '32016R0679', provision: '17', limit: 5 }),
    )
    expect(sparql).not.toContain('?actCelex')
    expect(sparql).not.toContain('ORDER BY')
    expect(sparql).toMatch(/\nLIMIT 10000$/)
    expect(sparql).toContain('SELECT DISTINCT ?celex ?ecli ?title ?date ?resType ?hits WHERE {')
  })

  it('PF3 – the subquery comes before the type/court filters', () => {
    const sparql = client.buildCaseLawQuery(
      params({
        related_celex: '32016R0679',
        provision: '17',
        type: 'JUDG',
        court: 'COURT_JUSTICE',
      }),
    )
    expect(sparql.indexOf('owl:annotatedTarget')).toBeLessThan(sparql.indexOf('resource-type/JUDG'))
    expect(sparql.indexOf('owl:annotatedTarget')).toBeLessThan(
      sparql.indexOf('corporate-body/CJ'),
    )
  })

  it('PF4 – an unparseable provision, or one without related_celex, throws before any request', () => {
    expect(() =>
      client.buildCaseLawQuery(params({ related_celex: '32016R0679', provision: 'xyz' })),
    ).toThrow('Unrecognised provision "xyz".')
    expect(() => client.buildCaseLawQuery(params({ query: 'Schrems', provision: '17' }))).toThrow(
      'provision requires related_celex',
    )
  })

  it('PF5 – aggregates hits per ruling and ranks subject > discussed > mentioned', async () => {
    mockRows([
      // mentioned: one paragraph, newest
      ruling('62023CJ0416', '2025-01-09', ['cites|A17|N 45']),
      // discussed: several paragraphs across two provision codes
      ruling('62023CJ0046', '2024-03-14', ['cites|A17P1|N 8 20 24', 'cites|A17P1LD|N 38']),
      // subject via paragraph 1, no interprets tag
      ruling('62023CJ0200', '2024-10-04', ['cites|A17|N 1 22 46']),
      // subject via interprets tag (no paragraphs), plus a cites hit
      ruling('62020CJ0460', '2022-12-08', ['interprets|A17P3LA|', 'cites|A17P3LA|N 1 26 34 - 36']),
    ])

    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '17' }),
    )

    expect(result.results.map((r) => r.celex)).toEqual([
      '62020CJ0460', // subject, 5 paragraphs
      '62023CJ0200', // subject, 3 paragraphs
      '62023CJ0046', // discussed
      '62023CJ0416', // mentioned
    ])
    expect(result.total).toBe(4)
    expect(result.total_matched).toBe(4)
    expect(result.truncated).toBe(false)
    expect(result.results[0].provision_match).toEqual({
      relevance: 'subject',
      relations: ['interprets', 'cites'],
      provisions: ['A17P3LA'],
      citing_paragraphs: [1, 26, 34, 35, 36],
    })
    expect(result.results[2].provision_match).toEqual({
      relevance: 'discussed',
      relations: ['cites'],
      provisions: ['A17P1', 'A17P1LD'],
      citing_paragraphs: [8, 20, 24, 38],
    })
    expect(result.results[3].provision_match?.relevance).toBe('mentioned')
  })

  it('PF6 – a hit without citing paragraphs is "mentioned"; a ruling repeated per type merges; ties sort by date', async () => {
    mockRows([
      ruling('62019CJ0001', '2020-01-01', ['cites|A17|']),
      ruling('62021CJ0001', '2022-01-01', ['cites|A17|']),
      ruling('62021CJ0001', '2022-01-01', ['cites|A17|'], 'ORDER'),
    ])

    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '17' }),
    )

    expect(result.results.map((r) => r.celex)).toEqual(['62021CJ0001', '62019CJ0001'])
    expect(result.results[0].provision_match).toEqual({
      relevance: 'mentioned',
      relations: ['cites'],
      provisions: ['A17'],
      citing_paragraphs: [],
    })
  })

  it('PF7 – slices the ranked list to limit; total_matched keeps the full count', async () => {
    mockRows([
      ruling('62020CJ0001', '2020-01-01', ['cites|A17|N 5']),
      ruling('62021CJ0001', '2021-01-01', ['interprets|A17|']),
      ruling('62022CJ0001', '2022-01-01', ['cites|A17|N 5 6']),
    ])

    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '17', limit: 2 }),
    )

    expect(result.results.map((r) => r.celex)).toEqual(['62021CJ0001', '62022CJ0001'])
    expect(result.total).toBe(2)
    expect(result.total_matched).toBe(3)
  })

  it('PF8 – without provision, entries carry no provision_match and no match counts', async () => {
    mockRows([ruling('62020CJ0001', '2020-01-01', ['cites|A17|N 5'])])
    const result = await client.caseLawQuery(params({ related_celex: '32016R0679' }))
    expect(result.results[0].provision_match).toBeUndefined()
    expect(result.total_matched).toBeUndefined()
    expect(result.truncated).toBeUndefined()
  })

  it('PF9 – reaching the row cap sets truncated', async () => {
    const rows = Array.from({ length: 10000 }, (_, i) =>
      ruling(`6${String(i).padStart(4, '0')}CJ0001`, '2020-01-01', ['cites|A17|N 5']),
    )
    mockRows(rows)
    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '17' }),
    )
    expect(result.truncated).toBe(true)
    expect(result.total_matched).toBe(10000)
  })

  it('PF10 – malformed hits are skipped', async () => {
    mockRows([ruling('62020CJ0001', '2020-01-01', ['', 'cites', 'cites|A17|N 5'])])
    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '17' }),
    )
    expect(result.results[0].provision_match?.provisions).toEqual(['A17'])
  })

  it('PF11 – merging duplicate CELEX rows picks the title deterministically (longer, then lexicographic) (#104)', async () => {
    const shortRow = {
      ...ruling('62021CJ0667', '2023-12-21', ['cites|A06P1|N 1']),
      title: { type: 'literal', value: 'Urteil des Gerichtshofs vom 21. Dezember 2023.' },
    }
    const longRow = {
      ...ruling('62021CJ0667', '2023-12-21', ['cites|A06P1|N 1']),
      title: {
        type: 'literal',
        value: 'Urteil des Gerichtshofs vom 21. Dezember 2023. Vorabentscheidungsersuchen des BAG.',
      },
    }

    // Order-independent: longer title wins whether it arrives first or second.
    mockRows([shortRow, longRow])
    const r1 = await client.caseLawQuery(params({ related_celex: '32016R0679', provision: '6(1)' }))
    mockRows([longRow, shortRow])
    const r2 = await client.caseLawQuery(params({ related_celex: '32016R0679', provision: '6(1)' }))
    expect(r1.results[0].title).toBe(longRow.title.value)
    expect(r2.results[0].title).toBe(longRow.title.value)

    // Equal-length tie-break: lexicographically smaller title wins in either order.
    const tieA = { ...shortRow, title: { type: 'literal', value: 'Case A title' } }
    const tieB = { ...shortRow, title: { type: 'literal', value: 'Case B title' } }
    mockRows([tieB, tieA])
    const r3 = await client.caseLawQuery(params({ related_celex: '32016R0679', provision: '6(1)' }))
    mockRows([tieA, tieB])
    const r4 = await client.caseLawQuery(params({ related_celex: '32016R0679', provision: '6(1)' }))
    expect(r3.results[0].title).toBe('Case A title')
    expect(r4.results[0].title).toBe('Case A title')
  })

  it('PF12 – provision query omits SPARQL date FILTERs so Virtuoso cannot drop rulings (#107)', () => {
    const sparql = client.buildCaseLawQuery(
      params({
        related_celex: '32016R0679',
        provision: '6',
        type: 'JUDG',
        date_from: '2019-01-01',
        date_to: '2023-06-30',
      }),
    )
    expect(sparql).toContain('OPTIONAL { ?work cdm:work_date_document ?date . }')
    expect(sparql).not.toContain('FILTER(?date >=')
    expect(sparql).not.toContain('FILTER(?date <=')
  })

  it('PF13 – provision query applies date_from / date_to client-side (inclusive, excludes undated) (#107)', async () => {
    const rows = [
      ruling('62017CJ0496', '2019-01-16', ['interprets|A06P1|']),
      ruling('62021CJ0579', '2023-06-30', ['cites|A06P1|N 1']), // exact upper bound
      ruling('62021CJ0580', '2023-06-30Z', ['cites|A06P1|N 2 3']), // boundary with tz suffix
      ruling('62023CJ0001', '2023-07-01', ['interprets|A06P1|']), // outside date_to
      ruling('62018CJ0001', '2018-12-31', ['cites|A06P1|N 1']), // outside date_from
      {
        celex: { type: 'literal', value: '62020CJ9999' },
        title: { type: 'literal', value: 'Undated ruling' },
        resType: { type: 'literal', value: 'JUDG' },
        hits: { type: 'literal', value: 'cites|A06P1|N 5' },
      },
    ]

    // date_to only: includes <= 2023-06-30 (4 rulings), excludes 2023-07-01 and undated.
    // Ranking order among the 4: subject (1 para) newest-first [62021CJ0579, 62018CJ0001],
    // then subject (0 paras) [62017CJ0496], then discussed [62021CJ0580].
    mockRows(rows as ReturnType<typeof ruling>[])
    const toOnly = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30', limit: 2 }),
    )
    expect(toOnly.total_matched).toBe(4)
    expect(toOnly.total).toBe(2)
    expect(toOnly.truncated).toBe(false)
    expect(toOnly.results.map((r) => r.celex)).toEqual(['62021CJ0579', '62018CJ0001'])

    // date_from only: includes >= 2023-06-30, excludes earlier and undated
    mockRows(rows as ReturnType<typeof ruling>[])
    const fromOnly = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_from: '2023-06-30', limit: 50 }),
    )
    expect(fromOnly.total_matched).toBe(3)
    expect(fromOnly.results.map((r) => r.celex).sort()).toEqual([
      '62021CJ0579',
      '62021CJ0580',
      '62023CJ0001',
    ])

    // Both date_from and date_to
    mockRows(rows as ReturnType<typeof ruling>[])
    const window = await client.caseLawQuery(
      params({
        related_celex: '32016R0679',
        provision: '6',
        date_from: '2019-01-16',
        date_to: '2023-06-30',
        limit: 50,
      }),
    )
    expect(window.total_matched).toBe(3)
    expect(window.results.map((r) => r.celex).sort()).toEqual([
      '62017CJ0496',
      '62021CJ0579',
      '62021CJ0580',
    ])

    // Without any date filter, undated rulings are still kept
    mockRows(rows as ReturnType<typeof ruling>[])
    const unfiltered = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', limit: 50 }),
    )
    expect(unfiltered.total_matched).toBe(6)
    expect(unfiltered.results.map((r) => r.celex)).toContain('62020CJ9999')
  })

  it('PF14 – truncated reflects pre-date-filter cap even when date filtering narrows the result (#107)', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) =>
      ruling(
        `6${String(i).padStart(4, '0')}CJ0001`,
        i === 0 ? '2023-01-15' : '2025-01-01',
        ['cites|A06|N 5'],
      ),
    )
    mockRows(rows)
    const result = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30' }),
    )
    expect(result.total_matched).toBe(1)
    expect(result.total).toBe(1)
    expect(result.truncated).toBe(true)
  })

  it('PF15 – merging duplicate CELEX rows preserves non-empty date/ecli regardless of row order (#107)', async () => {
    const undated = {
      celex: { type: 'literal', value: '62021CJ0579' },
      title: { type: 'literal', value: 'Longer sibling title for 62021CJ0579' },
      resType: { type: 'literal', value: 'JUDG' },
      hits: { type: 'literal', value: 'cites|A06P1|N 1' },
    }
    const dated = {
      celex: { type: 'literal', value: '62021CJ0579' },
      ecli: { type: 'literal', value: 'ECLI:EU:C:2023:501' },
      title: { type: 'literal', value: 'Short title' },
      date: { type: 'literal', value: '2023-06-22' },
      resType: { type: 'literal', value: 'JUDG' },
      hits: { type: 'literal', value: 'cites|A06P1|N 1' },
    }

    mockRows([undated, dated] as ReturnType<typeof ruling>[])
    const r1 = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30' }),
    )
    mockRows([dated, undated] as ReturnType<typeof ruling>[])
    const r2 = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30' }),
    )

    for (const r of [r1, r2]) {
      expect(r.total_matched).toBe(1)
      expect(r.results[0].date).toBe('2023-06-22')
      expect(r.results[0].ecli).toBe('ECLI:EU:C:2023:501')
      expect(r.results[0].title).toBe('Longer sibling title for 62021CJ0579')
    }

    // Two distinct non-empty dates / ECLIs also resolve deterministically (earliest date, smallest ECLI).
    const later = {
      ...dated,
      date: { type: 'literal', value: '2023-07-01' },
      ecli: { type: 'literal', value: 'ECLI:EU:C:2023:502' },
    }
    mockRows([later, dated] as ReturnType<typeof ruling>[])
    const r3 = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30' }),
    )
    mockRows([dated, later] as ReturnType<typeof ruling>[])
    const r4 = await client.caseLawQuery(
      params({ related_celex: '32016R0679', provision: '6', date_to: '2023-06-30' }),
    )
    for (const r of [r3, r4]) {
      expect(r.total_matched).toBe(1)
      expect(r.results[0].date).toBe('2023-06-22')
      expect(r.results[0].ecli).toBe('ECLI:EU:C:2023:501')
    }
  })
})

// ===========================================================================
// Issue #97 — resolve case-number query via CELEX VALUES before title scan
// ===========================================================================
describe('case-number CELEX fast-path (#97)', () => {
  const client = new CellarClient()

  function mockBindings(bindings: Record<string, { type: string; value: string }>[]) {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings } }),
    })
  }

  it('CL-CN1 – buildCaseLawQuery with candidateCelexes uses typed VALUES at top, drops CONTAINS, and adds ORDER BY', () => {
    const sparql = client.buildCaseLawQuery(
      params({ query: 'C-131/12', type: 'any', court: 'any', date_from: '2014-01-01' }),
      ['62012CJ0131', '62012CO0131', '62012CC0131'],
    )
    expect(sparql).toContain(
      'VALUES ?celex { "62012CJ0131"^^xsd:string "62012CO0131"^^xsd:string "62012CC0131"^^xsd:string }',
    )
    expect(sparql).toContain('?work cdm:resource_legal_id_celex ?celex .')
    // VALUES must sit before the resource-type / sector patterns so Virtuoso drives from it.
    expect(sparql.indexOf('VALUES ?celex')).toBeLessThan(
      sparql.indexOf('cdm:work_has_resource-type'),
    )
    // No duplicate celex triple and no title CONTAINS scan.
    expect(sparql.match(/\?work cdm:resource_legal_id_celex \?celex \./g)).toHaveLength(1)
    expect(sparql).not.toContain('CONTAINS(')
    expect(sparql).toContain('ORDER BY DESC(?date)')
    expect(sparql).toContain('FILTER(?date >= "2014-01-01"^^xsd:date)')
  })

  it('CL-CN2 – caseLawQuery resolves C-131/12 via VALUES in a single request when found', async () => {
    mockBindings([
      {
        celex: { type: 'literal', value: '62012CJ0131' },
        ecli: { type: 'literal', value: 'ECLI:EU:C:2014:317' },
        title: { type: 'literal', value: 'Google Spain' },
        date: { type: 'literal', value: '2014-05-13' },
        resType: { type: 'literal', value: 'JUDG' },
      },
      {
        celex: { type: 'literal', value: '62012CC0131' },
        ecli: { type: 'literal', value: 'ECLI:EU:C:2013:424' },
        title: { type: 'literal', value: 'Opinion of AG Jääskinen' },
        date: { type: 'literal', value: '2013-06-25' },
        resType: { type: 'literal', value: 'OPIN_AG' },
      },
    ])

    const result = await client.caseLawQuery(params({ query: 'C-131/12', language: 'ENG' }))

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [, options] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(options.body).toContain('VALUES ?celex {')
    expect(options.body).toContain('"62012CJ0131"^^xsd:string')
    expect(options.body).toContain('"62012CO0131"^^xsd:string')
    expect(options.body).toContain('"62012CC0131"^^xsd:string')
    expect(options.body).toContain('"62012CP0131"^^xsd:string')
    expect(options.body).not.toContain('CONTAINS(')
    expect(result.total).toBe(2)
    expect(result.results.map((r) => r.celex)).toEqual(['62012CJ0131', '62012CC0131'])
  })

  it('CL-CN3 – honours type filter by narrowing candidate CELEX IDs', async () => {
    mockBindings([
      {
        celex: { type: 'literal', value: '62012CJ0131' },
        title: { type: 'literal', value: 'Google Spain' },
        date: { type: 'literal', value: '2014-05-13' },
        resType: { type: 'literal', value: 'JUDG' },
      },
    ])

    await client.caseLawQuery(params({ query: 'C-131/12', type: 'JUDG' }))

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [, options] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(options.body).toContain('"62012CJ0131"^^xsd:string')
    expect(options.body).toContain('"62012CJ0131(01)"^^xsd:string')
    expect(options.body).not.toContain('62012CO0131')
    expect(options.body).not.toContain('62012CC0131')
    expect(options.body).not.toContain('62012CP0131')
    expect(options.body).toContain('resource-type/JUDG')
  })

  it('CL-CN4 – resolves pre-1989 (26/62) and General Court (T-548/25) case numbers', async () => {
    mockBindings([
      {
        celex: { type: 'literal', value: '61962CJ0026' },
        title: { type: 'literal', value: 'Van Gend en Loos' },
        date: { type: 'literal', value: '1963-02-05' },
        resType: { type: 'literal', value: 'JUDG' },
      },
    ])

    await client.caseLawQuery(params({ query: '26/62', type: 'JUDG' }))
    const [, opt1] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(opt1.body).toContain('"61962CJ0026"^^xsd:string')
    expect(opt1.body).not.toContain('61962CO0026')

    mockBindings([
      {
        celex: { type: 'literal', value: '62025TO0548' },
        title: { type: 'literal', value: 'Order T-548/25' },
        date: { type: 'literal', value: '2025-11-01' },
        resType: { type: 'literal', value: 'ORDER' },
      },
    ])

    await client.caseLawQuery(params({ query: 'T-548/25', type: 'ORDER' }))
    const [, opt2] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(opt2.body).toContain('"62025TO0548"^^xsd:string')
    expect(opt2.body).toContain('"62025TO0548(02)"^^xsd:string')
    expect(opt2.body).not.toContain('62025TJ0548')
  })

  it('CL-CN5 – falls back to title scan when VALUES returns no rows (e.g. second number in a joined case)', async () => {
    // Attempt 1 (VALUES for C-594/12): empty
    mockBindings([])
    // Attempt 2 (title scan fallback): finds joined judgment 62012CJ0293
    mockBindings([
      {
        celex: { type: 'literal', value: '62012CJ0293' },
        ecli: { type: 'literal', value: 'ECLI:EU:C:2014:238' },
        title: { type: 'literal', value: 'Digital Rights Ireland (C-293/12 and C-594/12)' },
        date: { type: 'literal', value: '2014-04-08' },
        resType: { type: 'literal', value: 'JUDG' },
      },
    ])

    const result = await client.caseLawQuery(params({ query: 'C-594/12', language: 'ENG' }))

    expect(mockFetch).toHaveBeenCalledTimes(2)
    const [, firstOpt] = mockFetch.mock.calls[0] as [string, RequestInit]
    const [, secondOpt] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(firstOpt.body).toContain('VALUES ?celex')
    expect(secondOpt.body).toContain('CONTAINS(LCASE(STR(?title)), LCASE("C-594/12"))')
    expect(result.total).toBe(1)
    expect(result.results[0].celex).toBe('62012CJ0293')
  })

  it.each(['Case C-594/12', 'Rs. C–594/2012', 'C 594/12', 'C-0594/12', 'Affaire C‑594/12'])(
    'normalizes %s on a joined-case fallback',
    async (query) => {
      mockBindings([])
      mockBindings([])
      await client.caseLawQuery(params({ query }))
      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(mockFetch.mock.calls[0][1].body).toContain('62012CJ0594')
      expect(mockFetch.mock.calls[1][1].body).toContain('LCASE("C-594/12")')
      expect(mockFetch.mock.calls[1][1].body).toContain('LCASE("C‑594/12")')
    },
  )

  it.each([
    ['Aff. 26/62', '26/62'],
    ['Case T–0042/2009', 'T-42/09'],
    ['Case C 601/2015 PPU', 'C-601/15 PPU'],
    ['T-201/04 R', 'T-201/04 R'],
    ['C-311/18 Schrems', 'C-311/18 Schrems'],
  ])('normalizes standalone case numbers only in anchored title filters (%s)', (query, expected) => {
    const sparql = client.buildCaseLawQuery(params({ query, related_celex: '32016R0679' }))
    expect(sparql).toContain(`LCASE("${expected}")`)
  })

  it('CL-CN6 – contradictory court/prefix filter short-circuits with empty result and zero requests', async () => {
    const result = await client.caseLawQuery(
      params({ query: 'C-131/12', court: 'GENERAL_COURT' }),
    )
    expect(result).toEqual({ results: [], total: 0 })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('CL-CN7 – propagates errors from the fast-path without falling back to the title scan', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
    })

    await expect(client.caseLawQuery(params({ query: 'C-131/12' }))).rejects.toThrow(/400/)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CL-CN8 – skips the fast-path when another narrow anchor (related_celex / celex_id / ecli) is present', async () => {
    for (const anchor of [
      { related_celex: '32016R0679' },
      { celex_id: '62018CJ0311' },
      { ecli: 'ECLI:EU:C:2020:559' },
    ]) {
      mockFetch.mockReset()
      mockBindings([])
      await client.caseLawQuery(params({ query: 'C-311/18', ...anchor }))
      expect(mockFetch).toHaveBeenCalledTimes(1)
      const [, opt] = mockFetch.mock.calls[0] as [string, RequestInit]
      // Fast-path would expand C-311/18 into CO/CC/CP candidates and drop CONTAINS.
      expect(opt.body).not.toContain('62018CO0311')
      expect(opt.body).not.toContain('62018CC0311')
      expect(opt.body).toContain('CONTAINS(LCASE(STR(?title)), LCASE("C-311/18"))')
    }
  })

  it('CL-CN9 – non-case-number query goes straight to the title scan in one request', async () => {
    mockBindings([])
    await client.caseLawQuery(params({ query: 'Schrems' }))
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [, opt] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(opt.body).not.toContain('VALUES ?celex')
    expect(opt.body).toContain('CONTAINS(LCASE(STR(?title)), LCASE("Schrems"))')
  })
})

describe('joined judgments behind a direct opinion or order (A02)', () => {
  const client = new CellarClient({ retryDelayFn: async () => {} })

  type Row = [celex: string, type: string, date: string, title: string]
  function mockRows(...rows: Row[]) {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: rows.map(([celex, type, date, title]) => ({
            celex: { type: 'literal', value: celex },
            title: { type: 'literal', value: title },
            date: { type: 'literal', value: date },
            resType: { type: 'literal', value: type },
          })),
        },
      }),
    })
  }
  const body = (call: number) => (mockFetch.mock.calls[call] as [string, RequestInit])[1].body as string

  const opinion: Row = ['62005CC0415', 'OPIN_AG', '2008-01-23', 'Opinion. # Case C-415/05 P.']
  const kadi: Row = [
    '62005CJ0402',
    'JUDG',
    '2008-09-03',
    'Judgment. # Joined cases C-402/05 P and C-415/05 P.',
  ]

  it('CL-J1 – adds the joined judgment when only an opinion carries the number', async () => {
    mockRows(opinion)
    mockRows(kadi)

    const result = await client.caseLawQuery(params({ query: 'C-415/05 P' }))

    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(body(1)).toContain('resource-type/JUDG>')
    expect(body(1)).toContain('LCASE("C-415/05 P")')
    expect(body(1)).not.toContain('VALUES ?celex')
    expect(result.results.map((r) => r.celex)).toEqual(['62005CJ0402', '62005CC0415'])
    expect(result.note).toBeUndefined()
  })

  it('CL-J2 – adds the joined judgment when only an order carries the number', async () => {
    mockRows(['62004CO0318', 'ORDER', '2005-03-17', 'Order. # Case C-318/04.'])
    mockRows([
      '62004CJ0317',
      'JUDG',
      '2006-05-30',
      'Judgment. # Joined cases C-317/04 and C-318/04.',
    ])

    const result = await client.caseLawQuery(params({ query: 'C-318/04' }))

    expect(result.results.map((r) => r.celex)).toEqual(['62004CJ0317', '62004CO0318'])
  })

  it('CL-J3 – merges by CELEX before applying the limit', async () => {
    mockRows(opinion)
    mockRows(kadi, kadi)

    const result = await client.caseLawQuery(params({ query: 'C-415/05 P', limit: 1 }))

    expect(result.results.map((r) => r.celex)).toEqual(['62005CJ0402'])
    expect(result.total).toBe(1)
  })

  it('CL-J4 – a small limit does not truncate the SPARQL rows of a case number', async () => {
    // limit * 3 rows could all be orders or neighbouring numbers.
    mockRows()
    mockRows()
    await client.caseLawQuery(params({ query: '6/64', limit: 1 }))
    expect(body(0)).toMatch(/LIMIT 150$/)
    expect(body(1)).toMatch(/LIMIT 150$/)
  })

  it.each(['ORDER', 'OPIN_AG'])('CL-J5 – type=%s does not look for a judgment', async (type) => {
    mockRows(['62005CC0415', type, '2008-01-23', 'Case C-415/05 P.'])
    await client.caseLawQuery(params({ query: 'C-415/05 P', type }))
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  const hang = (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error))
    })

  it('CL-J6 – a failing joined lookup keeps the direct hits with a note', async () => {
    mockRows(opinion)
    mockFetch.mockResolvedValue({ ok: false, status: 503 })

    const result = await client.caseLawQuery(params({ query: 'C-415/05 P' }))

    expect(result.results.map((r) => r.celex)).toEqual(['62005CC0415'])
    expect(result.note).toMatch(/joined judgment/i)
    expect(result.note).toContain('type=JUDG')
    expect(caseLawOutputSchema.parse(result).note).toBe(result.note)
  })

  it('CL-J6d – a date filter can exclude a judgment filed under the same number', async () => {
    mockRows(['62012CC0131', 'OPIN_AG', '2013-06-25', 'Opinion. # Case C-131/12.'])
    mockFetch.mockResolvedValue({ ok: false, status: 503 })

    const result = await client.caseLawQuery(
      params({ query: 'C-131/12', type: 'any', date_to: '2013-12-31' }),
    )

    expect(result.results.map((r) => r.celex)).toEqual(['62012CC0131'])
    expect(result.note).not.toMatch(/no judgment is filed/i)
    expect(result.note).toMatch(/filter|match|results|returned/i)
  })

  it('CL-J6b – a timeout ends the joined lookup without further attempts', async () => {
    // Three 30 s attempts would outlast the MCP client's 60 s limit.
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    try {
      mockRows(opinion)
      mockFetch.mockImplementation(hang)
      const pending = client.caseLawQuery(params({ query: 'C-415/05 P' }))
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2))
      deadline.abort(new DOMException('slow', 'TimeoutError'))

      const result = await pending
      expect(result.results.map((r) => r.celex)).toEqual(['62005CC0415'])
      expect(result.note).toMatch(/joined judgment/i)
      expect(mockFetch).toHaveBeenCalledTimes(2)
    } finally {
      timeout.mockRestore()
    }
  })

  it('CL-J6c – cancellation by the caller is not reported as a partial result', async () => {
    const caller = new AbortController()
    mockRows(opinion)
    mockFetch.mockImplementation(hang)
    const pending = runWithSignal(caller.signal, () =>
      client.caseLawQuery(params({ query: 'C-415/05 P' })),
    )
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2))
    caller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
  })

  it('CL-J7 – drops titles that hold the number only as part of a longer one', async () => {
    mockRows()
    mockRows(
      ['61964CJ0026', 'JUDG', '1965-01-01', 'Judgment. # Case 26-64.'],
      ['61964CJ0005', 'JUDG', '1965-01-02', 'Judgment. # Joined cases 5 and 6-64.'],
      ['61964CJ0007', 'JUDG', '1965-01-03', 'Judgment. # Case 6/641.'],
    )

    const result = await client.caseLawQuery(params({ query: '6/64' }))

    expect(result.results.map((r) => r.celex)).toEqual(['61964CJ0005'])
  })
})

describe('case number combined with another anchor (A13)', () => {
  const client = new CellarClient()
  const costa = {
    celex: { type: 'literal', value: '61964CJ0006' },
    ecli: { type: 'literal', value: 'ECLI:EU:C:1964:66' },
    title: { type: 'literal', value: 'Flaminio Costa v E.N.E.L. # Case 6-64.' },
    date: { type: 'literal', value: '1964-07-15' },
    resType: { type: 'literal', value: 'JUDG' },
  }
  const mockCosta = (overrides = {}) =>
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: { bindings: [{ ...costa, ...overrides }] } }),
    })

  it.each([{ celex_id: '61964CJ0006' }, { ecli: 'ECLI:EU:C:1964:66' }])(
    'CL-A1 – 6/64 with %o also matches the hyphenated title and the CELEX',
    async (anchor) => {
      mockCosta()
      const result = await client.caseLawQuery(params({ query: '6/64', ...anchor }))

      expect(mockFetch).toHaveBeenCalledTimes(1)
      const body = mockFetch.mock.calls[0][1].body as string
      expect(body).toContain('LCASE("6/64")')
      expect(body).toContain('LCASE("6-64")')
      expect(body).toContain('REGEX(STR(?celex), "^61964C[A-Z]0006")')
      expect(result.results.map((r) => r.celex)).toEqual(['61964CJ0006'])
    },
  )

  it('CL-A2 – accepts the CELEX when the title lacks the number', async () => {
    mockCosta({ title: { type: 'literal', value: 'Costa v E.N.E.L.' } })
    const result = await client.caseLawQuery(params({ query: '6/64', celex_id: '61964CJ0006' }))
    expect(result.total).toBe(1)
  })

  it.each(['26/64', '4/64', 'T-6/64'])('CL-A3 – contradicting number %s yields nothing', async (query) => {
    mockCosta()
    const result = await client.caseLawQuery(params({ query, celex_id: '61964CJ0006' }))
    expect(result).toEqual({ results: [], total: 0 })
  })

  it('CL-A4 – a shorter number inside the title does not count as a match', async () => {
    mockCosta({
      celex: { type: 'literal', value: '61964CJ0026' },
      title: { type: 'literal', value: 'Case 26-64.' },
    })
    const result = await client.caseLawQuery(params({ query: '6/64', celex_id: '61964CJ0026' }))
    expect(result.total).toBe(0)
  })

  it('CL-A5 – a joined number still matches the lead judgment by title', async () => {
    mockCosta({
      celex: { type: 'literal', value: '62005CJ0402' },
      title: { type: 'literal', value: 'Joined cases C‑402/05 P and C‑415/05 P.' },
    })
    const result = await client.caseLawQuery(params({ query: 'C-415/05 P', celex_id: '62005CJ0402' }))
    expect(result.total).toBe(1)
  })

  it('CL-A6 – the broad title scan carries no CELEX regex', () => {
    expect(client.buildCaseLawQuery(params({ query: '6/64' }))).not.toContain('REGEX(STR(?celex)')
  })

  it('CL-A7 – with provision, filters by case number before counting matches', async () => {
    const hits = { hits: { type: 'literal', value: 'cites|A17|N 1' } }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        results: {
          bindings: [
            { ...costa, ...hits, celex: { type: 'literal', value: '61964CJ0026' }, title: { type: 'literal', value: 'Case 26-64.' } },
            { ...costa, ...hits },
          ],
        },
      }),
    })
    const result = await client.caseLawQuery(
      params({ query: '6/64', related_celex: '11957E177', provision: '17' }),
    )
    expect(result.results.map((r) => r.celex)).toEqual(['61964CJ0006'])
    expect(result.total_matched).toBe(1)
  })
})
