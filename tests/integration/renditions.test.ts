import { expect, it } from 'vitest'

import { handleEurlexFetch } from '../../src/tools/fetch.js'
import { handleEurlexMetadata } from '../../src/tools/metadata.js'
import { handleEurlexStructure } from '../../src/tools/structure.js'

// Each pair has a simplified HTML item and an XHTML item. Cellar lists them
// in opposite orders for these cases, with misleading stream labels (#134).
it.each([
  ['62011TJ0237', 'ENG', 112],
  ['62011TJ0237', 'FRA', 112],
  ['62012TJ0003', 'ENG', 120],
] as const)(
  'selects one complete rendition of %s in %s',
  async (celex_id, language, count) => {
    const result = await handleEurlexStructure({ celex_id, language })
    expect(result.isError).toBeFalsy()
    // The simplified HTML can also have recognizable inline paragraphs.
    const page = await handleEurlexFetch({
      celex_id,
      language,
      format: 'xhtml',
      max_chars: 1000,
      offset: 0,
    })
    expect(page.structuredContent?.content).toContain('xmlns="http://www.w3.org/1999/xhtml"')
    const paragraphs = result.structuredContent!.outline.filter((e) =>
      e.label.startsWith('Paragraph '),
    )
    expect(paragraphs).toHaveLength(count)
    expect(paragraphs.at(-1)?.label).toBe(`Paragraph ${count}`)
  },
  60_000,
)

it('loads an EFTA document and its metadata (#130)', async () => {
  const input = { celex_id: 'E2007C0660', language: 'ENG' }
  const metadata = await handleEurlexMetadata(input)
  expect(metadata.structuredContent?.title).toContain('660/07/COL')
  const page = await handleEurlexFetch({ ...input, format: 'plain', max_chars: 1000, offset: 0 })
  expect(page.structuredContent?.content).toContain('660/07/COL')
}, 60_000)

it('jumps past the quoted judgment to paragraph 9 of 62016CJ0611 (#132)', async () => {
  const input = { celex_id: '62016CJ0611', language: 'ENG' }
  const structure = await handleEurlexStructure(input)
  const { outline } = structure.structuredContent!
  const offset = outline.find((e) => e.label === 'Paragraph 9')!.offset
  const page = await handleEurlexFetch({ ...input, format: 'plain', max_chars: 1000, offset })
  expect(page.structuredContent?.content).toMatch(/^9\s+By document lodged at the Registry/)
}, 60_000)

it('keeps offsets across omitted paragraphs in a General Court extract (#133)', async () => {
  const result = await handleEurlexStructure({ celex_id: '62024TJ0414', language: 'ENG' })
  const { celex_id, language, outline, note, total_chars } = result.structuredContent!
  expect(celex_id).toBe('62024TJ0414_EXT')
  expect(note).toMatch(/extract/i)
  const offset = outline.find((e) => e.label === 'Paragraph 162')!.offset
  const page = await handleEurlexFetch({
    celex_id,
    language,
    offset,
    format: 'plain',
    max_chars: 1000,
  })
  expect(page.structuredContent).toMatchObject({
    celex_id,
    total_chars,
    note,
    content: expect.stringMatching(/^162\s+Having regard/),
  })
}, 60_000)
