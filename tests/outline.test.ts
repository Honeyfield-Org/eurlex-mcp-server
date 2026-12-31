import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { stripHtml, sliceContent, parseOutline } from '../src/utils.js'

// Abridged REAL OJ XHTML fixtures (see the provenance comment inside each file).
// GDPR separates "Article 5" with an ASCII space; the AI Act uses U+00A0 — the
// two documents together exercise both separators the parser must accept.
const readFixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}.xhtml`, import.meta.url)), 'utf-8')

const AIACT = readFixture('aiact-32024R1689-abridged')
const GDPR = readFixture('gdpr-32016R0679-abridged')

/** Normalize U+00A0 to a space so assertions read naturally regardless of the source separator. */
const norm = (s: string) => s.replace(/\u00A0/g, ' ')

describe('parseOutline() — offset↔fetch coupling (THE invariant)', () => {
  // The parser and sliceContent use the same plain rendition. The handler
  // tests in cellarClient.cache.test.ts cover the complete cache-to-page path.
  it('CP1 – AI Act: the "Article 5" offset makes sliceContent start at the Article 5 heading', () => {
    const plain = stripHtml(AIACT)
    const { entries } = parseOutline(plain)
    const art5 = entries.find((e) => e.label === 'Article 5')
    expect(art5).toBeDefined()

    const fetched = sliceContent(plain, 300, art5!.offset)
    // Begins with the heading, immediately followed by its own title.
    expect(norm(fetched.content)).toMatch(/^Article 5\s+Prohibited AI practices/)
  })

  it('CP2 – GDPR (ASCII-space separator): the "Article 5" offset lands on the Article 5 heading', () => {
    const plain = stripHtml(GDPR)
    const { entries } = parseOutline(plain)
    const art5 = entries.find((e) => e.label === 'Article 5')
    expect(art5).toBeDefined()

    const fetched = sliceContent(plain, 300, art5!.offset)
    expect(norm(fetched.content)).toMatch(/^Article 5\s+Principles relating to processing/)
  })

  it('CP3 – EVERY entry offset lands on its own label (AI Act, all heading kinds)', () => {
    const plain = stripHtml(AIACT)
    const { entries } = parseOutline(plain)
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      const page = sliceContent(plain, 300, e.offset)
      expect(norm(page.content).startsWith(e.label)).toBe(true)
    }
  })
})

describe('parseOutline() — modern OJ structure (AI Act fixture)', () => {
  const { entries } = parseOutline(stripHtml(AIACT))
  const by = (label: string) => entries.find((e) => e.label === label)

  it('OM1 – detects chapters, a section, articles and an annex with the right levels', () => {
    expect(by('CHAPTER I')?.level).toBe(2)
    expect(by('CHAPTER II')?.level).toBe(2)
    expect(by('CHAPTER III')?.level).toBe(2)
    expect(by('SECTION 1')?.level).toBe(3)
    expect(by('Article 1')?.level).toBe(4)
    expect(by('Article 5')?.level).toBe(4)
    expect(by('Article 6')?.level).toBe(4)
    expect(by('ANNEX I')?.level).toBe(1)
  })

  it('OM2 – captures each heading’s subtitle from the following line', () => {
    expect(by('CHAPTER I')?.title).toBe('GENERAL PROVISIONS')
    expect(by('CHAPTER II')?.title).toBe('PROHIBITED AI PRACTICES')
    expect(by('Article 5')?.title).toBe('Prohibited AI practices')
    expect(by('SECTION 1')?.title).toBe('Classification of AI systems as high-risk')
  })

  it('OM3 – entries are in document order', () => {
    const labels = entries.map((e) => e.label)
    expect(labels.indexOf('CHAPTER I')).toBeLessThan(labels.indexOf('Article 5'))
    expect(labels.indexOf('Article 5')).toBeLessThan(labels.indexOf('CHAPTER III'))
    expect(labels.indexOf('CHAPTER III')).toBeLessThan(labels.indexOf('ANNEX I'))
    // Offsets strictly increase with document order.
    const offsets = entries.map((e) => e.offset)
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]).toBeGreaterThan(offsets[i - 1])
  })
})

describe('parseOutline() — casing variant (GDPR fixture: title-case "Section 1")', () => {
  const { entries } = parseOutline(stripHtml(GDPR))
  const by = (label: string) => entries.find((e) => e.label === label)

  it('OG1 – detects a title-case "Section 1" heading (level 3) with its subtitle', () => {
    expect(by('Section 1')?.level).toBe(3)
    expect(by('Section 1')?.title).toBe('Transparency and modalities')
  })

  it('OG2 – detects CHAPTER I and articles', () => {
    expect(by('CHAPTER I')?.level).toBe(2)
    expect(by('Article 1')?.level).toBe(4)
    expect(by('Article 5')?.level).toBe(4)
  })
})

describe('parseOutline() — variant / older structure (synthetic plain text)', () => {
  it('recovers article boundaries and offsets in single-line directives (#113)', () => {
    const plain = stripHtml(
      '<p>Pr&eacute;ambule</p><p></p><p>Article 1 </p><p>Object of the Directive</p><p> Article 2</p><p>Definitions</p>',
    )
    const { entries } = parseOutline(plain)
    expect(entries.map((e) => [e.label, e.title])).toEqual([
      ['Article 1', 'Object of the Directive'],
      ['Article 2', 'Definitions'],
    ])
    for (const e of entries) expect(plain.startsWith(e.label, e.offset)).toBe(true)
  })

  it('recognizes inserted articles, French designators and suffixed annexes only on whole lines', () => {
    const labels = ['Article premier', 'Article 3 bis', 'Article 19aa', 'Artikel 10aa', 'ANNEX Ia']
    const plain = [...labels, 'Article 3 bis applies.', 'Article 19abc', 'ANNEX Invalid'].join('\n')
    expect(parseOutline(plain).entries.map((e) => e.label)).toEqual(labels)
  })

  it('OV1 – detects TITLE, roman/numeric CHAPTER, lowercase-French "article", an annex with no number, and a letter-suffixed article', () => {
    const plain = [
      'PART I',
      'GENERAL',
      'TITLE II',
      'Some title',
      'CHAPTER 4',
      'A chapter',
      'article 1',
      'Objet',
      'Article 12a',
      'Inserted article',
      'ANNEX',
      'The one annex',
    ].join('\n')

    const { entries } = parseOutline(plain)
    const labels = entries.map((e) => e.label)
    expect(labels).toEqual([
      'PART I',
      'TITLE II',
      'CHAPTER 4',
      'article 1',
      'Article 12a',
      'ANNEX',
    ])
    expect(entries.find((e) => e.label === 'PART I')?.level).toBe(1)
    expect(entries.find((e) => e.label === 'TITLE II')?.level).toBe(1)
    expect(entries.find((e) => e.label === 'CHAPTER 4')?.level).toBe(2)
    expect(entries.find((e) => e.label === 'Article 12a')?.level).toBe(4)
    expect(entries.find((e) => e.label === 'ANNEX')?.title).toBe('The one annex')
    // Offset lands on the label's first char (leading whitespace skipped).
    for (const e of entries) expect(plain.slice(e.offset).startsWith(e.label)).toBe(true)
  })

  it('OV1a – detects ALL-CAPS Article headings (ARTICLE and ARTIKEL)', () => {
    const plain = [
      'CHAPTER I',
      'Intro chapter',
      'ARTICLE 5',
      'The fifth article',
      'ARTIKEL 6',
      'The sixth article',
    ].join('\n')

    const { entries } = parseOutline(plain)
    const labels = entries.map((e) => e.label)
    expect(labels).toEqual(['CHAPTER I', 'ARTICLE 5', 'ARTIKEL 6'])
    expect(entries.find((e) => e.label === 'ARTICLE 5')?.level).toBe(4)
    expect(entries.find((e) => e.label === 'ARTIKEL 6')?.level).toBe(4)
    // Offset lands on the label's first char (leading whitespace skipped).
    for (const e of entries) expect(plain.slice(e.offset).startsWith(e.label)).toBe(true)
  })

  it('OV2 – tolerates leading whitespace and points the offset past it', () => {
    const plain = 'body\n   Article 7\n   Some rule'
    const { entries } = parseOutline(plain)
    expect(entries).toHaveLength(1)
    expect(entries[0].label).toBe('Article 7')
    expect(plain.slice(entries[0].offset).startsWith('Article 7')).toBe(true)
  })

  it('OV3 – a heading at the very end of the document has an empty title', () => {
    const { entries } = parseOutline('Some body text.\nANNEX III')
    expect(entries).toHaveLength(1)
    expect(entries[0].label).toBe('ANNEX III')
    expect(entries[0].title).toBe('')
  })

  it('OV4 – an over-long subtitle line is capped at 160 characters', () => {
    const long = 'x'.repeat(300)
    const { entries } = parseOutline(`Article 9\n${long}`)
    expect(entries[0].title).toHaveLength(160)
  })

  it('OV5 – a heading directly followed by another heading has an empty title', () => {
    const { entries } = parseOutline('PART I\nTITLE II\nActual title')
    expect(entries.map((e) => [e.label, e.title])).toEqual([
      ['PART I', ''],
      ['TITLE II', 'Actual title'],
    ])
  })
})

describe('parseOutline() — cross-reference disambiguation', () => {
  it('OD1 – a mid-sentence "Article 5" before the heading is ignored; only the standalone heading is an entry', () => {
    const plain = [
      'The measures referred to in Article 5 shall apply from 2026.', // cross-ref, mid-line
      'This paragraph also mentions Chapter II and Section 3 in passing.', // cross-refs
      'Article 5',
      'Prohibited AI practices',
      'Body of article five.',
    ].join('\n')

    const { entries, total } = parseOutline(plain)
    const art5s = entries.filter((e) => e.label === 'Article 5')
    expect(art5s).toHaveLength(1)
    // No cross-reference produced a Chapter/Section entry either.
    expect(entries.map((e) => e.label)).toEqual(['Article 5'])
    expect(total).toBe(1)
    // The single entry points at the heading (title follows immediately).
    expect(plain.slice(art5s[0].offset)).toMatch(/^Article 5\nProhibited AI practices/)
  })
})

describe('parseOutline() — empty / structureless documents', () => {
  it('OE1 – empty string yields an empty outline', () => {
    expect(parseOutline('')).toEqual({ entries: [], total: 0, truncated: false })
  })

  it('OE2 – prose with no headings yields an empty outline', () => {
    const plain = 'Whereas the Council considered the matter, and having regard to the Treaty,\nit was decided.'
    expect(parseOutline(plain)).toEqual({ entries: [], total: 0, truncated: false })
  })
})

describe('parseOutline() — large-document cap', () => {
  it('OL1 – caps entries at maxEntries but still reports the true total and truncated flag', () => {
    const lines: string[] = []
    for (let n = 1; n <= 305; n++) {
      lines.push(`Article ${n}`)
      lines.push(`Title of article ${n}`)
    }
    const { entries, total, truncated } = parseOutline(lines.join('\n'))
    expect(total).toBe(305)
    expect(entries).toHaveLength(300)
    expect(truncated).toBe(true)
  })

  it('OL2 – a custom maxEntries is honoured', () => {
    const plain = ['Article 1', 't1', 'Article 2', 't2', 'Article 3', 't3'].join('\n')
    const { entries, total, truncated } = parseOutline(plain, 2)
    expect(total).toBe(3)
    expect(entries).toHaveLength(2)
    expect(truncated).toBe(true)
  })
})

describe('parseOutline() — CJEU numbered paragraphs (case law)', () => {
  // Modern judgments usually put the number on its own line.
  const plain = [
    'The Court gives the following judgment.',
    '',
    ' 49',
    '',
    'In the light of the foregoing considerations, the answer is X.',
    '',
    ' 50',
    '',
    'By its first question, the referring court asks Y.',
  ].join('\n')

  it('preserves definition-list paragraph markers after legacy judgment headings', () => {
    const plain = stripHtml(
      '<h3>Judgment</h3><br><br><p></p>\n   <dt>1\n   <dd></dd>\n   </dt>First\n   paragraph' +
        '\n<p></p><b><br>Costs</b><p></p>\n   <dt>2\n   <dd></dd>\n   </dt>Last',
    )
    const { entries } = parseOutline(plain, 300, { numberedParagraphs: true })
    expect(entries.map((e) => e.label)).toEqual(['Paragraph 1', 'Paragraph 2'])
    expect(plain.slice(entries[0].offset)).toMatch(/^1\n\nFirst paragraph\n/)
    expect(plain.slice(entries[1].offset)).toBe('2\n\nLast')
  })

  it('PP1 – with { numberedParagraphs: true } detects the numbered paragraphs', () => {
    const { entries } = parseOutline(plain, 300, { numberedParagraphs: true })
    expect(entries.map((e) => e.label)).toEqual(['Paragraph 49', 'Paragraph 50'])
    for (const e of entries) {
      expect(e.level).toBe(4)
      expect(e.title).toBe('')
    }
  })

  it('PP2 – offset coupling: the "Paragraph 49" offset lands on the number (leading space skipped)', () => {
    const { entries } = parseOutline(plain, 300, { numberedParagraphs: true })
    const p49 = entries.find((e) => e.label === 'Paragraph 49')!
    expect(plain.slice(p49.offset).startsWith('49')).toBe(true)
  })

  it('PP3 – gating: no paragraph entries when the flag is absent or false', () => {
    expect(parseOutline(plain).entries).toEqual([])
    expect(parseOutline(plain, 300, { numberedParagraphs: false }).entries).toEqual([])
  })

  it('PP4 – FP guard: a bare number NOT surrounded by blank lines is not matched', () => {
    // (a) neither neighbour blank.
    const a = parseOutline(['text before', ' 5', 'text after'].join('\n'), 300, {
      numberedParagraphs: true,
    })
    expect(a.entries).toEqual([])
    // (b) preceding line blank but following line non-blank.
    const b = parseOutline(['', ' 7', 'immediately-following body'].join('\n'), 300, {
      numberedParagraphs: true,
    })
    expect(b.entries).toEqual([])
  })

  it('PP5 – digit-count bound: a 5-digit bare-number line is not a paragraph', () => {
    const { entries } = parseOutline(['before.', '', ' 12345', '', 'after.'].join('\n'), 300, {
      numberedParagraphs: true,
    })
    expect(entries).toEqual([])
  })

  it('PP6 – word-headings still work alongside paragraphs when the flag is on', () => {
    const mixed = [
      'Article 5',
      'Prohibited AI practices',
      'Body of the fifth article.',
      '',
      ' 12',
      '',
      'A numbered paragraph body.',
    ].join('\n')
    const { entries } = parseOutline(mixed, 300, { numberedParagraphs: true })
    const art5 = entries.find((e) => e.label === 'Article 5')
    const p12 = entries.find((e) => e.label === 'Paragraph 12')
    expect(art5?.level).toBe(4)
    expect(p12).toBeDefined()
  })
})

describe('parseOutline() — case-law layouts (#132)', () => {
  const paragraphs = (text: string, numberedParagraphs: true | 'opinion' = true) =>
    parseOutline(text, 300, { numberedParagraphs }).entries

  it.each(['', '.'])('skips repeated headnotes with the same "%s" numbering as the body', dot => {
    const text = [
      '1' + dot + ' Headnote', '2' + dot + ' Summary',
      '1' + dot + ' By judgment', '2' + dot + ' Those questions', '3' + dot + ' Finally',
    ].join('\n')
    expect(paragraphs(text, dot ? 'opinion' : true).map(e => e.offset)).toEqual(
      ['1' + dot + ' By', '2' + dot + ' Those', '3' + dot + ' Finally'].map(s => text.indexOf(s)),
    )
  })

  it('prefers the longer dotted opinion body to its conclusion and footnotes', () => {
    const text = [
      '1. First', '2. Quotation', '2. Second', '3. Third', '1.', 'Order', '2.', 'Costs',
      '1 – Original language', '2 – Regulation', '3 – Directive', '4 – Judgment',
    ].join('\n')
    expect(paragraphs(text, 'opinion').map(e => e.offset)).toEqual(
      ['1. First', '2. Second', '3. Third'].map(s => text.indexOf(s)),
    )
  })

  it('ignores percentages and footnotes even when their numbers fit', () => {
    const text = '1 Initial\n2 % FAT\n2 Next\n85 % PURE BUTYRIC FAT\n86 – Note'
    expect(paragraphs(text).map(e => e.offset)).toEqual([0, text.indexOf('2 Next')])
  })

  it('keeps consecutive inline paragraphs starting with a section sign at their number offsets', () => {
    const lines = ['1 Einleitung', '2 Sachverhalt', '3 § 2 VersG lautet:', '4 § 6 VersG bestimmt:', '5 Gründe']
    const text = lines.join('\n  ')
    expect(paragraphs(text).map(e => [e.label, e.offset])).toEqual(
      lines.map((line, i) => [`Paragraph ${i + 1}`, text.indexOf(line)]),
    )
  })

  it('recognizes spaced dots in legacy AG opinions but not judgment headnotes', () => {
    const text = '1 . In these proceedings\n2 . A distinction\n3 . The case'
    expect(paragraphs(text, 'opinion').map(e => e.label))
      .toEqual(['Paragraph 1', 'Paragraph 2', 'Paragraph 3'])
    expect(paragraphs(text)).toEqual([])
  })

  it('finds inline numbers in the grounds, skipping headnotes, dates and lists', () => {
    const text = [
      '18 December 2014', '1. Headnote', '2. Headnote', '1 . Summary', '2 . Summary',
      ' 1BY ORDER', '2\u00a0The request', '1. Quotation', '3 The Court', '1. Costs',
    ].join('\n')
    expect(paragraphs(text).map(e => e.offset)).toEqual([
      text.indexOf('1BY'), text.indexOf('2\u00a0The'), text.indexOf('3 The'),
    ])
    expect(parseOutline(text).entries).toEqual([])
  })

  it.each([1, 18, 29])('ignores a date on day %i before an extract starting at 30', day => {
    const date = day + ' December 2014'
    expect(paragraphs(date + '\nJudgment')).toEqual([])
    expect(paragraphs(date + '\n30 First\n31 Second\n32 Third\n54 Last')
      .map(e => e.label)).toEqual(['Paragraph 30', 'Paragraph 31', 'Paragraph 32', 'Paragraph 54'])
  })

  it('keeps gaps in extracts and skips table cells between 12 and 13', () => {
    const text = [1, 3, 4, 12, 450, 450, 50, 100, 100, 350, 250, 260, 13, 14, 28]
      .map(n => n + '\n\nText').join('\n\n')
    expect(paragraphs(text).map(e => e.label)).toEqual(
      [1, 3, 4, 12, 13, 14, 28].map(n => 'Paragraph ' + n),
    )
  })

  it('prefers the body of an opinion to its dotted subheadings', () => {
    const text = '1 First\n1. Belgium\n2 Second\n2. Italy\n3 Third\n4 Fourth\n4. Other States'
    expect(paragraphs(text, 'opinion').map(e => text.slice(e.offset).split('\n')[0]))
      .toEqual(['1 First', '2 Second', '3 Third', '4 Fourth'])
  })

  it('supports parenthesized Court opinion markers after a numbered summary', () => {
    const text = '1 Summary\n2 Summary\n1) First\n2) Second\n3) Third'
    expect(paragraphs(text, 'opinion').map(e => e.offset)).toEqual(
      ['1)', '2)', '3)'].map(marker => text.indexOf(marker)),
    )
  })
})

describe('parseOutline() — audit 2026-12-30', () => {
  const outline = (raw: string, numberedParagraphs: boolean | 'opinion' = false) => {
    const plain = stripHtml(raw)
    const { entries } = parseOutline(plain, 300, { raw, numberedParagraphs })
    for (const { label, offset } of entries) {
      expect(norm(plain.slice(offset))).toMatch(new RegExp('^' + label.replace('Paragraph ', '')))
    }
    return { plain, entries, labels: entries.map((e) => e.label) }
  }

  it('A01 – offsets after a power still start at the next article', () => {
    const { plain, entries } = outline(
      '<p class="oj-ti-art">Article 51</p><p>greater than 10<span class="oj-super">25</span>.</p>' +
        '<p class="oj-ti-art">Article 52</p><p>Procedure</p>',
    )
    expect(plain).toContain('greater than 10^25.')
    expect(sliceContent(plain, 100, entries[1].offset).content).toBe('Article 52\nProcedure')
  })

  // 62002CC0414: point 2 quotes "3." from Article 202 in a <dt> of its own.
  it('A08 – one standalone quoted number does not displace the paragraph', () => {
    const { plain, entries } = outline(
      '<p></p>  1.<span>&nbsp;</span> By order\n<p></p>  2.<span>&nbsp;</span> Article 202 provides:' +
        '<dl><dt>3. </dt><dd>The debtors shall be: </dd></dl>' +
        '<p></p>  3.<span>&nbsp;</span> Article 213 states:<p></p>  4.<span>&nbsp;</span> Paragraph 79(2)',
      'opinion',
    )
    expect(entries.map((e) => e.offset)).toEqual(
      ['1. By', '2. Article', '3. Article 213', '4. Paragraph'].map((s) => plain.indexOf(s)),
    )
  })

  it('A08 – standalone paragraphs still win over the contents and a later list (#112)', () => {
    const text = [
      '1. Contents', '2. Contents', '3. Contents',
      '1.', 'First', '2.', 'Second', '3.', 'Third', '1. Annexed list', '2. Annexed list',
    ].join('\n')
    const { entries } = parseOutline(text, 300, { numberedParagraphs: 'opinion' })
    expect(entries.map((e) => e.offset)).toEqual(
      ['1.\nFirst', '2.\nSecond', '3.\nThird'].map((s) => text.indexOf(s)),
    )
  })

  // 32022L2555 (oj-tbl-txt), 02015L2366-20250117 (tbl-norm), 32004L0018 (contents)
  it.each(['oj-tbl-txt', 'tbl-norm', 'tbl-left', 'oj-tbl-num'])(
    'A11 – ignores references in %s table cells, before and after the annexes',
    (cls) => {
      const row = (...cells: string[]) =>
        `<tr>${cells.map((c) => `<td>\n  <p class="${cls}">\n <span>${c}</span></p>\n</td>`).join('\n')}</tr>`
      const { labels } = outline(
        `<p class="oj-ti-tbl">TITLE I</p><table>${row('Article 1', '3')}</table>` +
          '<p class="oj-ti-section-1">TITLE I</p><p class="oj-ti-art">Article 1</p><p>Scope</p>' +
          `<p class="oj-doc-ti">ANNEX I</p><p>CORRELATION TABLE</p>
           <table>${row('Article 1(7)', 'Article 4')}${row('Annex II', 'Annex I')}</table>`,
      )
      expect(labels).toEqual(['TITLE I', 'Article 1', 'ANNEX I'])
    },
  )

  it('A11 – keeps headings inside layout tables and articles of an annexed agreement', () => {
    const { labels } = outline(
      '<table><tr><td><p>Article 1</p></td><td><p>Scope</p></td></tr></table>' +
        '<table><tr><td><p class="ti-art">Article 2</p><p class="normal">Text</p></td></tr></table>' +
        '<p class="doc-ti">ANNEX</p><p>AGREEMENT</p><p class="ti-art">Article 1</p><p>Aim</p>' +
        '<table><tr><td><p class="tbl-txt"></p></td><td><p class="ti-art">Article 2</p></td></tr></table>',
    )
    expect(labels).toEqual(['Article 1', 'Article 2', 'ANNEX', 'Article 1', 'Article 2'])
  })

  // 62009TJ0286 point 35
  it('A11 – ignores the articles of a decision quoted between numbered paragraphs', () => {
    const { labels } = outline(
      '<p>35</p>\n\n<p>The contested decision reads as follows:</p>' +
        '<p class="ti-art">‘<span>Article 1</span></p><p>Intel …</p>' +
        '<p class="ti-art"><span>Article 2</span></p><p>A fine …</p>\n\n<p>36</p>\n\n<p>Next.</p>' +
        '<p>ANNEX</p><p>List</p>',
      true,
    )
    expect(labels).toEqual(['Paragraph 35', 'Paragraph 36', 'ANNEX'])
  })

  // 62004TJ0276: <a name="MO"> opens the grounds, <a name="DI"> the operative part.
  const list = (count: number, text: string, dot = '.') =>
    Array.from({ length: count }, (_, i) => `<p>${i + 1}${dot} ${text}</p>`).join('\n')
  const judgment = (grounds: string) =>
    `<h2>Summary</h2>\n${list(12, 'Headnote', ' .')}\n<a name="MO"/>\n   <h2 class="rech">Grounds</h2>\n` +
    `${grounds}\n<a name="DI"/>\n   <h2 class="rech">Operative part</h2>\n${list(12, 'Orders')}`

  it('A12 – reads dotted paragraphs in the grounds of a judgment', () => {
    const { plain, entries, labels } = outline(
      judgment(list(12, 'Finding').replace('<p>3.', '<p>‘ Article 1</p><p>Article 2</p><p>Fines</p><p>3.')),
      true,
    )
    expect(labels).toEqual(Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}`))
    expect(entries[0].offset).toBe(plain.indexOf('1. Finding'))
    expect(entries[11].offset).toBe(plain.indexOf('12. Finding'))
  })

  it.each([
    ['62008CJ0075', '<p>‘1. Scope</p><p>2. Notice</p><p>3. Criteria</p><p>4. Access’</p>'],
    ['62006CJ0373', '<p>‘105 First</p><p>…</p><p>108 Next</p><p>109 Also</p><p>110 Finally</p><p>134 Costs’</p>'],
    ['62007CJ0203', '<p>‘2. Background</p><p>3. Terms</p><p>“Each partner pays.”</p><p>4. Costs’</p>'],
    ['62006CJ0341 DEU', '<p>„Die Gründe:</p><p>Es gilt „der Marktpreis“ (Randnr. 62).</p><p>4. Kosten“.</p>'],
    ['62004TJ0355 NLD', '<p>„2. De instellingen</p><p>4. Wanneer</p><p>5. Een lidstaat.”</p>'],
    ['62006TJ0409 POL', '<p>„1. Cło</p><p>2. Produkt</p><p>4. Dla celów »produktu«”.</p>'],
    ['62004TJ0016 NLD', '<p>„Verschillende behandeling</p><p>25 Schending</p><p>26 De kenmerken.”</p>'],
    ['Dutch place name', "<p>'s-Gravenhage</p><p>„3. Omvang</p><p>4. Toegang.”</p>"],
    ['Dutch genitive', '<p>’s Hofs rechtspraak</p><p>„3. Omvang</p><p>4. Toegang.”</p>'],
    ['Dutch article after colon', "<p>na: 't Hof</p><p>„3. Omvang</p><p>4. Toegang.”</p>"],
    ['Danish guillemets', '<p>»3. Omfang</p><p>4. Adgang.«</p>'],
    ['Swedish quotes', '<p>”3. Omfattning</p><p>4. Tillgång.”</p>'],
    ['straight quotes', '<p>"3. Scope</p><p>4. Access."</p>'],
    ['nested Swedish quotes', '<p>”3. Termen ”avfall”</p><p>4. Tillgång.”</p>'],
    ['nested straight quotes', '<p>"3. The term "waste"</p><p>4. Access."</p>'],
    ['low and high single quotes', '<p>‚3. Umfang</p><p>4. Zugang.‘</p>'],
    ['low and right single quotes', '<p>‚3. Bereik</p><p>4. Toegang.’</p>'],
    ['right single quotes', '<p>’3. Scope</p><p>4. Access.’</p>'],
    ['single apostrophes', "<p>'3. Scope</p><p>4. Access.'</p>"],
    ['double apostrophes', "<p>''3. Scope</p><p>4. Access.''</p>"],
    ['spaced punctuation', '<p>« 3. Champ</p><p>4. Accès »&nbsp;;</p>'],
    ['spaced punctuation after a citation', '<p>« 3. Champ</p><p>4. Accès » (OJ L 1) ;</p>'],
    ['middle dot', '<p>«3. Πεδίο</p><p>4. Πρόσβαση»·</p>'],
    ['closing parenthesis', '<p>« 3. Champ</p><p>4. Accès »).</p>'],
    ['ellipsis', '<p>‘3. Scope</p><p>4. Access’ …</p>'],
    ['trailing attribution', '<p>‘3. Scope</p><p>4. Access’ (emphasis added).</p>'],
    ['unbracketed attribution', '<p>‘3. Scope</p><p>4. Access’, emphasis added.</p>'],
    ['dash before attribution', '<p>‘3. Scope</p><p>4. Access’ — emphasis added.</p>'],
    ['semicolon after attribution', '<p>‘3. Scope</p><p>4. Access’, emphasis added;</p>'],
    ['dash and attribution', '<p>‘3. Scope</p><p>4. Access’ — emphasis added!</p>'],
    ['German attribution', '<p>„3. Umfang</p><p>4. Zugang“, Hervorhebung nur hier.</p>'],
    ['square brackets', '<p>‘3. Scope</p><p>4. Access’ [emphasis added].</p>'],
    ['nested parentheses', '<p>‘3. Scope</p><p>4. Access’ (OJ L 1 (p. 40)).</p>'],
    ['two attributions', '<p>‘3. Scope</p><p>4. Access’ (OJ L 1) [emphasis added].</p>'],
    ['footnote', '<p>‘3. Scope</p><p>4. Access’(1).</p>'],
    ['inline introduction', '<p>Article 2 provides: ‘3. Scope</p><p>4. Access’.</p>'],
    ['two introductions', '<p>Article 2, headed: ‘Scope’, provides: ‘3. Refuse.</p><p>4. Access.’</p>'],
    ['without a colon', '<p>Article 2 states that ‘3. Scope</p><p>4. Access.’</p>'],
    ['nested inline term', '<p>Article 2 provides: ‘3. The term ‘waste’ means refuse.</p><p>4. Access.’</p>'],
    ['inline possessive', '<p>Article 2 provides: ‘3. A member’s right to appeal.</p><p>4. Access’.</p>'],
    ['plural possessive', '<p>Article 2 provides: ‘3. The States’ authorities decide.</p><p>4. Access.’</p>'],
    ['possessive apostrophe', '<p>‘3. The Members’</p><p>rights are protected.</p><p>4. Access’.</p>'],
    ['parenthesized possessive', '<p>‘3. Rights (of Members’)</p><p>4. Access.’</p>'],
    ['possessive before semicolon', '<p>‘3. Rights of Members’ ;</p><p>4. Access.’</p>'],
    ['lowercase continuation', '<p>‘3. Scope</p><p>4. Rights of States’</p><p>and that is so.</p>'],
  ])('A12 – keeps dotted judgment offsets across a numbered quotation (%s)', (_, quote) => {
    const grounds = list(12, 'Finding').replace('<p>4.', quote + '<p>4.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries.map((e) => [e.label, e.offset])).toEqual(
      Array.from({ length: 12 }, (_, i) => [
        `Paragraph ${i + 1}`, plain.indexOf(`${i + 1}. Finding`),
      ]),
    )
  })

  it.each([')', ' ;'])('A12 – keeps paragraph 4 after a genuine closing quote before %s', (end) => {
    const grounds = list(12, 'Finding')
      .replace('<p>4.', `<p>‘3. Rights of Members’${end}</p><p>4.`)
      .replace('<p>5.', '<p>‘Other terms</p><p>apply.’</p><p>4. Background</p><p>5.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries[3]).toMatchObject({ label: 'Paragraph 4', offset: plain.indexOf('4. Finding') })
  })

  it('A12 – keeps the paragraph that introduces a quotation on the same line', () => {
    const grounds = list(12, 'Finding')
      .replace('3. Finding', '3. Article 2 provides: ‘3. Scope</p><p>4. Access’.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries).toHaveLength(12)
    expect(entries[2].offset).toBe(plain.indexOf('3. Article 2 provides'))
    expect(entries[3].offset).toBe(plain.indexOf('4. Finding'))
  })

  it('A12 – a complete inline quotation does not hide the next paragraph before a block quote', () => {
    const grounds = list(12, 'Finding')
      .replace('11. Finding', '11. The provision reads: ‘Access is free’ in the English version.')
      .replace('12. Finding', '12. The French version reads:</p><p>‘L’accès est gratuit.’')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries).toHaveLength(12)
    expect(entries[11].offset).toBe(plain.indexOf('12. The French version'))
  })

  it('A12 – keeps paragraph 2 before a repeated subheading after an inline definition (62006TJ0042 NLD/POL)', () => {
    const grounds = list(12, 'Finding')
      .replace('1. Finding', '1. Artikel 9 (hierna: „Protocol”), bepaalt:</p><p>„Tegen de leden.”')
      .replace('2. Finding', '2. Artikel 10 bepaalt:</p><p>„Tijdens de zitting</p><p>geldt dit.”</p><p>2. Reglement')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries[1]).toMatchObject({ label: 'Paragraph 2', offset: plain.indexOf('2. Artikel 10') })
  })

  it('A12 – keeps the source offset for a split number between 101 and 103 (62006TJ0310)', () => {
    const raw = judgment(list(101, 'Finding') + '<p>10 2. In addition</p><p>103. Last</p>')
    const plain = stripHtml(raw)
    const { entries } = parseOutline(plain, 300, { raw, numberedParagraphs: true })
    expect(entries).toHaveLength(103)
    expect(entries[101]).toMatchObject({ label: 'Paragraph 102', offset: plain.indexOf('10 2. In addition') })
    expect(entries[102].offset).toBe(plain.indexOf('103. Last'))
  })

  it('A12 – ignores a split number without a matching successor', () => {
    const raw = judgment(list(101, 'Finding') + '<p>10 2. In addition</p><p>Costs</p>')
    expect(outline(raw, true).entries).toHaveLength(101)
  })

  it('A12 – a quoted list alone cannot create a judgment outline', () => {
    const quote = `<p>‘The following conditions apply:</p>${list(12, 'Condition')}<p>End of list.’</p>`
    expect(outline(judgment(quote), true).labels).toEqual([])
  })

  it('A12 – a quoted list cannot extend the judgment with the next two numbers', () => {
    const quote = '<p>‘The remaining conditions are:</p><p>13. Notice</p><p>14. Access.’</p>'
    const { labels } = outline(judgment(list(12, 'Finding') + quote), true)
    expect(labels).toEqual(Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}`))
  })

  it('A12 – keeps paragraphs between an unclosed list and a later block quote (62006CJ0511)', () => {
    const grounds = list(12, 'Finding')
      .replace('<p>4.', '<p>‘Fines imposed:</p><p>(a) EUR 500</p><p>4.')
      .replace('<p>6.', '<p>‘Terms:</p><p>6. Payment.’</p><p>6.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries.map((e) => e.offset)).toEqual(
      Array.from({ length: 12 }, (_, i) => plain.indexOf(`${i + 1}. Finding`)),
    )
  })

  it('A12 – keeps paragraphs after an unclosed quotation and a later inline quote (62007CJ0337)', () => {
    const grounds = list(23, 'Finding')
      .replace('<p>19.', '<p>‘(1) Does the rule apply?</p><p>The first question</p><p>19.')
      .replace('22. Finding', '22. Finding about the ‘labour force’.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries.map((e) => e.offset)).toEqual(
      Array.from({ length: 23 }, (_, i) => plain.indexOf(`${i + 1}. Finding`)),
    )
  })

  it.each([
    ['62006TJ0042', '<p>1.&nbsp;The Protocol on Privileges and Immunities</p>'],
    ['62006TJ0170', '<p>1. Legal background</p><p>Regulation No 1/2003</p>'],
  ])('A12 – skips a numbered subheading before paragraph 1 (%s)', (_, heading) => {
    const grounds = heading + list(12, 'Finding').replace('<p>8.', '<p>1. The first plea</p><p>8.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries.map((e) => e.offset)).toEqual(
      Array.from({ length: 12 }, (_, i) => plain.indexOf(`${i + 1}. Finding`)),
    )
  })

  // 62007CJ0303 closes the first quotation with a left mark. 62007CJ0113 repeats 1 in a subheading.
  it('A12 – keeps judgment paragraphs between two quotations with different closing marks', () => {
    const grounds = list(12, 'Finding')
      .replace('<p>7.', '<p>‘(i) companies in Luxembourg</p><p>(m) companies in Finland‘.</p><p>7.')
      .replace('<p>9.', '<p>‘The following are liable:</p><p>(2) a non-resident’.</p><p>9.')
      .replace('<p>12.', '<p>1. The first plea</p><p>12.')
    const { plain, entries } = outline(judgment(grounds), true)
    expect(entries.map((e) => e.offset)).toEqual(
      Array.from({ length: 12 }, (_, i) => plain.indexOf(`${i + 1}. Finding`)),
    )
  })

  it('A12 – does not use headnotes, orders or a short list of submissions (61964CJ0006, 61964CJ0021)', () => {
    expect(outline(judgment('<p>THE COURT FINDS</p>'), true).labels).toEqual([])
    expect(outline(judgment(list(5, 'Submission', ' .')), true).labels).toEqual([])
    expect(outline(list(12, 'Headnote'), true).labels).toEqual([])
  })

  it('A12 – prefers undotted paragraphs to a longer dotted list in the grounds', () => {
    const { labels } = outline(judgment(`<p>1 First</p>\n<p>2 Second</p>\n${list(12, 'Company')}`), true)
    expect(labels).toEqual(['Paragraph 1', 'Paragraph 2'])
  })

  // 61976CV0001: the section numeral shares a line with point 1.
  it('A12 – finds paragraph 1 after a Roman section numeral', () => {
    const text = ['1. SUMMARY', '2. SUMMARY', 'I 1 THE OBJECT', '2 IN THIS CASE', 'II', '3 THE POWER'].join('\n')
    const { entries } = parseOutline(text, 300, { numberedParagraphs: 'opinion' })
    expect(entries.map((e) => [e.label, e.offset])).toEqual([
      ['Paragraph 1', text.indexOf('1 THE')],
      ['Paragraph 2', text.indexOf('2 IN')],
      ['Paragraph 3', text.indexOf('3 THE')],
    ])
  })
})
