import { describe, expect, it } from 'vitest'

import { CellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexFetch } from '../../src/tools/fetch.js'
import { handleEurlexSparql } from '../../src/tools/sparql.js'
import { handleEurlexStructure } from '../../src/tools/structure.js'

describe('Cellar search and document regressions', () => {
  const client = new CellarClient()

  it('matches the newest ten EuroVoc documents and their dates against ungrouped works', async () => {
    // Sorting alone cannot detect an old work assigned another work's date.
    // Read the original dates without MIN/MAX and deduplicate after sorting.
    const raw = (await client.executeRawSparql(`
      PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
      PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
      SELECT DISTINCT ?celex ?date WHERE {
        ?work cdm:work_is_about_concept_eurovoc <http://eurovoc.europa.eu/3030> ;
              cdm:resource_legal_id_celex ?celex ;
              cdm:work_has_resource-type ?type ;
              cdm:work_date_document ?date .
        ?expr cdm:expression_belongs_to_work ?work ;
              cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ;
              cdm:expression_title ?title .
        FILTER NOT EXISTS { ?work cdm:do_not_index "true"^^xsd:boolean }
      }
      ORDER BY DESC(?date) ?celex
      LIMIT 50
    `)) as { results: { bindings: { celex: { value: string }; date: { value: string } }[] } }
    const expected = new Map<string, string>()
    for (const { celex, date } of raw.results.bindings) {
      if (!expected.has(celex.value)) expected.set(celex.value, date.value)
      if (expected.size === 10) break
    }
    expect(expected.size).toBe(10)
    const hits = await client.eurovocQuery('http://eurovoc.europa.eu/3030', 'any', 'ENG', 10)
    expect(hits.map(({ celex, date }) => [celex, date])).toEqual([...expected])
  }, 100_000)

  it('resolves Regionalpolitik across languages despite case variants on the same URI', async () => {
    expect(await client.resolveEurovocConcept('Regionalpolitik', 'ENG')).toEqual({
      uri: 'http://eurovoc.europa.eu/2515',
      label: expect.stringMatching(/^regionalpolitik$/i),
      match: 'cross_language_exact',
    })
  }, 100_000)

  it('never expands AI to AIDS', async () => {
    const concept = await client.resolveEurovocConcept('AI', 'ENG')
    // A future preferred label could be an exact match.
    if (concept) expect(concept.label?.toLowerCase()).toBe('ai')
  }, 100_000)

  it('resolves artificial intelligence and finds the AI Act with either URI scheme', async () => {
    const uri = await client.resolveEurovocLabel('artificial intelligence', 'ENG')
    expect(uri).toBe('http://eurovoc.europa.eu/3030')
    const hits = await client.eurovocQuery('https://eurovoc.europa.eu/3030', 'REG', 'ENG', 50)
    expect(hits.map((hit) => hit.celex)).toContain('32024R1689')
    expect(hits.every((hit) => hit.type === 'REG')).toBe(true)
    const http = await client.eurovocQuery('http://eurovoc.europa.eu/3030', 'REG', 'ENG', 50)
    expect(hits.map((hit) => hit.celex)).toEqual(http.map((hit) => hit.celex))
  }, 100_000)

  it('returns distinct CELEX IDs for a broad EuroVoc concept', async () => {
    const hits = await client.eurovocQuery('http://eurovoc.europa.eu/4038', 'any', 'DEU', 50)
    expect(new Set(hits.map((hit) => hit.celex)).size).toBe(50)
    expect(hits.map((hit) => hit.date)).toEqual(
      hits
        .map((hit) => hit.date)
        .sort()
        .reverse(),
    )
  }, 100_000)

  it('returns work metadata for a national measure without an English expression', async () => {
    const result = await client.metadataQuery('72002F0584HRV_202608635', 'ENG')
    expect(result.resource_type).toBe('MEAS_NATION_IMPL')
    expect(result.date_document).toBeTruthy()
    expect(result.title).toBe('')
  }, 60_000)

  it('keeps the translated title of a judgment with sibling works', async () => {
    const result = await client.metadataQuery('62021CJ0667', 'ENG')
    expect(result.title).toContain('Judgment')
  }, 60_000)

  it('includes the proposal and its annexes in one paginated text with shared outline offsets', async () => {
    const input = { celex_id: '52021PC0206', language: 'ENG' }
    const page = { ...input, format: 'plain' as const, max_chars: 5000 }
    const first = (await handleEurlexFetch({ ...page, offset: 0 })).structuredContent!
    expect(first.content).toMatch(/artificial intelligence/i)
    const outline = (await handleEurlexStructure(input)).structuredContent!
    expect(outline.total_chars).toBe(first.total_chars)
    const heading = outline.outline.find((entry) => /^ANNEX\b/i.test(entry.label))!
    const annex = (await handleEurlexFetch({ ...page, offset: heading.offset })).structuredContent!
    expect(annex.content).toMatch(/^ANNEX\b/i)
    const last = (await handleEurlexFetch({ ...page, offset: first.total_chars - page.max_chars }))
      .structuredContent!
    expect(last.content).toContain('2019/818')
    expect(last.next_offset).toBeNull()
  }, 60_000)

  it('matches titles containing NBSP with regular ASCII spaces and returns identical CELEX IDs (A10)', async () => {
    const opts = {
      resource_type: 'REG',
      language: 'ENG',
      limit: 10,
      date_from: '2012-12-12',
      date_to: '2012-12-12',
    }
    const ascii = await client.sparqlQuery(
      'Regulation (EU) No 1215/2012 of the European Parliament',
      opts,
    )
    const nbsp = await client.sparqlQuery(
      'Regulation (EU) No\u00A01215/2012 of the European Parliament',
      opts,
    )
    expect(ascii.results.map((r) => r.celex)).toContain('32012R1215')
    expect(ascii.results.map((r) => r.celex)).toEqual(nbsp.results.map((r) => r.celex))
  }, 60_000)

  it('keeps broad multi-word title search fast without timing out (A10)', async () => {
    const { results } = await client.sparqlQuery('data protection', {
      resource_type: 'REG',
      language: 'ENG',
      limit: 5,
    })
    expect(results.length).toBeGreaterThan(0)
  }, 60_000)

  it('finds the cableway regulation by a long title phrase without date filters', async () => {
    // Five literal prefilters caused this query to time out on Cellar (#140).
    const { results } = await client.sparqlQuery('cableway installations and repealing Directive', {
      resource_type: 'REG',
      language: 'ENG',
      limit: 50,
    })
    expect(results.map(({ celex }) => celex)).toContain('32016R0424')
  }, 100_000)

  it('places automatic LIMIT before trailing VALUES and allows ?service variables live (A15)', async () => {
    const res = await handleEurlexSparql({
      // Cellar returns zero bindings for an empty WHERE even with a valid LIMIT.
      // Anchor VALUES to a known work to check both syntax and returned data.
      query: `SELECT ?service WHERE {
        ?work <http://publications.europa.eu/ontology/cdm#resource_legal_id_celex> ?service .
      } VALUES ?service { "32016R0679"^^<http://www.w3.org/2001/XMLSchema#string> }`,
    })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent?.limit_added).toBe(true)
    expect(res.structuredContent?.row_count).toBe(1)
    expect(res.structuredContent?.bindings).toMatchObject([{ service: { value: '32016R0679' } }])
  }, 60_000)
})
