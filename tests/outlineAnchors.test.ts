import { afterEach, expect, it, vi } from 'vitest'

import { handleEurlexFetch } from '../src/tools/fetch.js'
import { handleEurlexStructure } from '../src/tools/structure.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps only the anchored paragraphs in an extract with quoted and trailing numbers (#132)', async () => {
  const body = [9, 10, 14, 15]
  const raw = [9, 10, 12, 13, 14, 15, 20, 21]
    .map((n) =>
      body.includes(n)
        ? `<p class="coj-count" id="point${n}">${n}</p>\n\n<p>Judgment text.</p>`
        : `<p class="coj-count">${n}</p>\n\n<p>Quoted text.</p>`,
    )
    .join('\n\n')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(raw)))
  const input = { celex_id: '62024TJ0414_EXT', language: 'ENG' }
  const structure = await handleEurlexStructure(input)
  expect(structure.structuredContent?.outline.map((e) => e.label)).toEqual(
    body.map((n) => `Paragraph ${n}`),
  )
})

it('uses legacy body anchors instead of duplicate summary anchors and quoted numbers (#132)', async () => {
  const raw = [
    '<P class="S01PointAltN"><A NAME="point1">1.</A> Summary.</P>',
    '<P class="C01PointnumeroteAltN"><A NAME="point1">1</A> The contested decision states:</P>',
    '<P class="C02AlineaAltA">2 Quoted facts.</P>',
    '<P class="C02AlineaAltA">3 Quoted reasoning.</P>',
    '<P class="C01PointnumeroteAltN"><A NAME="point2">2</A> The facts.</P>',
    '<P class="C01PointnumeroteAltN"><A NAME="point3">3</A> The reasoning.</P>',
  ].join('\n')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(raw)))
  const input = { celex_id: '62005CJ0402', language: 'ENG' }
  const structure = await handleEurlexStructure(input)
  const page = await handleEurlexFetch({ ...input, format: 'plain', max_chars: 1000, offset: 0 })
  const plain = page.structuredContent!.content
  const offsets = structure.structuredContent!.outline.map((e) => e.offset)
  expect(offsets).toEqual(
    ['1 The contested', '2 The facts.', '3 The reasoning.'].map((s) => plain.indexOf(s)),
  )
})

it('uses visible paragraph numbers even if the anchors count rows in an extract', async () => {
  const raw =
    '<P class="C01PointAltN"><A NAME="point1">2</A> First available.</P>' +
    '<P class="C01PointAltN"><A NAME="point2">19</A> After an omission.</P>'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(raw)))
  const input = { celex_id: '62021TJ0360', language: 'ENG' }
  const structure = await handleEurlexStructure(input)
  expect(structure.structuredContent?.outline.map((e) => e.label)).toEqual([
    'Paragraph 2',
    'Paragraph 19',
  ])
})

it('jumps to the anchored judgment paragraphs even when a quotation repeats their numbers (#132)', async () => {
  const row = (n: number, text: string, quoted = false) =>
    `<tr>
       <td>
          <p class="coj-count"${quoted ? '' : ` id="point${n}"`}>${n}</p>
       </td>
       <td>
          <p class="coj-normal">${text}</p>
       </td>
     </tr>`
  const raw =
    '<table>' +
    [
      row(1, 'The judgment under appeal reads as follows:'),
      row(1, 'Quoted facts.', true),
      row(2, 'Quoted proceedings.', true),
      row(3, 'Quoted findings.', true),
      row(2, 'Actual proceedings.'),
      row(3, 'Actual findings.'),
      row(4, 'Costs.'),
    ].join('\n') +
    '</table>'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(raw)))
  const input = { celex_id: '62016CJ0611', language: 'ENG' }
  const structure = await handleEurlexStructure(input)
  const { outline, total_chars } = structure.structuredContent!
  expect(outline.map((e) => e.label)).toEqual([
    'Paragraph 1',
    'Paragraph 2',
    'Paragraph 3',
    'Paragraph 4',
  ])
  for (const [index, expected] of [
    [1, /^2\s+Actual proceedings\./],
    [2, /^3\s+Actual findings\./],
  ] as const) {
    const { offset } = outline[index]
    const page = await handleEurlexFetch({ ...input, format: 'plain', max_chars: 1000, offset })
    expect(page.structuredContent?.total_chars).toBe(total_chars)
    expect(page.structuredContent?.content).toMatch(expected)
  }
})
