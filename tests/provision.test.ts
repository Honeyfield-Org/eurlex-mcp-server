import { describe, it, expect } from 'vitest'
import {
  parseProvision,
  provisionRegex,
  provisionLabel,
  parseCitingParagraphs,
} from '../src/services/provision.js'

// Matches a Cellar provision code against the regex built for an input, the
// way Virtuoso's REGEX(STR(?prov), ...) would.
function matches(input: string, code: string): boolean {
  const parsed = parseProvision(input)
  if (!parsed) throw new Error(`unparseable: ${input}`)
  return new RegExp(provisionRegex(parsed)).test(code)
}

describe('parseProvision()', () => {
  it('PV1 – parses human article references with optional prefix, case and spaces', () => {
    expect(parseProvision('17')).toEqual({ kind: 'article', article: 17 })
    expect(parseProvision('Art. 17(1)(b)')).toEqual({
      kind: 'article',
      article: 17,
      paragraph: 1,
      point: 'B',
    })
    expect(parseProvision('Article 17 (1)')).toEqual({ kind: 'article', article: 17, paragraph: 1 })
    expect(parseProvision('artikel 6')).toEqual({ kind: 'article', article: 6 })
  })

  it('PV2 – maps inserted-article letters to Latin suffixes (3a = BIS, 3b = TER)', () => {
    expect(parseProvision('3a')).toMatchObject({ article: 3, suffix: 'BIS' })
    expect(parseProvision('Art. 3b(2)')).toMatchObject({ article: 3, suffix: 'TER', paragraph: 2 })
  })

  it('PV3 – parses recitals in English and German', () => {
    expect(parseProvision('recital 39')).toEqual({ kind: 'recital', recital: 39 })
    expect(parseProvision('Erwägungsgrund 39')).toEqual({ kind: 'recital', recital: 39 })
  })

  it('PV4 – parses raw Cellar codes', () => {
    expect(parseProvision('A17P1LB')).toEqual({
      kind: 'article',
      article: 17,
      suffix: undefined,
      paragraph: 1,
      point: 'B',
    })
    expect(parseProvision('A03BIS')).toMatchObject({ article: 3, suffix: 'BIS' })
    expect(parseProvision('A04PT7')).toMatchObject({ article: 4, paragraph: 7 })
    expect(parseProvision('A06P1L1LF')).toMatchObject({ article: 6, paragraph: 1, point: 'F' })
    expect(parseProvision('C39')).toEqual({ kind: 'recital', recital: 39 })
  })

  it('PV5 – rejects what it cannot express', () => {
    for (const bad of ['', 'abc', '17(1)(b)(ii)', '17 Abs. 1 lit. b', '1234', '17(b)(1)']) {
      expect(parseProvision(bad)).toBeNull()
    }
  })
})

describe('parseProvision() – review fixes', () => {
  it('PV6 – dotted numbering is rejected instead of being read as one number', () => {
    for (const bad of ['17.1', '17.1.b', '92.1', 'Art. 17.1']) {
      expect(parseProvision(bad)).toBeNull()
    }
    expect(parseProvision('Art. 17')).toEqual({ kind: 'article', article: 17 })
    expect(parseProvision('Art.17(1)')).toEqual({ kind: 'article', article: 17, paragraph: 1 })
  })

  it('PV7 – every code the tool returns round-trips as input', () => {
    // Live GDPR codes (2026-12-04) that the structured form cannot express.
    for (const code of ['A45P1SNT2', 'C14SNT2', 'A06P1PTFL2', 'A12P5L1SNT2', 'A17L1']) {
      expect(parseProvision(code)).toEqual({ kind: 'code', code })
      expect(matches(code, code)).toBe(true)
    }
  })

  it('PV8 – an exact code matches itself and below, not siblings', () => {
    expect(matches('A45P1SNT2', 'A45P1SNT2')).toBe(true)
    expect(matches('A45P1SNT2', 'A45P1SNT20')).toBe(false)
    expect(matches('A17L1', 'A17L1LB')).toBe(true)
    expect(matches('A17L1', 'A17L10')).toBe(false)
    expect(matches('A17L1', 'A17')).toBe(false)
    expect(matches('A06P1PTFL2', 'A06P1PTFL2')).toBe(true)
  })

  it('PV9 – a trailing subparagraph code no longer widens to the whole article', () => {
    expect(parseProvision('A06P1L2')).toEqual({ kind: 'code', code: 'A06P1L2' })
    expect(matches('A06P1L2', 'A06P1L1LF')).toBe(false)
  })
})

describe('explicit subparagraph codes (A06)', () => {
  it('PS1 – keeps the subparagraph of a raw code', () => {
    expect(parseProvision('A06P1L2LF')).toEqual({
      kind: 'article',
      article: 6,
      suffix: undefined,
      paragraph: 1,
      subparagraph: 2,
      point: 'F',
    })
  })

  it('PS2 – matches only that subparagraph', () => {
    expect(matches('A06P1L1LF', 'A06P1L1LF')).toBe(true)
    expect(matches('A06P1L1LF', 'A06P1L1PTF')).toBe(true)
    expect(matches('A06P1L1LF', 'A06P1L1LFSNT2')).toBe(true)
    expect(matches('A06P1L2LF', 'A06P1L1LF')).toBe(false)
    expect(matches('A06P1L1LF', 'A06P1L2LF')).toBe(false)
    expect(matches('A06P1L1LF', 'A06P1L10LF')).toBe(false)
    expect(matches('A06P1L1LF', 'A06P1LF')).toBe(false)
    expect(matches('A07L1LF', 'A07L2LF')).toBe(false)
  })

  it('PS3 – human input and codes without a subparagraph stay broad', () => {
    for (const code of ['A06P1L1LF', 'A06P1L2LF', 'A06P1LF', 'A06P1PTFL2']) {
      expect(matches('6(1)(f)', code)).toBe(true)
      expect(matches('A06P1LF', code)).toBe(true)
    }
  })

  it('PS4 – the label names the subparagraph', () => {
    expect(provisionLabel(parseProvision('A06P1L2LF')!)).toBe(
      'Article 6(1), subparagraph 2, point (f)',
    )
    expect(provisionLabel(parseProvision('6(1)(f)')!)).toBe('Article 6(1)(f)')
  })
})

describe('provisionRegex()', () => {
  it('PR1 – an article matches itself and its subdivisions, zero-padded or not', () => {
    expect(matches('17', 'A17')).toBe(true)
    expect(matches('17', 'A17P1LB')).toBe(true)
    expect(matches('17', 'A17SNT1')).toBe(true)
    expect(matches('3', 'A03')).toBe(true)
    expect(matches('3', 'A03P2')).toBe(true)
  })

  it('PR2 – an article does not match a longer number or an inserted article', () => {
    expect(matches('17', 'A170')).toBe(false)
    expect(matches('1', 'A10')).toBe(false)
    expect(matches('1', 'A101')).toBe(false)
    expect(matches('3', 'A03BIS')).toBe(false)
    expect(matches('3a', 'A03BIS')).toBe(true)
    expect(matches('3a', 'A03TER')).toBe(false)
  })

  it('PR3 – a paragraph matches P and PT forms, not a longer number', () => {
    expect(matches('12(5)', 'A12P5')).toBe(true)
    expect(matches('12(5)', 'A12P5LB')).toBe(true)
    expect(matches('12(5)', 'A12P50')).toBe(false)
    expect(matches('4(7)', 'A04PT7')).toBe(true)
    expect(matches('4(7)', 'A04PT71')).toBe(false)
    expect(matches('12(5)', 'A12')).toBe(false)
  })

  it('PR4 – a point matches L and PT forms and an intervening subparagraph', () => {
    expect(matches('17(1)(d)', 'A17P1LD')).toBe(true)
    expect(matches('17(1)(d)', 'A17P1PTD')).toBe(true)
    expect(matches('6(1)(f)', 'A06P1L1LF')).toBe(true)
    expect(matches('6(1)(f)', 'A06P1PTFL2')).toBe(true)
    expect(matches('6(3)(b)', 'A06P3SNT1LB')).toBe(true)
    expect(matches('17(1)(d)', 'A17P1LE')).toBe(false)
    expect(matches('17(1)(d)', 'A17P1')).toBe(false)
  })

  it('PR4b – a point directly under an article (Directive 95/46 Art. 7(f))', () => {
    expect(parseProvision('7(f)')).toEqual({ kind: 'article', article: 7, point: 'F' })
    expect(parseProvision('A07LF')).toMatchObject({ article: 7, point: 'F', paragraph: undefined })
    expect(matches('7(f)', 'A07LF')).toBe(true)
    expect(matches('7(f)', 'A07PTF')).toBe(true)
    expect(matches('7(f)', 'A07LE')).toBe(false)
    expect(matches('7(f)', 'A07P1LF')).toBe(false)
    expect(matches('7', 'A07LF')).toBe(true)
  })

  it('PR5 – a recital matches C codes, not a longer number', () => {
    expect(matches('recital 14', 'C14')).toBe(true)
    expect(matches('recital 14', 'C14SNT2')).toBe(true)
    expect(matches('recital 14', 'C146SNT6')).toBe(false)
  })

  it('PR6 – the regex holds only safe characters', () => {
    const parsed = parseProvision('Art. 3a(2)(c)')
    expect(parsed).not.toBeNull()
    // No quote or backslash can reach the SPARQL string literal.
    expect(provisionRegex(parsed!)).not.toMatch(/["'\\]/)
  })
})

describe('provisionLabel()', () => {
  it('PL1 – renders a readable label', () => {
    expect(provisionLabel(parseProvision('A17P1LB')!)).toBe('Article 17(1)(b)')
    expect(provisionLabel(parseProvision('3a')!)).toBe('Article 3a')
    expect(provisionLabel(parseProvision('C39')!)).toBe('Recital 39')
    expect(provisionLabel(parseProvision('A45P1SNT2')!)).toBe('provision A45P1SNT2')
  })
})

describe('parseCitingParagraphs()', () => {
  it('CP1 – parses single numbers and ranges', () => {
    expect(parseCitingParagraphs('N 21')).toEqual([21])
    expect(parseCitingParagraphs('N 8 20 24 25 37 42 44 - 46 49')).toEqual([
      8, 20, 24, 25, 37, 42, 44, 45, 46, 49,
    ])
  })

  it('CP2 – ignores unknown tokens and absurd ranges', () => {
    expect(parseCitingParagraphs('N 1 x 3')).toEqual([1, 3])
    expect(parseCitingParagraphs('N 1 - 9999')).toEqual([1])
    expect(parseCitingParagraphs('')).toEqual([])
  })
})
