import { describe, it, expect } from 'vitest'
import { stripHtml, toolError, processContent } from '../src/utils.js'

describe('stripHtml()', () => {
  it('decodes named, decimal and hex references once, after stripping tags (#113)', () => {
    const raw = '<p>&Ouml; &uuml; &szlig; &sect; &hellip; &#8211; &#x2500; &#x1F600; &#039;</p>'
    expect(stripHtml(raw)).toBe("Ö ü ß § … – ─ 😀 '")
    expect(stripHtml('&amp;uuml; &#38;lt; &unknown; &lt;b&gt; AT&T &notable')).toBe(
      '&uuml; &lt; &unknown; <b> AT&T &notable',
    )
    expect(processContent(raw, 'xhtml', 1000).content).toBe(raw)
  })

  it('normalizes CRLF, lone CR and encoded line breaks before compacting blank lines', () => {
    expect(stripHtml('A\r\n\r\n \r\nB\rC&#13;&#10;D')).toBe('A\n\nB\nC\nD')
  })

  it('joins source wraps in running text but keeps explicit and block breaks (#123)', () => {
    const raw = '<p>Innsbruck Higher Regional\n         Court</p>' +
      '<p>One \r\n\t<b>two</b>\rthree<br/>four\n \n five</p>'
    const plain = 'Innsbruck Higher Regional Court\nOne two three\nfour five'
    expect(processContent(raw, 'plain', 1000).content).toBe(plain)
    expect(processContent(raw, 'xhtml', 1000).content).toBe(raw)
    expect(stripHtml(plain)).toBe(plain)
  })

  it('separates adjacent blocks in legacy HTML while keeping inline text together', () => {
    const raw = '<DIV><h2>Title</h2> <p class="a">Sch<b>mid</b>berger<br/>line</p></DIV><p>End</p>'
    expect(stripHtml(raw)).toBe('Title\nSchmidberger\nline\nEnd')
    expect(stripHtml('  <p>First</p>\n   <p>Second</p>')).toBe('First\nSecond')
    expect(stripHtml('<table><tr><td>A</td><td>B</td></tr></table>')).toBe('A\nB')
  })

  it('removes script and style tags with their content', () => {
    const input = '<html><script>if (a > b) { alert("x") }</script><p>Hello</p><style>.foo { color: red }</style></html>'
    const result = stripHtml(input)
    expect(result).not.toContain('alert')
    expect(result).not.toContain('color')
    expect(result).toContain('Hello')
  })

  it('removes plain HTML tags', () => {
    const result = stripHtml('<div><p>Text</p></div>')
    expect(result).toBe('Text')
  })

  it('decodes &nbsp; and &#160; to a plain space', () => {
    const result = stripHtml('<p>Article&nbsp;1&#160;Subject</p>')
    expect(result).toBe('Article 1 Subject')
  })

  it('decodes &amp;, &lt;, &gt;, &quot;, &#39; and &apos;', () => {
    const result = stripHtml('<p>Terms &amp; Conditions: &lt;tag&gt; &quot;quoted&quot; it&#39;s &apos;fine&apos;</p>')
    expect(result).toBe(`Terms & Conditions: <tag> "quoted" it's 'fine'`)
  })

  it('does not double-decode &amp;lt; into "<"', () => {
    // &amp;lt; represents the literal text "&lt;", not "<"
    const result = stripHtml('<p>&amp;lt;</p>')
    expect(result).toBe('&lt;')
  })

  it('collapses runs of spaces and tabs into a single space', () => {
    const result = stripHtml('<p>Article   1\t\tSubject</p>')
    expect(result).toBe('Article 1 Subject')
  })

  it('trims trailing spaces at the end of each line', () => {
    const result = stripHtml('<p>Line one   </p>\n<p>Line two</p>')
    expect(result).toBe('Line one\nLine two')
  })

  it('collapses 3+ consecutive newlines to 2', () => {
    const result = stripHtml('First\n\n\n\n\nSecond')
    expect(result).toBe('First\n\nSecond')
  })

  it('leaves a single blank line (2 newlines) alone', () => {
    const result = stripHtml('First\n\nSecond')
    expect(result).toBe('First\n\nSecond')
  })

  it('collapses table-layout blank lines from a table-heavy fixture (no 3+ newline runs remain)', () => {
    // Simulates an XHTML table where most cells are empty, rendering as long runs
    // of blank lines once tags are stripped — the live-verified GDPR token-waste finding.
    const row = (cell: string) => `<tr><td>${cell}</td><td></td><td></td><td></td></tr>\n`
    const table = `<table>\n${row('Article 1')}${row('')}${row('')}${row('')}${row('Article 2')}</table>`
    const result = stripHtml(table)
    expect(result).not.toMatch(/\n{3,}/)
    expect(result).toContain('Article 1')
    expect(result).toContain('Article 2')
  })

  it('removes script blocks whose end tag has whitespace before ">"', () => {
    expect(stripHtml('a<script>x()</script >b')).toBe('ab')
  })

  it('removes style blocks whose end tag has whitespace before ">"', () => {
    expect(stripHtml('a<style>p{}</style\n>b')).toBe('ab')
  })

  it('removes script blocks whose end tag carries whitespace and junk before ">"', () => {
    expect(stripHtml('a<script>x()</script\t\n bar>b')).toBe('ab')
  })

  it('does not leave a live <script> tag behind after removing a nested/split tag', () => {
    // A single pass would remove only the inner <script>, reconstructing a live
    // <script> tag from the split fragments. The fixpoint loop must not do that.
    // The leftover "<scr" fragment has no closing ">", so it is inert text, not a
    // tag — matching it too would require treating a bare "<" with no ">" as a tag,
    // which would wrongly eat real text like "Value < 10" (verified: it does).
    expect(stripHtml('a<scr<script>ipt>alert(1)</script>b')).not.toMatch(/<script/i)
  })

  it('is idempotent', () => {
    const once = stripHtml('<p>Hi <b>there</b></p><script>x</script>')
    expect(stripHtml(once)).toBe(once)
  })
})

describe('stripHtml() — numeric powers (audit 2026-12-30, A01)', () => {
  const sup = (n: string) => `<span class="oj-super">${n}</span>`

  it.each([
    // 32024R1689 Article 51(2), 32017R1151, 32010L0075, 62020TJ0480
    [`<p>greater than 10${sup('25')}.</p>`, 'greater than 10^25.'],
    [`<p>(#.10${sup('11')}/km)</p>`, '(#.10^11/km)'],
    [`<p>F = A + Bv + Cv${sup('2')}</p>`, 'F = A + Bv + Cv^2'],
    [`<p>F = A + Bv + <i>C</i><i>v</i>${sup('2')}</p>`, 'F = A + Bv + Cv^2'],
    [`<p>F = A + Bv&nbsp;+&nbsp;Cv${sup('2')}</p>`, 'F = A + Bv + Cv^2'],
    [`<p>F = A + Bv\n+ Cv${sup('2')}</p>`, 'F = A + Bv + Cv^2'],
    [`<p>F = A + Bv +\nCv${sup('2')}</p>`, 'F = A + Bv + Cv^2'],
    [`<p>Bv +&nbsp;Cv${sup('2')}</p>`, 'Bv + Cv^2'],
    [`<p>1.5m/sec${sup('2')}</p>`, '1.5m/sec^2'],
    [`<p>6 m${sup('2')}/sec${sup('3')}</p>`, '6 m^2/sec^3'],
    [`<p>458 × 10${sup('6')} (empirical</p>`, '458 × 10^6 (empirical'],
    [`<p>30 mg/Nm${sup('3')}</p>`, '30 mg/Nm^3'],
    ['<p>20 km<span class="coj-super">2</span>, which</p>', '20 km^2, which'],
    [`<p>3 000 min${sup('–1')} and 5 m${sup('– 1')}</p>`, '3 000 min^–1 and 5 m^– 1'],
    ['<p>10<sup>-6</sup> 10<SUP>&minus;6</SUP> 10<sup>+3</sup></p>', '10^-6 10^−6 10^+3'],
    ['<p>10<sup> <i>25</i> </sup></p>', '10^25'],
    ['<p>10<sup>2</sup>(<a href="#eq2">2</a>)</p>', '10^2(2)'],
    ['<p>10<SUP>2</SUP>(<A HREF="#Footnote1" NAME="Footref1">1</A>)</p>', '10^2(1)'],
    ['<p>10<SUP>2</SUP>(<A HREF="#Footnote2" NAME="Footref2">2</A>)</p>', '10^2(2)'],
    ['1.2000<SUP>2</SUP>(<A HREF="#Footnote2">2</A>)', '1.2000^2(2)'],
    ['1,2000<SUP>2</SUP>(<A HREF="#Footnote2">2</A>)', '1,2000^2(2)'],
    ['x = 2000<SUP>2</SUP>(<A HREF="#Footnote2">2</A>)', 'x = 2000^2(2)'],
    ['<p><i>10</i><span class="superscript">25</span> <b>m</b><span class="super">3</span></p>', '10^25 m^3'],
    ['<p>&micro;m<sup>2</sup></p>', 'µm^2'],
    // Signed powers in the English text of 32008R0440.
    ['<p>Jmol<sup>-1</sup></p>', 'Jmol^-1'],
    ['<p>μScm<sup>-1</sup></p>', 'μScm^-1'],
    ['<p>day<sup>-1</sup></p>', 'day^-1'],
    ['<p>day<sup>&#x2212;1</sup></p>', 'day^−1'],
    ['<p>m.sec<sup>-2</sup></p>', 'm.sec^-2'],
    ['<p>(time)<sup>-1</sup></p>', '(time)^-1'],
    ['<p>μg· ml<sup>-1</sup></p>', 'μg· ml^-1'],
  ])('keeps the exponent apart from its base: %s', (raw, plain) => {
    expect(stripHtml(raw)).toBe(plain)
    expect(stripHtml(plain)).toBe(plain)
    expect(processContent(raw, 'xhtml', 1000).content).toBe(raw)
  })

  it.each([
    ['plain numbers', '<p>Regulation (EU) No 1025/2012</p>', 'Regulation (EU) No 1025/2012'],
    ['subscripts', '<p>CO<span class="oj-sub">2</span> H<sub>2</sub>O 10<sub>2</sub></p>', 'CO2 H2O 102'],
    ['ordinals', `<p>1${sup('er')} 10<sup>th</sup> n${sup('o')} 45</p>`, '1er 10th no 45'],
    [
      'bracketed notes',
      `<p>Council <a href="#ntr1">(<span class="oj-super oj-note-tag">1</span>)</a> 2012 (${sup('2')})</p>`,
      'Council (1) 2012 (2)',
    ],
    ['linked notes after a number', '<p>of 2012<a href="#n1"><sup>1</sup></a></p>', 'of 20121'],
    ['note tags after a number', '<p>2012<span class="oj-super oj-note-tag">1</span></p>', '20121'],
    ['notes after a word', `<p>Bi-fuel${sup('3')}</p>`, 'Bi-fuel3'],
    ['notes after an abbreviation in prose', `<p>See EU${sup('2')} law.</p>`, 'See EU2 law.'],
    ['notes after a region code', `<p>Region = EU${sup('2')}</p>`, 'Region = EU2'],
    ['notes after a hyphenated word', `<p>A = value for non-EU${sup('2')}</p>`, 'A = value for non-EU2'],
    ['notes after a formula', `<p>F = A + Cv<a href="#n2">${sup('2')}</a></p>`, 'F = A + Cv2'],
    ['a note after a temperature (32008R0440)', '<p>2°C<sup>4</sup></p>', '2°C4'],
    ['leading marks', `<p>${sup('1')} Note</p><p>10</p><p>${sup('2')} Note</p>`, '1 Note\n10\n2 Note'],
    ['fractions', '<p>3<sup>1</sup>/<sub>2</sub></p>', '31/2'],
  ])('leaves %s unchanged', (_name, raw, plain) => {
    expect(stripHtml(raw)).toBe(plain)
  })

  it('renders the repeated footnote after a date once (62008CC0203 DEU)', () => {
    const raw = '<P class="C36Centre">vom 17. Dezember 2009<SUP>1</SUP>' +
      '(<A HREF="#Footnote1" NAME="Footref1">1</A>)\n      </P>'
    expect(stripHtml(raw)).toMatch(/^vom 17\. Dezember 2009\s?\(1\)\s*$/)
  })

  it('renders the repeated footnote after a spaced date once (62005CC0250 ENG)', () => {
    const raw = '<P class="C36Centre">delivered on 8 June 2006 <SUP>1</SUP>' +
      '(<A HREF="#Footnote1" NAME="Footref1">1</A>)</P>'
    expect(stripHtml(raw)).toBe('delivered on 8 June 2006 (1)')
  })

  it.each([
    ['9. M&auml;rz 2006', '9. März 2006(1)'], // 62004CC0346 DEU
    ['9&#951;&#962; Μαρτίου 2006&nbsp;', '9ης Μαρτίου 2006 (1)'], // 62004CC0346 ELL
    ['1<SUP>er</SUP> mars 2007&nbsp;', '1er mars 2007 (1)'],
    ['1&deg; marzo 2007&nbsp;', '1° marzo 2007 (1)'], // 62005CC0222 ITA
    ['1&ordm; marzo 2007&nbsp;', '1º marzo 2007 (1)'], // 62005CC0363 ITA
    ['17 ta&#8217; Di&#267;embru 2009&nbsp;', '17 ta’ Diċembru 2009 (1)'], // 62008CC0203 MLT
    ['1 ta&#8217; Marzu 2007', '1 ta’ Marzu 2007(1)'], // 62005CC0363 MLT
    ["1 ta' Marzu 2007", "1 ta' Marzu 2007(1)"],
    ['14 декември 2006 година', '14 декември 2006 година(1)'], // 62005CC0305 BUL
    ['8&nbsp;June&nbsp;2006', '8 June 2006(1)'],
    ['8 June 2006&nbsp;', '8 June 2006 (1)'],
    ['9.&#160;M&#xE4;rz 2006', '9. März 2006(1)'],
    ['&amp;lt; 9. M&auml;rz 2006', '&lt; 9. März 2006(1)'],
    // 62008CC0203 SPA, FIN, HUN and LAV
    ['17 de diciembre de 2009&nbsp;', '17 de diciembre de 2009 (1)'],
    ['17 p&auml;iv&auml;n&auml; joulukuuta 2009 ', '17 päivänä joulukuuta 2009 (1)'],
    ['2009. december 17.', '2009. december 17.(1)'],
    // 62005CC0222 and 62005CC0363 HUN write the first day as "1‑je".
    ['2007. m&aacute;rcius 1&#8209;je', '2007. március 1‑je(1)'],
    ['2007. március 1‑jén', '2007. március 1‑jén(1)'],
    ['2007. m&aacute;rcius 1&#8209;kg', '2007. március 1‑kg^1(1)'],
    ['2007 m. kovo 1 d.', '2007 m. kovo 1 d.(1)'],
    ['1 marca 2007 r.', '1 marca 2007 r.(1)'],
    ['2009.&nbsp;gada 17.&nbsp;decembr&#299;&nbsp;', '2009. gada 17. decembrī (1)'],
    ['9 &times; 2006', '9 × 2006^1(1)'],
    ['9&nbsp;x&nbsp;2006', '9 x 2006^1(1)'],
    ['10 divided by 2000', '10 divided by 2000^1(1)'],
  ])('distinguishes date notes from powers after decoding %s', (before, plain) => {
    const note = '<SUP>1</SUP>(<A HREF="#Footnote1" NAME="Footref1">1</A>)'
    expect(stripHtml(before + note)).toBe(plain)
  })

  it.each(['10 times 2000', '10 mal 2000', '5 Meter 2000', '12 values 2000'])(
    'keeps the exponent before a matching footnote when %s is not a date',
    (before) => {
      const powerAndNote = '<SUP>2</SUP>(<A HREF="#Footnote2">2</A>)'
      expect(stripHtml(before + powerAndNote)).toBe(`${before}^2(2)`)
    },
  )

  it('never makes the text longer than its markup (cache size estimate)', () => {
    const raw = '10<sup>2</sup>'
    expect(stripHtml(raw).length).toBeLessThanOrEqual(raw.length)
  })
})

describe('toolError()', () => {
  it('wraps an Error instance into MCP error response', () => {
    const result = toolError(new Error('something broke'))
    expect(result.isError).toBe(true)
    expect(result.content).toHaveLength(1)
    expect(result.content[0].type).toBe('text')
    expect(result.content[0].text).toBe('Error: something broke')
  })

  it('wraps a string into MCP error response', () => {
    const result = toolError('raw string error')
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Error: raw string error')
  })

  it('wraps a non-Error object into MCP error response', () => {
    const result = toolError(42)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Error: 42')
  })
})

describe('processContent()', () => {
  it('returns content as-is for xhtml format', () => {
    const result = processContent('<p>Hello</p>', 'xhtml', 1000)
    expect(result.content).toBe('<p>Hello</p>')
    expect(result.truncated).toBe(false)
    expect(result.total_chars).toBe(12)
    expect(result.returned_chars).toBe(12)
    expect(result.offset).toBe(0)
    expect(result.next_offset).toBeNull()
  })

  it('strips HTML for plain format before measuring/slicing', () => {
    const result = processContent('<p>Hello</p>', 'plain', 1000)
    expect(result.content).toBe('Hello')
    expect(result.total_chars).toBe(5)
    expect(result.returned_chars).toBe(5)
  })

  it('defaults offset to 0 when omitted', () => {
    const result = processContent('x'.repeat(10), 'xhtml', 5)
    expect(result.offset).toBe(0)
    expect(result.content).toBe('xxxxx')
  })

  it('slices from the start and reports next_offset when truncated', () => {
    const long = 'x'.repeat(5000)
    const result = processContent(long, 'xhtml', 1000, 0)
    expect(result.truncated).toBe(true)
    expect(result.total_chars).toBe(5000)
    expect(result.returned_chars).toBe(1000)
    expect(result.content.length).toBe(1000)
    expect(result.offset).toBe(0)
    expect(result.next_offset).toBe(1000)
  })

  it('slices a middle window using a non-zero offset', () => {
    const text = '0123456789'
    const result = processContent(text, 'xhtml', 4, 3)
    expect(result.content).toBe('3456')
    expect(result.offset).toBe(3)
    expect(result.returned_chars).toBe(4)
    expect(result.total_chars).toBe(10)
    expect(result.truncated).toBe(true)
    expect(result.next_offset).toBe(7)
  })

  it('reports truncated: false and next_offset: null on the final window', () => {
    const text = '0123456789'
    const result = processContent(text, 'xhtml', 4, 6)
    expect(result.content).toBe('6789')
    expect(result.returned_chars).toBe(4)
    expect(result.truncated).toBe(false)
    expect(result.next_offset).toBeNull()
  })

  it('returns empty content and truncated: false for an offset beyond the end', () => {
    const text = '0123456789'
    const result = processContent(text, 'xhtml', 4, 100)
    expect(result.content).toBe('')
    expect(result.returned_chars).toBe(0)
    expect(result.truncated).toBe(false)
    expect(result.next_offset).toBeNull()
    expect(result.total_chars).toBe(10)
  })

  it('strips HTML before applying the offset window (strip -> slice ordering)', () => {
    const html = '<div>' + 'x'.repeat(100) + '</div>'
    const result = processContent(html, 'plain', 50, 10)
    expect(result.total_chars).toBe(100) // length after stripping, before slicing
    expect(result.content).toBe('x'.repeat(50))
    expect(result.truncated).toBe(true)
    expect(result.next_offset).toBe(60)
  })

  it('paging through offset=0 then offset=next_offset reconstructs the full processed text', () => {
    const original = 'The quick brown fox jumps over the lazy dog. '.repeat(50)
    const maxChars = 137 // deliberately not a clean divisor of the total length

    let cursor = 0
    let reconstructed = ''
    for (let guard = 0; guard < 1000; guard++) {
      const page = processContent(original, 'xhtml', maxChars, cursor)
      reconstructed += page.content
      if (!page.truncated) break
      cursor = page.next_offset as number
    }

    expect(reconstructed).toBe(original)
  })

  it('rejects invalid format at type level', () => {
    // @ts-expect-error — 'pdf' is not assignable to 'plain' | 'xhtml'
    processContent('<p>test</p>', 'pdf', 1000)
  })
})
