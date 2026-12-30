import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CellarClient } from '../src/services/cellarClient.js'

const mockFetch = vi.fn()

describe('CellarClient – Metadata', () => {
  // Recreated in beforeEach (not a single shared const): metadataQuery() now
  // caches by celexId|language (Task 6), and several tests below reuse the
  // same CELEX/language with different mocked responses — a long-lived
  // client would serve a stale cached result instead of exercising the fetch
  // mock. A fresh client per test keeps each test's cache empty.
  let client = new CellarClient()

  beforeEach(() => {
    mockFetch.mockReset()
    vi.stubGlobal('fetch', mockFetch)
    client = new CellarClient()
  })

  // =========================================================================
  // buildMetadataQuery()
  // =========================================================================
  describe('buildMetadataQuery()', () => {
    it('M4 – query matches CELEX via a typed xsd:string literal (index lookup, no FILTER(STR(...))) (#108)', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')
      expect(sparql).toContain('?work cdm:resource_legal_id_celex "32021R0694"^^xsd:string .')
      expect(sparql).not.toContain('FILTER(STR(')
    })

    it('M5 – query contains all CDM properties', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      expect(sparql).toContain('work_date_document')
      expect(sparql).toContain('resource_legal_date_entry-into-force')
      expect(sparql).toContain('resource_legal_date_end-of-validity')
      expect(sparql).toContain('resource_legal_in-force')
      expect(sparql).toContain('directive_date_transposition')
      expect(sparql).not.toContain('resource_legal_date_transposition')
      expect(sparql).toContain('work_created_by_agent')
      expect(sparql).toContain('work_is_about_concept_eurovoc')
      expect(sparql).toContain('resource_legal_is_about_concept_directory-code')
    })

    it('M5b – query uses correct language URI for expression title', () => {
      const sparqlDeu = client.buildMetadataQuery('32021R0694', 'DEU')
      expect(sparqlDeu).toContain('language/DEU')

      const sparqlEng = client.buildMetadataQuery('32021R0694', 'ENG')
      expect(sparqlEng).toContain('language/ENG')
    })

    it('M5c – query uses GROUP_CONCAT for all four multi-value fields', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      // authors, eurovoc, dirCodes, legalBases
      const groupConcatMatches = sparql.match(/GROUP_CONCAT/g) || []
      expect(groupConcatMatches.length).toBeGreaterThanOrEqual(4)
      expect(sparql).toContain('|||')
      expect(sparql).toContain('AS ?authors')
      expect(sparql).toContain('AS ?eurovoc')
      expect(sparql).toContain('AS ?dirCodes')
      expect(sparql).toContain('AS ?legalBases')
    })

    it('M5e – query escapes double-quotes in CELEX ID via escapeSparqlString', () => {
      const malicious = '32021R"0694'
      const sparql = client.buildMetadataQuery(malicious, 'DEU')

      // The escaped form should appear in the SPARQL FILTER
      expect(sparql).toContain('32021R\\"0694')
      // The raw unescaped double-quote must NOT appear bare in the query
      expect(sparql).not.toMatch(/32021R"0694/)
    })

    it('M5d – query includes skos:prefLabel for EuroVoc labels', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      expect(sparql).toContain('skos:prefLabel')
      expect(sparql).toContain('PREFIX skos:')
    })

    it('M5f – authors prefer agent skos:prefLabel over the bare cdm:agent_name fallback (#52)', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      // The old (bug) query bound ?authorName directly off cdm:agent_name — that
      // bare pattern must be gone; agent_name is now only a COALESCE fallback
      // for person agents (see M5k) after the prefLabel lookups.
      expect(sparql).not.toMatch(/agent_name \?authorName/)
      // Author label = language prefLabel, fallback English, last resort URI tail.
      expect(sparql).toContain('work_created_by_agent')
      expect(sparql).toContain('COALESCE')
    })

    it('M5g – authors label fallback filters by request language then English', () => {
      const sparqlDeu = client.buildMetadataQuery('32021R0694', 'DEU')
      // request-language prefLabel filter (de) plus English fallback filter (en)
      expect(sparqlDeu).toContain('"de"')
      expect(sparqlDeu).toContain('"en"')

      const sparqlFra = client.buildMetadataQuery('32021R0694', 'FRA')
      expect(sparqlFra).toContain('"fr"')
      expect(sparqlFra).toContain('"en"')
    })

    it('M5k – authors fall back to cdm:agent_name for person agents (Advocates General)', () => {
      const sparql = client.buildMetadataQuery('62021CJ0180', 'DEU')

      // Persons (e.g. Advocates General) carry cdm:agent_name but no skos:prefLabel;
      // institutions the reverse. Both must resolve to a name, never to the URI tail.
      expect(sparql).toMatch(/OPTIONAL \{ \?agent cdm:agent_name \?agentName \. \}/)
      expect(sparql).toMatch(/COALESCE\(\?agentLabelLang, \?agentLabelEn, \?agentName, REPLACE\(STR\(\?agent\)/)
    })

    it('M5h – query includes legal basis via resource_legal_based_on_resource_legal', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      expect(sparql).toContain('resource_legal_based_on_resource_legal')
      // basis CELEX is collected via resource_legal_id_celex on the basis resource
      expect(sparql).toContain('?basisCelex')
      expect(sparql).toContain('AS ?legalBases')
    })

    it('M5i – directory codes combine code tail with skos:prefLabel', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      // code tail via REPLACE on the dir-code URI, label combined via CONCAT,
      // conditional on the label being bound.
      expect(sparql).toContain('resource_legal_is_about_concept_directory-code')
      expect(sparql).toContain('CONCAT')
      expect(sparql).toContain('BOUND(?dirLabel)')
    })

    it('M5j – groups by ?work and aggregates every scalar (no scalar GROUP BY keys)', () => {
      const sparql = client.buildMetadataQuery('32021R0694', 'DEU')

      expect(sparql).toContain('GROUP BY ?work')
      expect(sparql).not.toContain('GROUP BY ?title')
      expect(sparql).toContain('AS ?dateForces')
      expect(sparql).toMatch(/GROUP_CONCAT\(DISTINCT STR\(\?dateForceRaw\)/)
      expect(sparql).toMatch(/MIN\(\?dateDocRaw\) AS \?dateDoc/)
      expect(sparql).toMatch(/GROUP_CONCAT\(DISTINCT STR\(\?dateEndRaw\); separator="\|\|\|"\) AS \?dateEnds/)
      expect(sparql).toMatch(/SAMPLE\(\?titleRaw\) AS \?title/)
      expect(sparql).toMatch(/SAMPLE\(\?inForceRaw\) AS \?inForce/)
      expect(sparql).toMatch(/GROUP_CONCAT\(DISTINCT STR\(\?dateTransRaw\); separator="\|\|\|"\) AS \?dateTrans/)
      expect(sparql).toMatch(/SAMPLE\(\?resTypeRaw\) AS \?resType/)
    })
  })

  // =========================================================================
  // metadataQuery()
  // =========================================================================
  describe('metadataQuery()', () => {
    function makeMetadataSparqlResponse(binding: Record<string, { type: string; value: string }>) {
      return {
        results: {
          bindings: [binding],
        },
      }
    }

    // Shaped like the verified live probe result for CELEX 32016R0679 (GDPR),
    // except date_end_of_validity carries a real (non-sentinel) date here so the
    // "all fields populated" case is distinct from the dedicated sentinel case.
    const fullBinding = {
      title: {
        type: 'literal',
        value: 'Verordnung (EU) 2016/679 des Europäischen Parlaments und des Rates',
      },
      dateDoc: { type: 'literal', value: '2016-04-27' },
      dateForces: { type: 'literal', value: '2018-05-25|||2016-05-24' },
      dateEnds: { type: 'literal', value: '2030-12-31' },
      inForce: { type: 'literal', value: '1' },
      dateTrans: { type: 'literal', value: '2023-01-01' },
      resType: { type: 'literal', value: 'REG' },
      authors: {
        type: 'literal',
        value: 'Europäisches Parlament|||Rat der Europäischen Union',
      },
      eurovoc: { type: 'literal', value: 'Datenschutz|||persönliche Daten' },
      dirCodes: {
        type: 'literal',
        value: '152020: Unterrichtung, Aufklärung und Vertretung der Verbraucher|||1940: Aktionsprogramme',
      },
      legalBases: { type: 'literal', value: '12012E016' },
    }

    it('M6 – returns MetadataResult with all fields populated', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(fullBinding),
      })

      const result = await client.metadataQuery('32016R0679', 'DEU')

      expect(result).toMatchObject({
        celex_id: '32016R0679',
        date_document: '2016-04-27',
        date_entry_into_force: '2016-05-24',
        date_application: null,
        dates_effect: [
          { date: '2016-05-24', type: 'unknown', note: null },
          { date: '2018-05-25', type: 'unknown', note: null },
        ],
        date_end_of_validity: '2030-12-31',
        dates_end_of_validity: ['2030-12-31'],
        in_force: true,
        date_transposition: '2023-01-01',
        dates_transposition: ['2023-01-01'],
        resource_type: 'REG',
        authors: ['Europäisches Parlament', 'Rat der Europäischen Union'],
        eurovoc_concepts: ['Datenschutz', 'persönliche Daten'],
        directory_codes: [
          '152020: Unterrichtung, Aufklärung und Vertretung der Verbraucher',
          '1940: Aktionsprogramme',
        ],
        legal_basis: ['12012E016'],
      })
      expect(result.eurlex_url).toContain('CELEX:32016R0679')
      expect(result.eurlex_url).toContain('/de/')
    })

    it('M6b – normalizes the 9999-12-31 end-of-validity sentinel to null and empty array', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            dateEnds: { type: 'literal', value: '9999-12-31' },
          }),
      })

      const result = await client.metadataQuery('32016R0679', 'DEU')
      expect(result.date_end_of_validity).toBeNull()
      expect(result.dates_end_of_validity).toEqual([])
      // other dates unaffected
      expect(result.date_document).toBe('2016-04-27')
      expect(result.date_entry_into_force).toBe('2016-05-24')
    })

    it('M6g – preserves concrete end-of-validity dates alongside 9999-12-31 without implying full invalidity (A19)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            dateEnds: { type: 'literal', value: '9999-12-31|||2025-07-08|||2020-01-01' },
          }),
      })

      const result = await client.metadataQuery('32015L2366', 'ENG')
      expect(result.date_end_of_validity).toBeNull()
      expect(result.dates_end_of_validity).toEqual(['2020-01-01', '2025-07-08'])
    })

    it('M6h – returns latest concrete end-of-validity date when no sentinel is present (A19)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            dateEnds: { type: 'literal', value: '2025-12-31|||2020-01-01|||2025-12-31' },
          }),
      })

      const result = await client.metadataQuery('31995L0046', 'ENG')
      expect(result.date_end_of_validity).toBe('2025-12-31')
      expect(result.dates_end_of_validity).toEqual(['2020-01-01', '2025-12-31'])
    })

    it('M6i – preserves all distinct transposition dates sorted ascending and sets scalar to earliest (A04)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            dateTrans: { type: 'literal', value: '2023-03-23|||2016-07-03|||2018-01-03|||2016-07-03' },
          }),
      })

      const result = await client.metadataQuery('32014L0065', 'ENG')
      expect(result.date_transposition).toBe('2016-07-03')
      expect(result.dates_transposition).toEqual(['2016-07-03', '2018-01-03', '2023-03-23'])
    })

    it('M6c – parses multiple legal bases into an array', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            legalBases: { type: 'literal', value: '12012E016|||12012E114' },
          }),
      })

      const result = await client.metadataQuery('32016R0679', 'DEU')
      expect(result.legal_basis).toEqual(['12012E016', '12012E114'])
    })

    it('M6d – picks the earliest entry-into-force date not before date_document (DSA)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            dateDoc: { type: 'literal', value: '2022-10-19' },
            dateForces: { type: 'literal', value: '2022-02-17|||2022-11-16' },
          }),
      })

      const result = await client.metadataQuery('32022R2065', 'DEU')
      expect(result.date_entry_into_force).toBe('2022-11-16')
      expect(result.dates_effect.map((d) => d.date)).toEqual(['2022-02-17', '2022-11-16'])
      expect(result.dates_effect.every((d) => d.type === 'unknown' && d.note === null)).toBe(true)
    })

    it('M6e – no entry-into-force dates → null and empty dates_effect', async () => {
      const { dateForces: _omit, ...withoutDates } = fullBinding
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(withoutDates),
      })

      const result = await client.metadataQuery('32016R0679', 'DEU')
      expect(result.date_entry_into_force).toBeNull()
      expect(result.dates_effect).toEqual([])
      expect(result.date_application).toBeNull()
    })

    // Renamed from M6d to avoid colliding with the DSA/empty-dates tests above.
    it('M6f – directory codes preserve combined and label-less entries', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            // one entry with a label, one entry that is a bare code tail (no label)
            dirCodes: { type: 'literal', value: '152020: Consumer information|||1940' },
          }),
      })

      const result = await client.metadataQuery('32016R0679', 'DEU')
      expect(result.directory_codes).toEqual(['152020: Consumer information', '1940'])
    })

    it('M7 – returns null dates and empty arrays for missing optional fields', async () => {
      const minimalBinding = {
        title: { type: 'literal', value: 'Minimal document' },
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(minimalBinding),
      })

      const result = await client.metadataQuery('32021R0694', 'DEU')

      expect(result.title).toBe('Minimal document')
      expect(result.date_document).toBeNull()
      expect(result.date_entry_into_force).toBeNull()
      expect(result.date_end_of_validity).toBeNull()
      expect(result.dates_end_of_validity).toEqual([])
      expect(result.in_force).toBeNull()
      expect(result.date_transposition).toBeNull()
      expect(result.dates_transposition).toEqual([])
      expect(result.resource_type).toBe('')
      expect(result.authors).toEqual([])
      expect(result.eurovoc_concepts).toEqual([])
      expect(result.directory_codes).toEqual([])
      expect(result.legal_basis).toEqual([])
    })

    it('M7b – throws when no bindings returned (CELEX not found)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: { bindings: [] } }),
      })

      await expect(client.metadataQuery('39999X0000', 'DEU')).rejects.toThrow(
        'No metadata found for CELEX: 39999X0000'
      )
    })

    it('M8 – throws on SPARQL endpoint error (HTTP 500, after exhausting retries)', async () => {
      // 5xx is retryable: 1 initial attempt + 2 retries = 3 total calls
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })

      const retryClient = new CellarClient({ retryDelayFn: async () => {} })
      await expect(retryClient.metadataQuery('32021R0694', 'DEU')).rejects.toThrow(
        'SPARQL endpoint error: 500'
      )
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('M8b – correctly parses in_force as boolean', async () => {
      // Each case below queries the *same* celexId/language — metadataQuery()
      // now caches by that key (Task 6), so a fresh client per case is
      // required here to actually exercise each mocked response instead of
      // serving the first one's cached result.

      // true case
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            inForce: { type: 'literal', value: 'true' },
          }),
      })
      const resultTrue = await new CellarClient().metadataQuery('32021R0694', 'DEU')
      expect(resultTrue.in_force).toBe(true)

      // false case
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            inForce: { type: 'literal', value: 'false' },
          }),
      })
      const resultFalse = await new CellarClient().metadataQuery('32021R0694', 'DEU')
      expect(resultFalse.in_force).toBe(false)

      // "1" case (xsd:boolean alternate)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            inForce: { type: 'literal', value: '1' },
          }),
      })
      const result1 = await new CellarClient().metadataQuery('32021R0694', 'DEU')
      expect(result1.in_force).toBe(true)

      // "0" case (xsd:boolean alternate)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            inForce: { type: 'literal', value: '0' },
          }),
      })
      const result0 = await new CellarClient().metadataQuery('32021R0694', 'DEU')
      expect(result0.in_force).toBe(false)

      // missing case
      const { inForce: _removed, ...bindingNoForce } = fullBinding
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(bindingNoForce),
      })
      const resultNull = await new CellarClient().metadataQuery('32021R0694', 'DEU')
      expect(resultNull.in_force).toBeNull()
    })

    it('M8c – correctly splits GROUP_CONCAT values into arrays', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () =>
          makeMetadataSparqlResponse({
            ...fullBinding,
            authors: { type: 'literal', value: 'Author A|||Author B|||Author C' },
            eurovoc: { type: 'literal', value: 'concept1' },
            dirCodes: { type: 'literal', value: '' },
            legalBases: { type: 'literal', value: '' },
          }),
      })

      const result = await client.metadataQuery('32021R0694', 'DEU')

      expect(result.authors).toEqual(['Author A', 'Author B', 'Author C'])
      expect(result.eurovoc_concepts).toEqual(['concept1'])
      expect(result.directory_codes).toEqual([])
      expect(result.legal_basis).toEqual([])
    })
  })

  // =========================================================================
  // metadataQuery() caching (Task 6)
  // =========================================================================
  describe('metadataQuery() caching', () => {
    function makeMetadataSparqlResponse(binding: Record<string, { type: string; value: string }>) {
      return { results: { bindings: [binding] } }
    }

    const minimalBinding = { title: { type: 'literal', value: 'Minimal document' } }

    it('CACHE-M1 – caches a successful result: two identical calls hit fetch once', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(minimalBinding),
      })

      const cachingClient = new CellarClient()
      const first = await cachingClient.metadataQuery('32021R0694', 'DEU')
      const second = await cachingClient.metadataQuery('32021R0694', 'DEU')

      expect(first.title).toBe('Minimal document')
      expect(second.title).toBe('Minimal document')
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('CACHE-M2 – does NOT cache a "not found" error: the second call retries against fetch', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: { bindings: [] } }) })

      const cachingClient = new CellarClient()
      await expect(cachingClient.metadataQuery('39999X0000', 'DEU')).rejects.toThrow(
        'No metadata found for CELEX: 39999X0000',
      )
      expect(mockFetch).toHaveBeenCalledTimes(1)

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(minimalBinding),
      })
      const second = await cachingClient.metadataQuery('39999X0000', 'DEU')

      expect(second.title).toBe('Minimal document')
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('CACHE-M3 – a different language produces a different cache entry', async () => {
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => makeMetadataSparqlResponse(minimalBinding) })
        .mockResolvedValueOnce({ ok: true, json: async () => makeMetadataSparqlResponse(minimalBinding) })

      const cachingClient = new CellarClient()
      await cachingClient.metadataQuery('32021R0694', 'DEU')
      await cachingClient.metadataQuery('32021R0694', 'ENG')

      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('CACHE-M4 – expires after the injected clock advances past the 6h TTL', async () => {
      let now = 0
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => makeMetadataSparqlResponse(minimalBinding) })
        .mockResolvedValueOnce({ ok: true, json: async () => makeMetadataSparqlResponse(minimalBinding) })

      const cachingClient = new CellarClient({ now: () => now })
      await cachingClient.metadataQuery('32021R0694', 'DEU')

      now += 6 * 60 * 60 * 1000 // exactly 6h later — TTL boundary, must be expired
      await cachingClient.metadataQuery('32021R0694', 'DEU')

      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('CACHE-M5 – mutating a returned result does not affect a subsequent cache hit', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => makeMetadataSparqlResponse(minimalBinding),
      })

      const cachingClient = new CellarClient()
      const first = await cachingClient.metadataQuery('32021R0694', 'DEU')
      first.title = 'MUTATED'

      const second = await cachingClient.metadataQuery('32021R0694', 'DEU')

      expect(second.title).toBe('Minimal document')
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps untranslated works but prefers a sibling with a translated title', async () => {
    const query = client.buildMetadataQuery('62021CJ0667', 'ENG')
    expect(query).toMatch(
      /OPTIONAL\s*\{\s*\?expr cdm:expression_belongs_to_work \?work\s*\.[^}]*language\/ENG>[^}]*expression_title \?titleRaw[^}]*\}/,
    )
    const dateDoc = { value: '2023-12-21' }
    const bindings = [{ dateDoc }, { title: { value: 'Translated judgment' }, dateDoc }]
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings } }))
    expect((await client.metadataQuery('62021CJ0667', 'ENG')).title).toBe('Translated judgment')
  })

  it.each(['1', 'true'])('prefers the indexed work when two siblings have a title (do_not_index=%s)', async (flag) => {
    const sparse = { title: { value: 'Duplicate' }, doNotIndex: { value: flag } }
    const indexed = { title: { value: 'Proposal' }, dateEnds: { value: '1989-06-20' } }
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings: [sparse, indexed] } }))
    const result = await client.metadataQuery('51989PC0094', 'ENG')
    expect(result.title).toBe('Proposal')
    expect(result.date_end_of_validity).toBe('1989-06-20')
    expect(result.dates_end_of_validity).toEqual(['1989-06-20'])
    expect(mockFetch.mock.calls[0][1].body).toContain('cdm:do_not_index')
  })

  it('prefers the requested translation even when only the untranslated work is indexed', async () => {
    const bindings = [
      { dateDoc: { value: '2023-12-21' } },
      { title: { value: 'Translated judgment' }, doNotIndex: { value: '1' } },
    ]
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings } }))
    expect((await client.metadataQuery('62021CJ0667', 'ENG')).title).toBe('Translated judgment')
  })

  it('retains a lone work even if Cellar marks it do_not_index', async () => {
    const bindings = [{ title: { value: 'Only work' }, doNotIndex: { value: '1' } }]
    mockFetch.mockResolvedValueOnce(Response.json({ results: { bindings } }))
    expect((await client.metadataQuery('51989PC0094', 'ENG')).title).toBe('Only work')
  })
})
