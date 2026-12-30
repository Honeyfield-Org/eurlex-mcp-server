import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CellarClient } from '../src/services/cellarClient.js'

const mockFetch = vi.fn()

beforeEach(() => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
})

/** Helper: mock a SPARQL response returning a consolidated CELEX ID */
function mockSparqlCelexResponse(celex: string, eli?: string) {
  return {
    ok: true,
    json: async () => ({
      results: {
        bindings: [{ celex: { type: 'literal', value: celex }, ...(eli && { eli: { value: eli } }) }],
      },
    }),
  }
}

/** Helper: mock a SPARQL response with no results */
function mockSparqlEmptyResponse() {
  return {
    ok: true,
    json: async () => ({ results: { bindings: [] } }),
  }
}

/** Helper: mock a Cellar REST document response */
function mockDocumentResponse(content: string) {
  return {
    ok: true,
    text: async () => content,
  }
}

describe('fetchConsolidated()', () => {
  it('CO4 – step 1: queries SPARQL for consolidated CELEX ID', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Consolidated text</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('reg', 2024, 1689, 'DEU')

    // First call should be SPARQL to find consolidated CELEX
    const [url1, opts1] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url1).toContain('sparql')
    expect(opts1.body).toContain('02024R1689')
  })

  it('CO4b – step 2: fetches document from Cellar REST using resolved CELEX', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Consolidated text</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('reg', 2024, 1689, 'DEU')

    // Second call should be Cellar REST with the consolidated CELEX
    const [url2, opts2] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(url2).toContain('publications.europa.eu/resource/celex/02024R1689-20240712')
    expect((opts2.headers as Record<string, string>).Accept).toBe('application/xhtml+xml, text/html')
    expect((opts2.headers as Record<string, string>)['Accept-Language']).toBe('de')
  })

  it('CO5 – returns content, eliUrl and consolidatedCelex', async () => {
    mockFetch
      .mockResolvedValueOnce(
        mockSparqlCelexResponse(
          '02022L2555-20230101',
          'http://data.europa.eu/eli/dir/2022/2555/2023-01-01',
        ),
      )
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Artikel 1</body></html>'))

    const client = new CellarClient()
    const result = await client.fetchConsolidated('dir', 2022, 2555, 'DEU')

    expect(result.content).toContain('Artikel 1')
    expect(result.eliUrl).toContain('data.europa.eu/eli/dir/2022/2555')
    expect(result.consolidatedCelex).toBe('02022L2555-20230101')
  })

  it('CO6 – throws when no consolidated CELEX found via SPARQL', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlEmptyResponse())

    const client = new CellarClient()
    await expect(client.fetchConsolidated('reg', 9999, 9999, 'DEU'))
      .rejects.toThrow(/eurlex_fetch/)
  })

  it('CO6-EN – "no consolidated CELEX" error message is in English', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlEmptyResponse())

    const client = new CellarClient()
    await expect(client.fetchConsolidated('reg', 9999, 9999, 'DEU')).rejects.toThrow(
      'No consolidated version available for reg/9999/9999. Use eurlex_fetch with the CELEX ID for the original OJ version.',
    )
  })

  it('CO-404-EN – "consolidated document not retrievable" error message is in English', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce({ ok: false, status: 404 })

    const client = new CellarClient()
    let caught: unknown
    try {
      await client.fetchConsolidated('reg', 2024, 1689, 'DEU')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    const message = (caught as Error).message
    expect(message).toBe(
      'No consolidated version available for reg/2024/1689 (02024R1689-20240712 could not be retrieved). Use eurlex_fetch with the CELEX ID for the original OJ version.',
    )
    // No German words should remain
    expect(message).not.toMatch(/Keine|verfügbar|Verwenden|konsolidierte|Fassung/)
  })

  it('CO6b – maps doc_type to CELEX prefix correctly (R=reg, L=dir, D=dec)', async () => {
    // Test directive
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02019L1024-20240101'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Directive content</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('dir', 2019, 1024, 'DEU')

    const sparqlBody = (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string
    expect(sparqlBody).toContain('02019L1024')
  })

  it('CO-ENG – uses correct Accept-Language for ENG', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02016R0679-20180525'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>English content</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('reg', 2016, 679, 'ENG')

    const [, opts2] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect((opts2.headers as Record<string, string>)['Accept-Language']).toBe('en')
  })

  it('CO-FRA – uses correct Accept-Language for FRA', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02016R0679-20180525'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Contenu français</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('reg', 2016, 679, 'FRA')

    const [, opts2] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect((opts2.headers as Record<string, string>)['Accept-Language']).toBe('fr')
  })

  it('CO-404 – throws with eurlex_fetch hint when Cellar REST returns 404', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce({ ok: false, status: 404 })

    const client = new CellarClient()
    await expect(client.fetchConsolidated('reg', 2024, 1689, 'DEU'))
      .rejects.toThrow(/eurlex_fetch/)
  })

  it('CO-500 – handles non-404 HTTP errors from Cellar REST (after exhausting retries)', async () => {
    // 5xx on the REST step is retryable: 1 initial attempt + 2 retries = 3 total REST calls
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02016R0679-20180525'))
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: false, status: 500 })

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.fetchConsolidated('reg', 2016, 679, 'ENG'))
      .rejects.toThrow(/500/)
    expect(mockFetch).toHaveBeenCalledTimes(4)
  })

  it('CO-DEC – maps dec doc_type to D in CELEX prefix', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02021D0914-20230101'))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Decision content</body></html>'))

    const client = new CellarClient()
    await client.fetchConsolidated('dec', 2021, 914, 'DEU')

    const sparqlBody = (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string
    expect(sparqlBody).toContain('02021D0914')
  })
})

// ===========================================================================
// findConsolidatedCelex() caching (Task 6)
// ===========================================================================
describe('findConsolidatedCelex() caching', () => {
  it('CACHE-C1 – caches a successful lookup: two identical calls hit fetch once', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))

    const client = new CellarClient()
    const first = await client.findConsolidatedCelex('reg', 2024, 1689)
    const second = await client.findConsolidatedCelex('reg', 2024, 1689)

    expect(first).toBe('02024R1689-20240712')
    expect(second).toBe('02024R1689-20240712')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CACHE-C2 – caches a legitimate `null` ("not found") result: second call does not hit fetch', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlEmptyResponse())

    const client = new CellarClient()
    const first = await client.findConsolidatedCelex('reg', 9999, 9999)
    const second = await client.findConsolidatedCelex('reg', 9999, 9999)

    expect(first).toBeNull()
    expect(second).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CACHE-C3 – does NOT cache an error: the second call retries against fetch', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error' })

    const client = new CellarClient({ retryDelayFn: async () => {} })
    await expect(client.findConsolidatedCelex('reg', 2024, 1689)).rejects.toThrow(
      'SPARQL endpoint error: 500',
    )
    expect(mockFetch).toHaveBeenCalledTimes(3)

    mockFetch.mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
    const second = await client.findConsolidatedCelex('reg', 2024, 1689)

    expect(second).toBe('02024R1689-20240712')
    expect(mockFetch).toHaveBeenCalledTimes(4)
  })

  it('CACHE-C4 – a different docType/year/number produces a different cache entry', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce(mockSparqlCelexResponse('02016R0679-20160504'))

    const client = new CellarClient()
    await client.findConsolidatedCelex('reg', 2024, 1689)
    await client.findConsolidatedCelex('reg', 2016, 679)

    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('CACHE-C5 – expires after the injected clock advances past the 6h TTL', async () => {
    let now = 0
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))
      .mockResolvedValueOnce(mockSparqlCelexResponse('02024R1689-20240712'))

    const client = new CellarClient({ now: () => now })
    await client.findConsolidatedCelex('reg', 2024, 1689)

    now += 6 * 60 * 60 * 1000 // exactly 6h later — TTL boundary, must be expired
    await client.findConsolidatedCelex('reg', 2024, 1689)

    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})

// ===========================================================================
// Issue #85 — future-dated consolidations are never the "current" version
// ===========================================================================
/** Helper: mock a SPARQL response listing several consolidated CELEX IDs (newest first). */
function mockSparqlCelexListResponse(celexes: string[]) {
  return {
    ok: true,
    json: async () => ({
      results: { bindings: celexes.map((value) => ({ celex: { type: 'literal', value } })) },
    }),
  }
}

/** Fixed clock at the given ISO instant. */
const at = (iso: string) => () => Date.parse(iso)

// Live Cellar state for the Accounting Directive on 2026-11-24 (issue #85).
const ACCOUNTING_DIRECTIVE = [
  '02013L0034-20270130',
  '02013L0034-20260318',
  '02013L0034-20250101',
  '02013L0034',
]

describe('findConsolidatedVersions() – issue #85', () => {
  it('CO-F1 – skips a consolidation dated after today and reports it as upcoming', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34)

    expect(versions).toMatchObject({
      current: '02013L0034-20260318',
      upcoming: '02013L0034-20270130',
    })
  })

  it('CO-F2 – a consolidation dated today is the current version', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    const client = new CellarClient({ now: at('2026-03-18T08:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34)

    expect(versions.current).toBe('02013L0034-20260318')
    expect(versions.upcoming).toBe('02013L0034-20270130')
  })

  it('CO-F3 – reports the EARLIEST future consolidation when several are dated after today', async () => {
    mockFetch.mockResolvedValueOnce(
      mockSparqlCelexListResponse([
        '02009L0138-20280101',
        '02009L0138-20270130',
        '02009L0138-20250113',
      ]),
    )

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2009, 138)

    expect(versions).toMatchObject({
      current: '02009L0138-20250113',
      upcoming: '02009L0138-20270130',
    })
  })

  it('CO-F4 – "today" is the Brussels calendar date, not UTC', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    // 23:30 UTC on 29 Jan 2027 is already 30 Jan in Brussels (CET, UTC+1).
    const client = new CellarClient({ now: at('2027-01-29T23:30:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34)

    expect(versions).toMatchObject({ current: '02013L0034-20270130', upcoming: null })
  })

  it('CO-F5 – the cached list is re-filtered on every call, so a date change is picked up without a new query', async () => {
    let now = Date.parse('2027-01-29T20:00:00Z')
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    const client = new CellarClient({ now: () => now })
    expect(await client.findConsolidatedCelex('dir', 2013, 34)).toBe('02013L0034-20260318')

    now = Date.parse('2027-01-30T01:00:00Z') // 5h later: still inside the 6h TTL
    expect(await client.findConsolidatedCelex('dir', 2013, 34)).toBe('02013L0034-20270130')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CO-F6 – an undated (bare) consolidated CELEX still counts as current', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(['02013L0034']))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34)

    expect(versions).toMatchObject({ current: '02013L0034', upcoming: null })
  })

  it('CO-F6b – duplicate CELEX bindings are collapsed client-side', async () => {
    mockFetch.mockResolvedValueOnce(
      mockSparqlCelexListResponse([
        '02013L0034-20260318',
        '02013L0034-20260318',
        '02013L0034-20250101',
      ]),
    )

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    expect(await client.listConsolidatedCelexes('dir', 2013, 34)).toEqual([
      '02013L0034-20260318',
      '02013L0034-20250101',
    ])
  })

  it('CO-F7 – only future consolidations: current is null, upcoming is set', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(['02026R9999-20270601']))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('reg', 2026, 9999)

    expect(versions).toMatchObject({ current: null, upcoming: '02026R9999-20270601' })
    expect(await client.findConsolidatedCelex('reg', 2026, 9999)).toBeNull()
  })
})

describe('fetchConsolidated() – issue #85', () => {
  it('CO-F8 – fetches the current (not the future) consolidation and returns the upcoming one', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>Consolidated text</body></html>'))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const result = await client.fetchConsolidated('dir', 2013, 34, 'ENG')

    expect(result.consolidatedCelex).toBe('02013L0034-20260318')
    expect(result.upcomingConsolidatedCelex).toBe('02013L0034-20270130')
    const [restUrl] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(restUrl).toContain('02013L0034-20260318')
    expect(restUrl).not.toContain('20270130')
  })

  it('CO-F9 – only future consolidations: throws, naming the future date and eurlex_fetch', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(['02026R9999-20270601']))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const error = await client.fetchConsolidated('reg', 2026, 9999, 'ENG').catch((e: Error) => e)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('2027-06-01')
    expect((error as Error).message).toContain('eurlex_fetch')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('CO-F10 – queries all consolidations (no LIMIT 1), newest first', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>x</body></html>'))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    await client.fetchConsolidated('dir', 2013, 34, 'ENG')

    const body = (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string
    expect(body).toContain('ORDER BY DESC(?celex)')
    expect(body).not.toMatch(/LIMIT 1$/m)
  })
})

// Live Cellar state for PSD2 (Directive 2015/2366) on 2026-12-04 (issue #86).
const PSD2 = ['02015L2366-20250117', '02015L2366-20240408', '02015L2366-20151223']

describe('findConsolidatedVersions() with an as-of date – issue #86', () => {
  it('CO-D1 – picks the newest consolidation dated on or before the as-of date', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2015, 2366, '2024-06-30')

    expect(versions).toEqual({
      current: '02015L2366-20240408',
      upcoming: '02015L2366-20250117',
      asOf: '2024-06-30',
    })
  })

  it('CO-D2 – a consolidation dated exactly on the as-of date is the one that applies', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2015, 2366, '2024-04-08')

    expect(versions.current).toBe('02015L2366-20240408')
  })

  it('CO-D3 – a future as-of date may select a consolidation dated after today', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34, '2027-06-01')

    expect(versions).toEqual({ current: '02013L0034-20270130', upcoming: null, asOf: '2027-06-01' })
  })

  it('CO-D4 – an as-of date before the earliest consolidation yields no current version', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2015, 2366, '2015-01-01')

    expect(versions).toEqual({ current: null, upcoming: '02015L2366-20151223', asOf: '2015-01-01' })
  })

  it('CO-D5 – with an as-of date an undated (bare) CELEX is never picked: its date is unknown', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(ACCOUNTING_DIRECTIVE))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2013, 34, '2020-01-01')

    expect(versions.current).toBeNull()
    expect(versions.upcoming).toBe('02013L0034-20250101')
  })

  it('CO-D6 – without an as-of date, asOf reports today in Brussels', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    // 23:30 UTC on 3 Dec is already 4 Dec in Brussels.
    const client = new CellarClient({ now: at('2026-12-03T23:30:00Z') })
    const versions = await client.findConsolidatedVersions('dir', 2015, 2366)

    expect(versions.asOf).toBe('2026-12-04')
    expect(versions.current).toBe('02015L2366-20250117')
  })

  it('CO-D7 – the cached version list serves every as-of date: one SPARQL query in total', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    await client.findConsolidatedVersions('dir', 2015, 2366, '2016-01-01')
    await client.findConsolidatedVersions('dir', 2015, 2366, '2024-12-31')
    await client.findConsolidatedVersions('dir', 2015, 2366)

    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

describe('fetchConsolidated() with an as-of date – issue #86', () => {
  it('CO-D8 – fetches the version that applied on the as-of date and returns asOf', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>PSD2 as of 2020</body></html>'))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const result = await client.fetchConsolidated('dir', 2015, 2366, 'ENG', '2020-03-01')

    expect(result.consolidatedCelex).toBe('02015L2366-20151223')
    expect(result.upcomingConsolidatedCelex).toBe('02015L2366-20240408')
    expect(result.asOf).toBe('2020-03-01')
    const [restUrl] = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(restUrl).toContain('/celex/02015L2366-20151223')
  })

  it('CO-D9 – as-of date before the earliest consolidation: throws naming both dates and eurlex_fetch', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(PSD2))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const error = await client
      .fetchConsolidated('dir', 2015, 2366, 'ENG', '2015-01-01')
      .catch((e: Error) => e)

    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain('2015-01-01')
    expect(message).toContain('2015-12-23')
    expect(message).toContain('02015L2366-20151223')
    expect(message).toContain('eurlex_fetch')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

describe('fetchConsolidated() – review follow-ups (issue #86)', () => {
  it('CO-D10 – eli_url is the dated ELI of the returned version', async () => {
    const eli = 'http://data.europa.eu/eli/dir/2015/2366/2024-04-08'
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexResponse('02015L2366-20240408', eli))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>x</body></html>'))

    const client = new CellarClient({ now: at('2026-12-04T10:00:00Z') })
    const result = await client.fetchConsolidated('dir', 2015, 2366, 'ENG', '2024-06-30')

    expect(result.eliUrl).toBe(eli)
  })

  it('CO-D11 – an undated bare consolidation without a stored ELI reports null', async () => {
    mockFetch
      .mockResolvedValueOnce(mockSparqlCelexListResponse(['02013L0034']))
      .mockResolvedValueOnce(mockDocumentResponse('<html><body>x</body></html>'))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const result = await client.fetchConsolidated('dir', 2013, 34, 'ENG')

    expect(result.eliUrl).toBeNull()
  })

  it('CO-D12 – with a date and only an undated consolidation, the error says to omit date', async () => {
    mockFetch.mockResolvedValueOnce(mockSparqlCelexListResponse(['02013L0034']))

    const client = new CellarClient({ now: at('2026-11-24T10:00:00Z') })
    const error = await client
      .fetchConsolidated('dir', 2013, 34, 'ENG', '2020-01-01')
      .catch((e: Error) => e)

    const message = (error as Error).message
    expect(message).toContain('02013L0034')
    expect(message).toMatch(/undated/)
    expect(message).toMatch(/without date|omit date/)
  })
})

// ===========================================================================
// Audit 2026-12-30: A03 (history cut off after 100 versions), A09 (guessed ELI)
// ===========================================================================
describe('consolidation audit – A03 complete version history', () => {
  /** Answers like the endpoint does: rows newest first, cut to the query's own LIMIT. */
  function mockEndpoint(celexes: string[]) {
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (!url.includes('sparql')) return mockDocumentResponse(`<p>${url}</p>`)
      const limit = /LIMIT (\d+)/.exec(init.body as string)
      return mockSparqlCelexListResponse(celexes.slice(0, limit ? Number(limit[1]) : undefined))
    })
  }
  // 153 yearly-stepped versions, newest first: ...-21520101 down to ...-20000101.
  const history = Array.from({ length: 153 }, (_, i) => `02002R0881-${2152 - i}0101`)

  it('A03-1 – finds a version beyond position 100 for a date between two versions', async () => {
    mockEndpoint(history)
    const result = await new CellarClient().fetchConsolidated('reg', 2002, 881, 'ENG', '2010-06-15')
    expect(result.consolidatedCelex).toBe('02002R0881-20100101')
    expect(result.upcomingConsolidatedCelex).toBe('02002R0881-20110101')
  })

  it('A03-2 – names the real earliest version when the date precedes the whole history', async () => {
    mockEndpoint(history)
    await expect(
      new CellarClient().fetchConsolidated('reg', 2002, 881, 'ENG', '1999-12-31'),
    ).rejects.toThrow(/earliest consolidation \(02002R0881-20000101\) is dated 2000-01-01/)
  })

  it('A03-3 – follows versions linked to the act only through an earlier version', async () => {
    // Live 2026-12-30: 02002R0881-20180827 links to 02002R0881-20121212, not to 32002R0881.
    mockEndpoint(history)
    await new CellarClient().listConsolidatedCelexes('reg', 2002, 881)
    expect((mockFetch.mock.calls[0] as [string, RequestInit])[1].body).toContain(
      '?cons cdm:act_consolidated_consolidates_resource_legal+ ?base .',
    )
  })
})

describe('consolidation audit – A09 ELI comes from Cellar', () => {
  const eliBase = 'http://data.europa.eu/eli/'
  function mockVersion(...rows: { celex: string; eli?: string }[]) {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: {
            bindings: rows.map(({ celex, eli }) => ({
              celex: { value: celex },
              ...(eli && { eli: { value: eli } }),
            })),
          },
        }),
      })
      .mockResolvedValueOnce(mockDocumentResponse('<p>x</p>'))
  }

  it.each([
    [2015, 2447, '02015R2447-20260701', 'reg_impl/2015/2447/2026-07-01'],
    [2015, 2446, '02015R2446-20261101', 'reg_del/2015/2446/2026-11-01'],
    [2015, 35, '02015R0035-20241114', 'reg_del/2015/35/2024-11-14'],
    [2016, 679, '02016R0679-20160504', 'reg/2016/679/2016-05-04'],
  ])('A09-1 – %i/%i returns the stored ELI of %s', async (year, number, celex, eli) => {
    mockVersion({ celex, eli: eliBase + eli })
    const client = new CellarClient()
    const result = await client.fetchConsolidated('reg', year, number, 'ENG', '2026-12-30')
    expect(result.eliUrl).toBe(eliBase + eli)
    expect(result.consolidatedCelex).toBe(celex)
    expect((mockFetch.mock.calls[0] as [string, RequestInit])[1].body).toContain(
      'OPTIONAL { ?cons cdm:resource_legal_eli ?eli . }',
    )
  })

  it('A09-2 – reports null instead of guessing when Cellar has no ELI for the version', async () => {
    mockVersion({ celex: '02015R2447-20260701' })
    const result = await new CellarClient().fetchConsolidated('reg', 2015, 2447, 'ENG', '2026-12-30')
    expect(result.eliUrl).toBeNull()
    expect(result.consolidatedCelex).toBe('02015R2447-20260701')
  })

  it('A09-3 – keeps the ELI when a duplicate work of the same CELEX has none', async () => {
    const celex = '02015R2447-20260701'
    const eli = `${eliBase}reg_impl/2015/2447/2026-07-01`
    mockVersion({ celex }, { celex, eli }, { celex })
    const result = await new CellarClient().fetchConsolidated('reg', 2015, 2447, 'ENG', '2026-12-30')
    expect(result.eliUrl).toBe(eli)
  })
})
