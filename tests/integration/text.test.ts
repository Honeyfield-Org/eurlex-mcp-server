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
})
