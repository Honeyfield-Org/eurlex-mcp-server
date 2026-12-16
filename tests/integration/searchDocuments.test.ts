import { describe, expect, it } from 'vitest'

import { CellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexFetch } from '../../src/tools/fetch.js'
import { handleEurlexStructure } from '../../src/tools/structure.js'

describe('Cellar search and document regressions', () => {
  const client = new CellarClient()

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
})
