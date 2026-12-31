import { describe, expect, it } from 'vitest'

import { sharedCellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexFetch } from '../../src/tools/fetch.js'
import { handleEurlexStructure } from '../../src/tools/structure.js'
import { parseOutline, stripHtml } from '../../src/utils.js'

describe('Cellar plain text and outline offsets (#112, #113)', () => {
  // Counts verified against id/name="pointN" anchors or legacy <dt> terms. These documents
  // also include numbered lists, so a non-empty outline alone is insufficient.
  it.each([
    ['61990CJ0006', 48],
    ['61993CC0415', 287],
    ['62000CJ0003', 129],
    ['62013CV0002', 258],
    ['62024CJ0526', 68],
    ['62000CJ0112', 97],
    ['62012CJ0131', 100],
    ['62018CJ0311', 203],
    ['62012CC0131', 138],
    ['62021CC0579', 98],
    ['62024CC0312', 107],
  ] as const)(
    '%s has one offset per numbered paragraph',
    async (celex_id, count) => {
      const input = { celex_id, language: 'ENG' }
      const result = await handleEurlexStructure(input)
      expect(result.isError).toBeFalsy()
      const paragraphs = result.structuredContent!.outline.filter((e) =>
        e.label.startsWith('Paragraph '),
      )
      expect(paragraphs).toHaveLength(count)
      const plain = await sharedCellarClient.fetchDocument(celex_id, input.language, 'plain')
      expect(plain).not.toMatch(/\r|\n{3,}|&(?:hellip|sect);/)
      for (const [i, entry] of paragraphs.entries()) {
        expect(entry.label).toBe(`Paragraph ${i + 1}`)
        expect(plain.slice(entry.offset, entry.offset + 10)).toMatch(new RegExp(`^${i + 1}\\.?\\s`))
      }
      const page = await handleEurlexFetch({
        ...input,
        format: 'plain',
        max_chars: 1000,
        offset: paragraphs[count - 1].offset,
      })
      expect(page.structuredContent?.total_chars).toBe(result.structuredContent!.total_chars)
      expect(page.structuredContent?.content).toMatch(new RegExp(`^${count}\\.?\\s`))
    },
    60_000,
  )

  it.each([
    ['62000CJ0112', 'DEU', 97, [3, 4, 5, 9]],
    ['62005CJ0341', 'DEU', 121, [13]],
    ['62005CJ0341', 'NLD', 121, [13]],
  ] as const)(
    '%s in %s keeps paragraphs starting with a section sign (#132)',
    async (celex_id, language, count, numbers) => {
      const result = await handleEurlexStructure({ celex_id, language })
      expect(result.isError).toBeFalsy()
      const paragraphs = result.structuredContent!.outline.filter((e) =>
        e.label.startsWith('Paragraph '),
      )
      expect(paragraphs).toHaveLength(count)
      const plain = await sharedCellarClient.fetchDocument(celex_id, language, 'plain')
      for (const n of numbers) {
        const entry = paragraphs[n - 1]
        expect(entry.label).toBe(`Paragraph ${n}`)
        expect(plain.startsWith(`${n} §`, entry.offset)).toBe(true)
      }
    },
    60_000,
  )

  it('Kadi skips the headnotes and quoted paragraph numbers before the outline cap (#132)', async () => {
    const input = { celex_id: '62005CJ0402', language: 'ENG' }
    const result = await handleEurlexStructure(input)
    const plain = await sharedCellarClient.fetchDocument(input.celex_id, input.language, 'plain')
    const out = result.structuredContent!
    expect(out).toMatchObject({ total_headings: 380, returned: 300, truncated: true })
    expect(plain.slice(out.outline[0].offset)).toMatch(/^1 By their appeals/)
    expect(plain.slice(out.outline[217].offset)).toMatch(/^218 With regard to/)
    expect(plain.slice(out.outline[299].offset)).toMatch(/^300 /)
  }, 60_000)

  it.each([
    ['61995CJ0352', 25, '1 By judgment of 3 October 1995'],
    ['62002CC0385', 57, '1. In these Treaty-infringement proceedings'],
    ['61976CJ0086', 11, '1 BY AN ORDER OF 27 JULY 1976'],
    ['61988CC0304', 9, '1 . In these Article 169 proceedings'],
  ] as const)('%s starts in the body and excludes footnotes and percentages (#132)', async (
    celex_id, count, first,
  ) => {
    const result = await handleEurlexStructure({ celex_id, language: 'ENG' })
    const plain = await sharedCellarClient.fetchDocument(celex_id, 'ENG', 'plain')
    const paragraphs = result.structuredContent!.outline.filter(e => e.label.startsWith('Paragraph '))
    expect(paragraphs).toHaveLength(count)
    expect(plain.startsWith(first, paragraphs[0].offset)).toBe(true)
    expect(paragraphs.at(-1)?.label).toBe('Paragraph ' + count)
  }, 60_000)

  it('Schrems II AG offsets match the body anchors, including after the outline cap', async () => {
    const input = { celex_id: '62018CC0311', language: 'ENG' }
    const raw = await sharedCellarClient.fetchDocument(input.celex_id, input.language, 'xhtml')
    const plain = stripHtml(raw)
    // The contents also starts with 1., 2., 3. Count offsets from Cellar's actual
    // point anchors, subtracting the one marker inserted per preceding paragraph.
    const marked = stripHtml(raw.replace(/(id="point\d+"[^>]*>)/gi, '$1\uE000'))
    expect(marked.replaceAll('\uE000', '')).toBe(plain)
    const offsets = Array.from(marked.matchAll(/\uE000/g), (m, i) => m.index! - i)
    expect(offsets).toHaveLength(343)
    const all = parseOutline(plain, 1000, { numberedParagraphs: 'opinion' })
    expect(all.entries.map((e) => e.offset)).toEqual(offsets)
    const result = await handleEurlexStructure(input)
    expect(result.structuredContent).toMatchObject({ total_headings: 343, truncated: true })
    expect(result.structuredContent?.outline.map((e) => e.offset)).toEqual(offsets.slice(0, 300))
  }, 60_000)

  it.each(['31995L0046', '31977L0388'])(
    '%s separates articles in legacy HTML',
    async (celex_id) => {
      const result = await handleEurlexStructure({ celex_id, language: 'ENG' })
      const article = result.structuredContent?.outline.find((e) => e.label === 'Article 1')
      expect(article).toBeDefined()
      const plain = await sharedCellarClient.fetchDocument(celex_id, 'ENG', 'plain')
      expect(plain.slice(article!.offset)).toMatch(/^Article 1\n/)
    },
    60_000,
  )

  it('decodes entities and joins wrapped text in Schmidberger (#123)', async () => {
    const plain = await sharedCellarClient.fetchDocument('62000CJ0112', 'ENG', 'plain')
    expect(plain).toContain('Innsbruck Higher Regional Court')
    expect(plain).not.toMatch(/&(?:uuml|Ouml|szlig|sect|#8211|#9472);/)
    expect(plain).toContain('ü')
  }, 60_000)

  it.each([
    ['62004CC0346', 'DEU', '9. März 2006(1)'],
    ['62008CC0203', 'SWE', '17 december 2009(1)'],
    ['62008CC0203', 'ITA', '17 dicembre 2009 (1)'],
    ['62005CC0222', 'ITA', '1° marzo 2007 (1)'],
    ['62005CC0363', 'MLT', '1 ta’ Marzu 2007(1)'],
    ['62005CC0222', 'HUN', '2007. március 1‑je(1)'],
    ['62005CC0363', 'HUN', '2007. március 1‑je(1)'],
    ['62005CC0305', 'BUL', '14 декември 2006 година(1)'],
  ] as const)('%s in %s keeps one note after an entity-encoded date', async (id, language, date) => {
    const plain = await sharedCellarClient.fetchDocument(id, language, 'plain')
    expect(plain).toContain(date)
  }, 60_000)

  it.each(['DEU', 'ENG', 'FRA'])('keeps the power in Article 51 of the AI Act in %s (A01)', async (language) => {
    const input = { celex_id: '32024R1689', language }
    const result = await handleEurlexStructure(input)
    const outline = result.structuredContent!.outline
    const at = outline.findIndex((e) => /^(?:Article|Artikel) 51$/.test(e.label))
    const page = await handleEurlexFetch({
      ...input, format: 'plain', max_chars: 1600, offset: outline[at].offset,
    })
    expect(page.structuredContent?.content).toContain('10^25')
    expect(page.structuredContent?.content).not.toContain('1025')
    const plain = await sharedCellarClient.fetchDocument(input.celex_id, language, 'plain')
    expect(plain).toContain('1025/2012')
    expect(plain.slice(outline[at + 1].offset)).toMatch(/^(?:Article|Artikel) 52\n/)
  }, 60_000)

  it.each([
    ['32022L2555', 'DEU', 58, 46, 3],
    ['32022L2555', 'ENG', 58, 46, 3],
    ['32022L2555', 'FRA', 58, 46, 3],
    ['02015L2366-20250117', 'DEU', 147, 118, 2],
    ['02015L2366-20250117', 'ENG', 147, 118, 2],
  ] as const)('%s in %s lists no references from its correlation table (A11)', async (
    celex_id, language, total, articles, annexes,
  ) => {
    const result = await handleEurlexStructure({ celex_id, language })
    const { outline, total_headings } = result.structuredContent!
    expect(total_headings).toBe(total)
    expect(outline.filter((e) => /^(?:Article|Artikel) /.test(e.label))).toHaveLength(articles)
    expect(outline.filter((e) => /^(?:ANNEXE?|ANHANG) /.test(e.label))).toHaveLength(annexes)
  }, 60_000)

  it.each([
    ['62002CC0414', 46, 3, ['3. Article 213 states:']], // A08
    ['62004TJ0276', 145, 1, ['1. By Decision 93/82/EEC']], // A12
    ['61976CV0001', 22, 1, ['1 THE OBJECT OF THE SYSTEM']], // A12
    ['62007CJ0303', 77, 77, ['77. Since these proceedings']],
    ['62006CJ0373', 48, 1, ['1. By their appeals']],
    // Unclosed quotations used to hide these paragraphs and everything after them.
    ['62007CJ0337', 65, 19, ['19. By its first and second questions']],
    ['62006CJ0510', 153, 27, ['27. On 21 December 2001 ADM']],
    ['62006CJ0511', 167, 26, ['26. In the contested decision']],
    // A numbered subheading precedes the first paragraph.
    ['62006TJ0042', 125, 1, ['1. Article 9 of the Protocol']],
    ['62006TJ0170', 206, 1, ['1. Council Regulation (EC) No 1/2003']],
    // Nested quotations repeat numbers with and without a full stop.
    ['62007CJ0295', 113, 3, ['3. In communication 2003/C 110/08']],
    ['62006CJ0341', 166, 25, ['25. Next, the Court considered']],
    ['62007CJ0203', 69, 11, [
      '11. By application lodged at the Registry',
      '12. By order of 8 June 2004',
      '13. By the judgment under appeal',
      '14. After holding in paragraph 74',
      '15. The Court of First Instance proceeded',
    ]],
    // The quoted directive repeats numbers 2–6, so the count alone can still be correct.
    ['62008CJ0075', 67, 2, [
      '2. The reference has been made',
      '3. Article 2(1) of Directive 85/337',
      '4. Article 4 of Directive 85/337',
      '5. Article 6 of Directive 85/337',
      '6. Article 9 of Directive 85/337',
    ]],
  ] as const)('%s lists its own paragraphs only (A08, A12, #141)', async (
    celex_id, count, first, starts,
  ) => {
    const result = await handleEurlexStructure({ celex_id, language: 'ENG' })
    const plain = await sharedCellarClient.fetchDocument(celex_id, 'ENG', 'plain')
    const { outline, total_headings } = result.structuredContent!
    expect(total_headings).toBe(count)
    expect(outline.map((e) => e.label)).toEqual(
      Array.from({ length: count }, (_, i) => `Paragraph ${i + 1}`),
    )
    for (const [i, text] of starts.entries()) {
      const { offset } = outline[first - 1 + i]
      expect(plain.slice(offset, offset + text.length)).toBe(text)
    }
  }, 60_000)

  it('62006TJ0310 in ENG keeps the split number and the rest of the judgment', async () => {
    const input = { celex_id: '62006TJ0310', language: 'ENG' }
    const result = await handleEurlexStructure(input)
    const plain = await sharedCellarClient.fetchDocument(input.celex_id, input.language, 'plain')
    const { outline, total_headings } = result.structuredContent!
    expect(total_headings).toBe(168)
    expect(outline.map((e) => e.label)).toEqual(
      Array.from({ length: 168 }, (_, i) => `Paragraph ${i + 1}`),
    )
    expect(plain.slice(outline[100].offset)).toMatch(/^101\. Furthermore/)
    expect(plain.slice(outline[101].offset)).toMatch(/^10 ?2\. In addition/)
    expect(plain.slice(outline[102].offset)).toMatch(/^103\. Last, with regard/)
    expect(plain.slice(outline[167].offset)).toMatch(/^168\. Under Article 87/)
  }, 60_000)

  it.each([
    ['62006CJ0341', 'DEU', 166, [[4, 'In den Randnrn. 19 bis 23']]],
    ['62004TJ0355', 'NLD', 160, [
      [4, 'Artikel 4 van verordening'], [5, 'In artikel 7 van verordening'],
      [6, 'Artikel 8 van verordening'], [7, 'Krachtens verordening'],
    ]],
    ['62006TJ0409', 'POL', 184, [[2, 'Zgodnie z art. 2 ust. 1'], [6, 'Artykuł 2 ust. 8']]],
    // Paragraph 168 quotes 34 undotted paragraphs from a different judgment.
    ['62004TJ0016', 'NLD', 208, [[25, 'Artikel 13, lid 1'], [169, 'Daar de rechtsoverwegingen']]],
    ['62004TJ0016', 'DAN', 208, [[25, 'Det anfægtede direktivs'], [169, 'Da de ovenfor nævnte']]],
    // A subheading repeats number 2 after the quotation.
    ['62006TJ0042', 'NLD', 125, [[2, 'Artikel 10 van het Protocol']]],
    ['62006TJ0042', 'POL', 125, [[2, 'Artykuł 10 protokołu']]],
  ] as const)('%s in %s skips quoted paragraphs and subheadings (#141)', async (
    celex_id, language, count, starts,
  ) => {
    const result = await handleEurlexStructure({ celex_id, language })
    const plain = await sharedCellarClient.fetchDocument(celex_id, language, 'plain')
    const { outline, total_headings } = result.structuredContent!
    expect(total_headings).toBe(count)
    for (const [number, start] of starts) {
      const { offset, label } = outline[number - 1]
      expect(label).toBe(`Paragraph ${number}`)
      const expected = `${number}. ${start}`
      expect(plain.slice(offset, offset + expected.length)).toBe(expected)
    }
  }, 60_000)

  it('lists no quoted articles or headnotes as headings of a judgment (A11, A12)', async () => {
    const intel = await handleEurlexStructure({ celex_id: '62009TJ0286', language: 'ENG' })
    expect(intel.structuredContent!.outline.filter((e) => e.label.startsWith('Article'))).toEqual([])
    const costa = await handleEurlexStructure({ celex_id: '61964CJ0006', language: 'ENG' })
    expect(costa.structuredContent!.outline).toEqual([])
  }, 60_000)
})
