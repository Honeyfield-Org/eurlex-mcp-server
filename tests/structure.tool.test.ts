import { stripHtml } from '../src/utils.js'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { StructureResult } from '../src/types.js'

const { mockResolveCelexId, mockFetchDocument } = vi.hoisted(() => ({
  mockResolveCelexId: vi.fn(),
  mockFetchDocument: vi.fn(),
}))

vi.mock('../src/services/cellarClient.js', () => ({
  CellarClient: vi.fn(),
  sharedCellarClient: {
    resolveCelexId: mockResolveCelexId,
    fetchDocumentWithSource: async (celexId: string, ...args: unknown[]) => ({
      celexId, content: await mockFetchDocument(celexId, ...args),
    }),
  },
}))

import { handleEurlexStructure } from '../src/tools/structure.js'

// stripHtml + parseOutline are exercised for real (only the network is mocked).
const XHTML =
  '<html><body>\n' +
  '<p class="oj-ti-section-1">CHAPTER I</p>\n<p class="oj-ti-section-2">GENERAL PROVISIONS</p>\n' +
  '<p class="oj-ti-art">Article 1</p>\n<p class="oj-sti-art">Subject matter</p>\n' +
  '<p class="oj-ti-art">Article 2</p>\n<p class="oj-sti-art">Scope</p>\n' +
  '</body></html>'

beforeEach(() => {
  vi.clearAllMocks()
  mockResolveCelexId.mockImplementation(async (i: { celex_id?: string }) => i.celex_id ?? '32024R1689')
  mockFetchDocument.mockResolvedValue(stripHtml(XHTML))
})

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text) as StructureResult

describe('handleEurlexStructure()', () => {
  it('ST1 – celex_id: returns an outline with correct offsets and echoes the resolved CELEX', async () => {
    const res = await handleEurlexStructure({ celex_id: '32024R1689', language: 'ENG' })
    expect(res.isError).toBeFalsy()

    const out = parse(res)
    expect(out.celex_id).toBe('32024R1689')
    expect(out.language).toBe('ENG')
    expect(out.outline.map((e) => e.label)).toEqual(['CHAPTER I', 'Article 1', 'Article 2'])
    expect(out.total_headings).toBe(3)
    expect(out.returned).toBe(3)
    expect(out.truncated).toBe(false)
    expect(out.source_url).toContain('32024R1689')

    // Offset coupling holds through the tool: the stripped text at Article 1's
    // offset begins with the Article 1 heading.
    const stripped = XHTML.replace(/<[^>]*>/g, '')
    const art1 = out.outline.find((e) => e.label === 'Article 1')!
    expect(stripped.slice(art1.offset).startsWith('Article 1')).toBe(true)
  })

  it('ST2 – eli: forwards the identifier to resolveCelexId and uses the resolved CELEX', async () => {
    mockResolveCelexId.mockResolvedValueOnce('32016R0679')

    const res = await handleEurlexStructure({ eli: 'reg/2016/679', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    expect(mockResolveCelexId).toHaveBeenCalledWith(expect.objectContaining({ eli: 'reg/2016/679' }))
    expect(parse(res).celex_id).toBe('32016R0679')
  })

  it('ST3 – forwards the language to fetchDocument', async () => {
    await handleEurlexStructure({ celex_id: '32024R1689', language: 'DEU' })
    expect(mockFetchDocument).toHaveBeenCalledWith('32024R1689', 'DEU', 'plain')
  })

  it('ST4 – rejects when more than one identifier is provided (XOR)', async () => {
    const res = await handleEurlexStructure({
      celex_id: '32024R1689',
      eli: 'reg/2016/679',
      language: 'ENG',
    })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('only one identifier')
    expect(mockFetchDocument).not.toHaveBeenCalled()
  })

  it('ST5 – rejects when no identifier is provided', async () => {
    const res = await handleEurlexStructure({ language: 'ENG' })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('exactly one identifier')
  })

  it('ST6 – structureless document: empty outline with an explanatory note, not an error', async () => {
    mockFetchDocument.mockResolvedValueOnce('A short unstructured decision.')

    const res = await handleEurlexStructure({ celex_id: '32024D0001', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    const out = parse(res)
    expect(out.outline).toEqual([])
    expect(out.total_headings).toBe(0)
    expect(out.note).toContain('No chapter/section/article/annex headings')
  })

  it('ST6a – truncated outline: returned entries capped but total_headings and note reflect the full count', async () => {
    // Generate XHTML with 305 articles (exceeds the 300-entry cap).
    // Each article is on its own line in the stripped plain text.
    const lines: string[] = ['<html><body>']
    for (let n = 1; n <= 305; n++) {
      lines.push(`<p class="oj-ti-art">Article ${n}</p>`)
      lines.push(`<p class="oj-sti-art">Title of article ${n}</p>`)
    }
    lines.push('</body></html>')
    const html = lines.join('\n')
    mockFetchDocument.mockResolvedValueOnce(stripHtml(html))

    const res = await handleEurlexStructure({ celex_id: '32024R1689', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    const out = parse(res)
    expect(out.total_headings).toBe(305)
    expect(out.returned).toBe(300)
    expect(out.truncated).toBe(true)
    expect(out.note).toBe('Outline truncated to 300 of 305 headings.')
  })

  it('ST7 – surfaces a fetch error as a structured error', async () => {
    mockFetchDocument.mockRejectedValueOnce(new Error('Document not found: 32024R9999.'))

    const res = await handleEurlexStructure({ celex_id: '32024R9999', language: 'ENG' })

    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('Document not found')
  })

  it.each(['62012CC0131', '62024TC0312', '62024CP0312'])(
    'outlines standalone and inline AG paragraphs in %s (#112)',
    async (celex_id) => {
      const plain = stripHtml(
        '<p>Opinion &sect; &#x1f600;</p>\r\n\r\n<p>1.</p>\r\n\r\n<p>Introduction</p>' +
          '\n\n2025\n\n<p>1. A list item</p><p>1.2. A subheading</p><p>9. A quotation</p>' +
          '<p> 2.\u00a0\u00a0Like any employer</p><p>3.14 is a decimal</p><p>3. Conclusion</p>',
      )
      mockFetchDocument.mockResolvedValueOnce(plain)
      const out = parse(await handleEurlexStructure({ celex_id, language: 'ENG' }))
      expect(out.outline.map((e) => e.label)).toEqual(['Paragraph 1', 'Paragraph 2', 'Paragraph 3'])
      expect(plain.slice(out.outline[1].offset)).toMatch(/^2\.\s+Like any employer/)
      expect(plain.slice(out.outline[2].offset)).toBe('3. Conclusion')
    },
  )

  it.each(['62018CC0311', '62013CV0002'])('skips contents and subheadings before standalone opinion markers in %s', async (celex_id) => {
    const plain = stripHtml(
      '<p>1. First topic</p><p>2. Second topic</p><p>Introduction</p>' +
        '<p>1.</p><p>First paragraph</p><p>2. Subheading</p><p>2.</p><p>Second paragraph</p>',
    )
    mockFetchDocument.mockResolvedValueOnce(plain)
    const out = parse(await handleEurlexStructure({ celex_id, language: 'ENG' }))
    expect(out.outline.map((e) => e.offset)).toEqual([
      plain.indexOf('1.\nFirst paragraph'),
      plain.indexOf('2.\nSecond paragraph'),
    ])
  })

  it('keeps dotted lists out of CRLF judgment outlines (#112)', async () => {
    const plain = stripHtml('Judgment\r\n\r\n 1\r\n\r\nFirst\r\n\r\n1.\r\n\r\n2. List')
    mockFetchDocument.mockResolvedValueOnce(plain)
    const out = parse(await handleEurlexStructure({ celex_id: '62012CJ0131', language: 'ENG' }))
    expect(out.outline.map((e) => e.label)).toEqual(['Paragraph 1'])
    expect(plain.slice(out.outline[0].offset)).toMatch(/^1\n\nFirst/)
  })

  // Judgments have bare-number markers surrounded by blank lines.
  const CASELAW_XHTML =
    '<html><body>\n' +
    '<p>The Court gives the following judgment.</p>\n\n' +
    '<p>1</p>\n\n' +
    '<p>First paragraph of the judgment.</p>\n\n' +
    '<p>2</p>\n\n' +
    '<p>Second paragraph of the judgment.</p>\n' +
    '</body></html>'

  it('ST8 – case-law CELEX (sector 6) surfaces numbered paragraphs', async () => {
    mockResolveCelexId.mockResolvedValueOnce('62017CJ0573')
    mockFetchDocument.mockResolvedValueOnce(stripHtml(CASELAW_XHTML))

    const res = await handleEurlexStructure({ celex_id: '62017CJ0573', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    const out = parse(res)
    expect(out.outline.map((e) => e.label)).toEqual(['Paragraph 1', 'Paragraph 2'])
  })

  it('ST9 – gating: the SAME fixture with a sector-3 CELEX yields no paragraphs', async () => {
    mockResolveCelexId.mockResolvedValueOnce('32024R1689')
    mockFetchDocument.mockResolvedValueOnce(stripHtml(CASELAW_XHTML))

    const res = await handleEurlexStructure({ celex_id: '32024R1689', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    const out = parse(res)
    expect(out.outline).toEqual([])
    expect(out.total_headings).toBe(0)
  })

  it('warns when only quoted article headings are detected in a judgment (#132)', async () => {
    mockFetchDocument.mockResolvedValueOnce('Legal context\nArticle 1\nScope\nArticle 2\nDefinitions')
    const out = parse(await handleEurlexStructure({ celex_id: '62012CJ0131', language: 'ENG' }))
    expect(out.outline.map((e) => e.label)).toEqual(['Article 1', 'Article 2'])
    expect(out.note).toContain('No numbered paragraphs')
  })

  it('ST10 – empty case-law outline: note mentions numbered paragraphs, not heading words', async () => {
    mockResolveCelexId.mockResolvedValueOnce('62017CO0999')
    mockFetchDocument.mockResolvedValueOnce(
      'A very short order with no numbered paragraphs.',
    )

    const res = await handleEurlexStructure({ celex_id: '62017CO0999', language: 'ENG' })

    expect(res.isError).toBeFalsy()
    const out = parse(res)
    expect(out.outline).toEqual([])
    expect(out.note).toContain('numbered paragraph')
    expect(out.note).not.toMatch(/PDF|short order/i)
  })
})

describe('handleEurlexStructure() – consolidated CELEX (issue #86)', () => {
  // Shape of a consolidated text: amendment markers (▼B, ▼M1) on their own lines,
  // an inserted article ("Article 5a"), no recitals.
  const CONSOLIDATED_XHTML =
    '<html><body>\n' +
    '<p class="title-doc-first">02015L2366 — EN — 17.01.2025 — 002.001</p>\n' +
    '<p class="modref">▼B</p>\n' +
    '<p class="title-division-1">TITLE I</p>\n<p class="title-division-2">SUBJECT MATTER</p>\n' +
    '<p class="title-article-norm">Article 1</p>\n<p class="stitle-article-norm">Subject matter</p>\n' +
    '<p class="modref">▼M1</p>\n' +
    '<p class="title-article-norm">Article 5a</p>\n<p class="stitle-article-norm">Inserted</p>\n' +
    '</body></html>'

  it('ST-CX1 – outlines a consolidated CELEX and echoes it for the follow-up fetch', async () => {
    mockFetchDocument.mockResolvedValueOnce(stripHtml(CONSOLIDATED_XHTML))

    const result = await handleEurlexStructure({ celex_id: '02015L2366-20250117', language: 'ENG' })
    const out = result.structuredContent as StructureResult

    expect(mockFetchDocument).toHaveBeenCalledWith('02015L2366-20250117', 'ENG', 'plain')
    expect(out.celex_id).toBe('02015L2366-20250117')
    expect(out.source_url).toContain('/celex/02015L2366-20250117')
    expect(out.outline.map((e) => e.label)).toEqual(['TITLE I', 'Article 1', 'Article 5a'])
    expect(out.outline.find((e) => e.label === 'Article 5a')?.title).toBe('Inserted')
  })
})
