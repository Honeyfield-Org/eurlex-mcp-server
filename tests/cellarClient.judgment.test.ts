import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CellarClient } from '../src/services/cellarClient.js'

const celex = '62000CJ0112'
const authority = 'http://publications.europa.eu/resource/authority'
const fetchMock = vi.fn()
let client: CellarClient

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock.mockReset())
  client = new CellarClient()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function row(field: string, value: string) {
  return {
    field: { type: 'literal', value: field },
    value: { type: value.startsWith('http:') ? 'uri' : 'literal', value },
  }
}

it('looks up all judgment roles in one typed CELEX query without loading references', async () => {
  const bindings = [
    row('procedure_languages', `${authority}/language/DEU`),
    row('procedure_languages', `${authority}/language/FRA`),
    row('advocates_general', 'Jacobs'),
    row('advocates_general', 'Jacobs'),
    row('opinion_celex_ids', '62000CC0112'),
    row('judges_rapporteur', 'Schintgen'),
    row('court_formations', `${authority}/formjug/FULL_COURT_C`),
  ]
  fetchMock.mockResolvedValueOnce(Response.json({ results: { bindings } }))
  expect(await client.judgmentQuery(celex, false)).toEqual({
    procedure_languages: ['DEU', 'FRA'],
    advocates_general: ['Jacobs'],
    opinion_celex_ids: ['62000CC0112'],
    judges_rapporteur: ['Schintgen'],
    court_formations: ['FULL_COURT_C'],
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const query = fetchMock.mock.calls[0][1].body
  expect(query).toContain('SELECT DISTINCT ?field ?value')
  expect(query).toContain('cdm:resource_legal_id_celex "62000CJ0112"^^xsd:string')
  expect(query).toContain('UNION')
  expect(query).toContain('cdm:case-law_uses_procedure_language')
  expect(query).toContain('cdm:case-law_delivered_by_advocate-general/cdm:agent_name')
  expect(query).toContain(
    'cdm:case-law_has_conclusions_opinion_advocate-general/cdm:resource_legal_id_celex',
  )
  expect(query).toContain('cdm:case-law_delivered_by_judge/cdm:agent_name')
  expect(query).toContain('cdm:case-law_delivered_by_court-formation')
  expect(query).not.toMatch(/case-law_(national-judgement|article_journal_related)/)
})

it('preserves national markers and counts distinct literature before taking the first 20', async () => {
  const references = Array.from({ length: 22 }, (_, i) => `${i + 1}. Reference`)
  const bindings = [
    row(
      'national_decisions',
      '<national_judgement><p>*A9* A &amp; B</p> <p>*P1* C</p></national_judgement>',
    ),
    ...[...references].sort().map((value) => row('literature', value)),
    row('literature', references[0]),
  ]
  fetchMock.mockResolvedValueOnce(Response.json({ results: { bindings } }))
  expect(await client.judgmentQuery(celex, true)).toMatchObject({
    national_decisions: ['*A9* A & B', '*P1* C'],
    literature: references.slice(0, 20),
    literature_total: 22,
    literature_truncated: true,
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const query = fetchMock.mock.calls[0][1].body
  expect(query).toContain('cdm:case-law_national-judgement')
  expect(query).toContain('cdm:case-law_article_journal_related')
})

it('keeps the same national decision under both headings in joined cases', async () => {
  const bindings = [
    row(
      'national_decisions',
      `<national_judgement>
      <p>** AFFAIRE C-698/18 **</p><p>*A9* Tribunalul Specializat Mureş</p>
      <p>** AFFAIRE C-699/18 **</p><p>*A9* Tribunalul Specializat Mureş</p>
    </national_judgement>`,
    ),
  ]
  fetchMock.mockResolvedValueOnce(Response.json({ results: { bindings } }))
  expect((await client.judgmentQuery('62018CJ0698', true)).national_decisions).toEqual([
    '** AFFAIRE C-698/18 **',
    '*A9* Tribunalul Specializat Mureş',
    '** AFFAIRE C-699/18 **',
    '*A9* Tribunalul Specializat Mureş',
  ])
})

it('returns only one copy of a national decision fragment with different XML spacing', async () => {
  const bindings = [
    row(
      'national_decisions',
      '<national_judgement><p>*A9* A</p><p>*P1* B</p></national_judgement>',
    ),
    row(
      'national_decisions',
      `<national_judgement>
      <p>*A9* A</p>
      <p>*P1* B</p>
    </national_judgement>`,
    ),
  ]
  fetchMock.mockResolvedValueOnce(Response.json({ results: { bindings } }))
  expect((await client.judgmentQuery(celex, true)).national_decisions).toEqual(['*A9* A', '*P1* B'])
})

it('caches empty results separately by reference mode and returns independent arrays', async () => {
  fetchMock.mockImplementation(async () => Response.json({ results: { bindings: [] } }))
  const first = await client.judgmentQuery(celex, false)
  first.procedure_languages.push('DEU')
  const core = await client.judgmentQuery(celex, false)
  expect(core).toEqual({
    procedure_languages: [],
    advocates_general: [],
    opinion_celex_ids: [],
    judges_rapporteur: [],
    court_formations: [],
  })
  expect(await client.judgmentQuery(celex, true)).toEqual({
    ...core,
    national_decisions: [],
    literature: [],
    literature_total: 0,
    literature_truncated: false,
  })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})
