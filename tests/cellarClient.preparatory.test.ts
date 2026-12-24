import { afterEach, expect, it, vi } from 'vitest'

import { CellarClient } from '../src/services/cellarClient.js'

const params = { celex_id: '32016R0679', language: 'DEU', limit: 1 }
const position = {
  celex: { value: '52016AG0006(01)' },
  type: { value: 'http://publications.europa.eu/resource/authority/resource-type/POSIT' },
  date: { value: '2016-04-08' },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('anchors on the adopted act and groups preparatory documents before limiting', async () => {
  const bindings = [position, { celex: { value: '52016AG0006(02)' } }]
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ results: { bindings } }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await new CellarClient().preparatoryQuery(params)
  expect(result).toEqual({
    celex_id: params.celex_id,
    results: [{
      celex: '52016AG0006(01)', type: 'POSIT', date: '2016-04-08',
      eurlex_url: 'https://eur-lex.europa.eu/legal-content/de/TXT/?uri=CELEX:52016AG0006(01)',
    }],
    returned: 1,
    truncated: true,
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const query = fetchMock.mock.calls[0][1].body
  expect(query).toContain('cdm:resource_legal_id_celex "32016R0679"^^xsd:string')
  expect(query).toContain('cdm:resource_legal_adopts_resource_legal')
  expect(query).toContain('cdm:work_part_of_dossier')
  expect(query).toContain('cdm:resource_legal_contains_ep_opinion_on_resource_legal')
  expect(query.match(/cdm:work_related_to_work/g)).toHaveLength(2)
  expect(query).not.toContain('cdm:work_cites_work')
  expect(query).toContain('STRSTARTS(STR(?celex), "5")')
  expect(query).toContain('MAX(STR(?dateRaw))')
  expect(query).toMatch(/GROUP BY \?celex\s+ORDER BY \?date \?celex\s+LIMIT 2$/)
})

it('keeps records without dates or types and signals an exact fit', async () => {
  const bindings = [{ celex: { value: '52012PC0011' } }]
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ results: { bindings } })))
  const result = await new CellarClient().preparatoryQuery(params)
  expect(result).toMatchObject({
    results: [{ celex: '52012PC0011', date: '', type: '' }], returned: 1, truncated: false,
  })
})
