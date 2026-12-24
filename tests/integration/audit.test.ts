import { describe, expect, it } from 'vitest'

import { sharedCellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexCaseLaw } from '../../src/tools/caseLaw.js'
import { handleEurlexCitations } from '../../src/tools/citations.js'
import { handleEurlexConsolidated } from '../../src/tools/consolidated.js'
import { handleEurlexByEurovoc } from '../../src/tools/eurovoc.js'
import { handleEurlexFetch } from '../../src/tools/fetch.js'
import { handleEurlexGuide } from '../../src/tools/guide.js'
import { handleEurlexMetadata } from '../../src/tools/metadata.js'
import { handleEurlexPreparatory } from '../../src/tools/preparatory.js'
import { handleEurlexSearch } from '../../src/tools/search.js'
import { handleEurlexSparql } from '../../src/tools/sparql.js'
import { handleEurlexStructure } from '../../src/tools/structure.js'
import { handleEurlexSummary } from '../../src/tools/summary.js'
import { handleEurlexTransposition } from '../../src/tools/transposition.js'
import type { ToolResult } from '../../src/types.js'

// Allow one full Cellar retry cycle. A slow success is useful diagnostic data,
// but it should not be mistaken for a missing document or an incorrect result.
const timeout = 100_000
const page = { language: 'ENG', format: 'plain' as const, offset: 0, max_chars: 1000 }

function output<T>(result: ToolResult<T>): T {
  if (result.isError || !result.structuredContent) throw new Error(result.content[0].text)
  return result.structuredContent
}

async function timed<T>(name: string, budget: number, run: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const value = await run()
  const ms = Math.round(performance.now() - start)
  if (ms > budget) console.warn(`::warning::${name} took ${ms} ms (budget ${budget} ms)`)
  return value
}

function checkPlain(text: string) {
  // Report only the offending fragment and position, not an entire legal act.
  const leak =
    /\r|\n{3,}|&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);|<\/?(?:html|div|span|p|br|table)\b[^>]*>/i.exec(
      text,
    )
  if (leak) {
    throw new Error(
      `Unexpected markup or whitespace at ${leak.index}: ${JSON.stringify(leak[0].slice(0, 100))}`,
    )
  }
}

describe('Cellar cross-tool audit', () => {
  it(
    'resolves a known CELEX using the guide and a typed SPARQL lookup',
    async () => {
      const { guide } = output(handleEurlexGuide())
      expect(guide).toContain('cdm:resource_legal_id_celex')
      const result = await timed('SPARQL baseline', 3000, () =>
        handleEurlexSparql({
          query: `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
              PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
              ASK { ?work cdm:resource_legal_id_celex "32016R0679"^^xsd:string }`,
        }),
      )
      expect(output(result).boolean).toBe(true)
    },
    timeout,
  )

  // Extend the anchor/count tests in text.test.ts with other courts, orders,
  // older HTML and translations. Van Gend en Loos predates numbered paragraphs.
  it.each([
    ['61962CJ0026', 'ENG', null],
    ['62004TO0201', 'ENG', 'Paragraph 1'],
    ['62015CP0601', 'ENG', 'Paragraph 1'],
    ['62018CJ0311', 'DEU', 'Paragraph 1'],
    ['62020TJ0451', 'ENG', 'Paragraph 1'],
    ['62024CC0312', 'ENG', 'Paragraph 1'],
    ['31995L0046', 'ENG', 'Article 1'],
    ['32016R0679', 'FRA', 'Article 5'],
    ['32022L2555', 'DEU', 'Artikel 1'],
    ['02015L2366-20250117', 'ENG', 'Article 1'],
    ['12016E/TXT', 'ENG', 'Article 1'],
  ] as const)(
    'checks plain text and outline offsets for %s in %s',
    async (celex_id, language, marker) => {
      const id = { celex_id, language }
      const plain = await timed(`Fetch ${celex_id} ${language}`, 3000, () =>
        sharedCellarClient.fetchDocument(celex_id, language, 'plain'),
      )
      expect(plain.length).toBeGreaterThan(1000)
      checkPlain(plain)
      const structure = output(await handleEurlexStructure(id))
      expect(structure.total_chars).toBe(plain.length)
      expect(structure.returned).toBe(structure.outline.length)
      expect(structure.truncated).toBe(structure.total_headings > structure.returned)
      if (marker) expect(structure.outline.map((e) => e.label)).toContain(marker)
      let previous = -1
      for (const { label, offset } of structure.outline) {
        expect(offset, label).toBeGreaterThan(previous)
        previous = offset
        const start = plain.slice(offset, offset + 80)
        const number = /^Paragraph (\d+)$/.exec(label)?.[1]
        if (number) expect(start, label).toMatch(new RegExp(`^${number}\\.?\\s`))
        else expect(start.split('\n')[0].trimEnd().replace(/\s+/g, ' ')).toBe(label)
      }
      const offset = structure.outline.at(-1)?.offset ?? 0
      const window = output(await handleEurlexFetch({ ...page, ...id, offset }))
      expect(window.content).toBe(plain.slice(offset, offset + page.max_chars))
      expect(window.next_offset).toBe(
        offset + page.max_chars < plain.length ? offset + page.max_chars : null,
      )
    },
    timeout,
  )

  it(
    'returns the same AI Act via CELEX, ELI and OJ across all three identifier tools',
    async () => {
      async function read(id: { celex_id?: string; eli?: string; oj_ref?: string }) {
        const input = { ...id, language: 'ENG' }
        const metadata = output(await handleEurlexMetadata(input))
        const structure = output(await handleEurlexStructure(input))
        const text = output(await handleEurlexFetch({ ...page, ...id }))
        expect(metadata.celex_id).toBe('32024R1689')
        expect(structure.total_chars).toBeGreaterThan(100_000)
        return { metadata, structure, text }
      }
      const direct = await read({ celex_id: '32024R1689' })
      expect(await read({ eli: 'reg/2024/1689' })).toEqual(direct)
      expect(await read({ oj_ref: 'OJ:L_202401689' })).toEqual(direct)
    },
    timeout,
  )

  it.each(['ENG', 'DEU', 'FRA', 'POL', 'ELL', 'GLE'])(
    'keeps GDPR dates and readable labels in %s',
    async (language) => {
      const meta = output(
        await timed(`GDPR metadata ${language}`, 3000, () =>
          handleEurlexMetadata({ celex_id: '32016R0679', language }),
        ),
      )
      expect(meta.date_document).toBe('2016-04-27')
      expect(meta.date_entry_into_force).toBe('2016-05-24')
      expect(meta.date_application).toBe('2018-05-25')
      expect(meta.date_end_of_validity).toBeNull()
      expect(meta.title.length).toBeGreaterThan(10)
      expect(meta.authors.length).toBeGreaterThan(0)
      expect(meta.eurovoc_concepts.length).toBeGreaterThan(0)
      for (const label of [...meta.authors, ...meta.eurovoc_concepts, ...meta.directory_codes]) {
        expect(label).not.toMatch(/https?:\/\/|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)
      }
    },
    timeout,
  )

  it(
    'checks metadata aggregates against ungrouped dates for a proposal and two acts',
    async () => {
      // Independent of the MIN/MAX expressions used by metadataQuery. Typed
      // date aggregates across CELEX groups have returned other works' dates (#118).
      const raw = output(
        await handleEurlexSparql({
          query: `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
              PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
              SELECT DISTINCT ?id ?date ?end WHERE {
                VALUES ?id { "51989PC0094"^^xsd:string "31995L0046"^^xsd:string "32024R1689"^^xsd:string }
                ?work cdm:resource_legal_id_celex ?id ; cdm:work_date_document ?date .
                FILTER NOT EXISTS { ?work cdm:do_not_index "true"^^xsd:boolean }
                OPTIONAL { ?work cdm:resource_legal_date_end-of-validity ?end }
              } LIMIT 20`,
        }),
      )
      expect(raw.truncated).toBe(false)
      type Literal = { value: string }
      const rows = raw.bindings as { id: Literal; date: Literal; end?: Literal }[]
      expect(rows.length).toBeLessThan(20)
      for (const celex_id of ['51989PC0094', '31995L0046', '32024R1689']) {
        const dates = rows.filter((row) => row.id.value === celex_id)
        expect(dates.length, celex_id).toBeGreaterThan(0)
        const metadata = output(await handleEurlexMetadata({ celex_id, language: 'ENG' }))
        // A single work can carry more than one end-of-validity date.
        const document = dates.map((row) => row.date.value).sort()[0]
        const end = dates
          .flatMap((row) => (row.end ? [row.end.value] : []))
          .sort()
          .at(-1)
        expect(metadata.date_document, celex_id).toBe(document)
        if (celex_id === '51989PC0094') {
          expect(metadata.legal_basis).toContain('11957E149')
          expect(metadata.eurovoc_concepts).toContain('artificial intelligence')
        }
        expect(metadata.date_end_of_validity, celex_id).toBe(
          end === '9999-12-31' ? null : (end ?? null),
        )
      }
    },
    timeout,
  )

  it('partitions GDPR Article 6 judgments across dates and preserves translations (#104, #107)', async () => {
    const base = {
      related_celex: '32016R0679',
      provision: '6',
      type: 'JUDG',
      court: 'any',
      limit: 50,
    }
    async function rulings(language: string, date_from: string, date_to: string) {
      const result = output(
        await timed(`Article 6 ${language} ${date_from}..${date_to}`, 10000, () =>
          handleEurlexCaseLaw({ ...base, language, date_from, date_to }),
        ),
      )
      expect(result.truncated).toBe(false)
      expect(result.results.length).toBe(result.total_matched)
      const ids = new Set(result.results.map((r) => r.celex))
      expect(ids.size).toBe(result.results.length)
      for (const hit of result.results) {
        expect(hit.type).toBe('JUDG')
        expect(
          hit.date.slice(0, 10) >= date_from && hit.date.slice(0, 10) <= date_to,
          hit.celex,
        ).toBe(true)
      }
      return ids
    }
    const year = await rulings('ENG', '2023-01-01', '2023-12-31')
    expect(year.has('62021CJ0667')).toBe(true)
    const early = await rulings('ENG', '2023-01-01', '2023-06-30')
    const late = await rulings('ENG', '2023-07-01', '2023-12-31')
    expect(early.has('62021CJ0579')).toBe(true)
    expect(early.size + late.size).toBe(year.size)
    expect(new Set([...early, ...late])).toEqual(year)
    for (const language of ['DEU', 'FRA']) {
      expect(await rulings(language, '2023-01-01', '2023-12-31'), language).toEqual(year)
    }
  }, 180_000)

  it(
    'retains the PPU judgment and AG view, and filters to the judgment by type',
    async () => {
      const base = { query: 'C‑601/15 PPU', language: 'ENG', court: 'COURT_JUSTICE', limit: 10 }
      const all = output(await handleEurlexCaseLaw({ ...base, type: 'any' })).results
      expect(all.map((r) => r.celex)).toEqual(
        expect.arrayContaining(['62015CJ0601', '62015CP0601']),
      )
      const filtered = output(await handleEurlexCaseLaw({ ...base, type: 'JUDG' })).results
      expect(filtered.map((r) => r.celex)).toContain('62015CJ0601')
      expect(filtered.map((r) => r.celex)).toEqual(
        all.filter((r) => r.type === 'JUDG').map((r) => r.celex),
      )
    },
    timeout,
  )

  it(
    'selects the right PSD2 text on both sides of an amendment date',
    async () => {
      const base = { ...page, celex_id: '32015L2366' }
      const before = output(await handleEurlexConsolidated({ ...base, date: '2025-01-16' }))
      const after = output(await handleEurlexConsolidated({ ...base, date: '2025-01-17' }))
      expect(before.consolidated_celex).toBe('02015L2366-20240408')
      expect(before.upcoming_consolidation_date).toBe('2025-01-17')
      expect(after.consolidated_celex).toBe('02015L2366-20250117')
      const direct = output(await handleEurlexFetch({ ...page, eli: 'dir/2015/2366/2025-01-17' }))
      expect(direct.content).toBe(after.content)
      expect(direct.total_chars).toBe(after.total_chars)
    },
    timeout,
  )

  it('matches AI Act title and EuroVoc hits on identifier, date and type', async () => {
    const base = { resource_type: 'REG', language: 'ENG', limit: 50 }
    const day = '2024-06-13'
    const title = output(
      await timed('Title search', 10000, () =>
        handleEurlexSearch({
          ...base,
          query: 'artificial intelligence',
          date_from: day,
          date_to: day,
        }),
      ),
    )
    const topic = output(
      await timed('EuroVoc search', 10000, () =>
        handleEurlexByEurovoc({
          ...base,
          concept: 'artificial intelligence',
        }),
      ),
    )
    const act = { celex: '32024R1689', date: day, type: 'REG' }
    for (const hits of [title, topic]) {
      expect(hits.results).toContainEqual(expect.objectContaining(act))
      expect(new Set(hits.results.map((r) => r.celex)).size).toBe(hits.total)
    }
    expect(title.results.every((r) => r.date === day && r.type === 'REG')).toBe(true)
  }, 180_000)

  it.each([
    ['32016R0679', ['52012PC0011', '52012SC0072', '52016AG0006(01)']],
    ['32024R1689', ['52021PC0206', '52021SC0084']],
    ['32014R0596', ['52011PC0651']],
  ] as const)('finds preparatory documents for %s without returning the act itself', async (celex_id, expected) => {
    const result = output(await handleEurlexPreparatory({ celex_id, language: 'ENG', limit: 100 }))
    const ids = result.results.map((entry) => entry.celex)
    expect(ids).toEqual(expect.arrayContaining([...expected]))
    expect(ids).not.toContain(celex_id)
    expect(new Set(ids).size).toBe(result.returned)
    expect(result.truncated).toBe(false)
    const dates = result.results.map((entry) => entry.date)
    expect(dates).toEqual([...dates].sort())
    if (celex_id === '32016R0679') {
      const position = result.results.find((entry) => entry.celex === '52016AG0006(01)')!
      expect(position).toMatchObject({ type: 'POSIT', date: '2016-04-08' })
      const text = output(await handleEurlexFetch({ ...page, celex_id: position.celex }))
      expect(text.total_chars).toBeGreaterThan(1000)
    }
  }, timeout)

  it(
    'keeps the GDPR citation directions balanced and counts consistent',
    async () => {
      const result = output(
        await handleEurlexCitations({
          celex_id: '32016R0679',
          language: 'ENG',
          direction: 'both',
          limit: 10,
        }),
      )
      expect(result.total).toBe(result.citations.length)
      expect(result.counts.cites + result.counts.cited_by).toBe(result.total)
      expect(result.counts.cites).toBeGreaterThan(0)
      expect(result.counts.cited_by).toBeGreaterThan(0)
      expect(result.counts.cites).toBeLessThanOrEqual(5)
      expect(result.counts.cited_by).toBeLessThanOrEqual(5)
      expect(result.total).toBeLessThanOrEqual(10)
    },
    timeout,
  )

  it(
    'returns only Austrian NIS2 measures and preserves their national titles across locales',
    async () => {
      const base = { celex_id: '32022L2555', country: 'AT', limit: 100 }
      const read = async (language: string) => {
        const rows = output(await handleEurlexTransposition({ ...base, language }))
        expect(rows.returned).toBeGreaterThan(0)
        expect(rows.returned).toBe(rows.total_found)
        expect(new Set(rows.results.map((r) => r.celex)).size).toBe(rows.returned)
        expect(rows.results.some((r) => r.title.length > 0)).toBe(true)
        for (const row of rows.results) {
          expect(row.country).toBe('AT')
          expect(row.celex).toMatch(/^72022L2555AUT_/)
        }
        return new Map(rows.results.map((r) => [r.celex, r.title]))
      }
      expect(await read('DEU')).toEqual(await read('ENG'))
    },
    timeout,
  )

  it(
    'returns a readable GDPR summary in German',
    async () => {
      const result = output(
        await handleEurlexSummary({
          celex_id: '32016R0679',
          language: 'DEU',
          max_chars: 20000,
          offset: 0,
        }),
      )
      if (!('content' in result)) throw new Error('Missing German GDPR summary')
      expect(result.content).toMatch(/personenbezogen/i)
      checkPlain(result.content)
    },
    timeout,
  )
})
