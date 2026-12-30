import { describe, it, expect } from 'vitest'
import {
  caseNumberTitleQueries,
  caseNumberToCelexCandidates,
  matchesCaseNumber,
  parseCaseNumber,
} from '../src/services/caseNumber.js'

describe('parseCaseNumber()', () => {
  it('CN1 – parses modern Court of Justice, General Court, and CST case numbers', () => {
    expect(parseCaseNumber('C-131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C-311/18')).toEqual({ court: 'C', year: 2018, number: 311 })
    expect(parseCaseNumber('C-252/21')).toEqual({ court: 'C', year: 2021, number: 252 })
    expect(parseCaseNumber('T-548/25')).toEqual({ court: 'T', year: 2025, number: 548 })
    expect(parseCaseNumber('F-1/11')).toEqual({ court: 'F', year: 2011, number: 1 })
  })

  it('CN2 – handles case-insensitivity, surrounding whitespace, leading zeros, and 4-digit case numbers', () => {
    expect(parseCaseNumber('  c-131/12  ')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('t-0042/09')).toEqual({ court: 'T', year: 2009, number: 42 })
    expect(parseCaseNumber('T-1050/23')).toEqual({ court: 'T', year: 2023, number: 1050 })
  })

  it('CN3 – accepts hyphen variants, optional spaces around hyphen/separator, and Case/Rs./Aff. prefixes', () => {
    expect(parseCaseNumber('C-131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C\u2010131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C\u2011131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C\u2013131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C 131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('C - 131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('Case C-131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('Rechtssache C-131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('Rs. C-131/12')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('Aff. T-548/25')).toEqual({ court: 'T', year: 2025, number: 548 })
    expect(parseCaseNumber('Affaire 26/62')).toEqual({ court: 'C', year: 1962, number: 26 })
  })

  it('CN4 – parses 4-digit years for prefixed case numbers', () => {
    expect(parseCaseNumber('C-131/2012')).toEqual({ court: 'C', year: 2012, number: 131 })
    expect(parseCaseNumber('T-1/1989')).toEqual({ court: 'T', year: 1989, number: 1 })
  })

  it('CN5 – resolves 2-digit years across the 1952/2000 pivot', () => {
    expect(parseCaseNumber('C-1/52')).toEqual({ court: 'C', year: 1952, number: 1 })
    expect(parseCaseNumber('C-1/89')).toEqual({ court: 'C', year: 1989, number: 1 })
    expect(parseCaseNumber('C-1/99')).toEqual({ court: 'C', year: 1999, number: 1 })
    expect(parseCaseNumber('C-1/00')).toEqual({ court: 'C', year: 2000, number: 1 })
    expect(parseCaseNumber('C-1/51')).toEqual({ court: 'C', year: 2051, number: 1 })
  })

  it('CN6 – parses pre-1989 unprefixed case numbers (52–89) as Court of Justice', () => {
    expect(parseCaseNumber('26/62')).toEqual({ court: 'C', year: 1962, number: 26 })
    expect(parseCaseNumber('6/64')).toEqual({ court: 'C', year: 1964, number: 6 })
    expect(parseCaseNumber('120/78')).toEqual({ court: 'C', year: 1978, number: 120 })
    expect(parseCaseNumber('100/89')).toEqual({ court: 'C', year: 1989, number: 100 })
    expect(parseCaseNumber('1/52')).toEqual({ court: 'C', year: 1952, number: 1 })
  })

  it('CN7 – accepts P (appeal) and PPU (urgent preliminary ruling) suffixes', () => {
    expect(parseCaseNumber('C-601/15 PPU')).toEqual({ court: 'C', year: 2015, number: 601 })
    expect(parseCaseNumber('C-601/15PPU')).toEqual({ court: 'C', year: 2015, number: 601 })
    expect(parseCaseNumber('C-123/20 P')).toEqual({ court: 'C', year: 2020, number: 123 })
    expect(parseCaseNumber('c-123/20 p')).toEqual({ court: 'C', year: 2020, number: 123 })
    expect(parseCaseNumber('T-123/15 P')).toEqual({ court: 'T', year: 2015, number: 123 })
  })

  it('CN8 – rejects ancillary procedure suffixes so they fall back to title search', () => {
    expect(parseCaseNumber('T-201/04 R')).toBeNull()
    expect(parseCaseNumber('C-131/12 DEP')).toBeNull()
    expect(parseCaseNumber('C-131/12 INT')).toBeNull()
    expect(parseCaseNumber('C-131/12 REV')).toBeNull()
    expect(parseCaseNumber('C-131/12 P(R)')).toBeNull()
    expect(parseCaseNumber('T-10/20 AJ')).toBeNull()
  })

  it('CN9 – rejects non-case-numbers, legislative references, and invalid numbers/years', () => {
    expect(parseCaseNumber('Schrems')).toBeNull()
    expect(parseCaseNumber('Google Spain')).toBeNull()
    expect(parseCaseNumber('C-131/12 Google')).toBeNull()
    expect(parseCaseNumber('Case Google Spain')).toBeNull()
    expect(parseCaseNumber('C131/12')).toBeNull()
    expect(parseCaseNumber('62012CJ0131')).toBeNull()
    // Directive 95/46/EC and Regulation 2016/679 must not be mistaken for cases
    expect(parseCaseNumber('95/46')).toBeNull()
    expect(parseCaseNumber('2016/679')).toBeNull()
    expect(parseCaseNumber('77/388')).toBeNull()
    // Unprefixed post-1989 numbers are excluded to avoid ambiguous fractions
    expect(parseCaseNumber('131/12')).toBeNull()
    expect(parseCaseNumber('1/90')).toBeNull()
    // Zero case number, >4 digits, or out-of-range 4-digit year
    expect(parseCaseNumber('C-0/12')).toBeNull()
    expect(parseCaseNumber('0/62')).toBeNull()
    expect(parseCaseNumber('C-12345/12')).toBeNull()
    expect(parseCaseNumber('C-1/1951')).toBeNull()
    expect(parseCaseNumber('C-1/2100')).toBeNull()
    expect(parseCaseNumber('')).toBeNull()
  })
})

describe('caseNumberToCelexCandidates()', () => {
  const withSuffixes = (base: string) => [
    base,
    `${base}(01)`,
    `${base}(02)`,
    `${base}(03)`,
    `${base}(04)`,
    `${base}(05)`,
  ]

  it('CN10 – expands C- case numbers with (01)-(05) suffixes and CP (VIEW_AG) for type=any', () => {
    const parsed = { court: 'C' as const, year: 2012, number: 131 }
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'any' })).toEqual([
      ...withSuffixes('62012CJ0131'),
      ...withSuffixes('62012CO0131'),
      ...withSuffixes('62012CC0131'),
      '62012CP0131',
    ])
    expect(caseNumberToCelexCandidates(parsed, { court: 'COURT_JUSTICE', type: 'JUDG' })).toEqual(
      withSuffixes('62012CJ0131'),
    )
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'ORDER' })).toEqual(
      withSuffixes('62012CO0131'),
    )
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'OPIN_AG' })).toEqual(
      withSuffixes('62012CC0131'),
    )
  })

  it('CN10b – PPU case includes CP (VIEW_AG) under type=any, and excludes procedural notice CN', () => {
    const parsed = parseCaseNumber('C-601/15 PPU')!
    const anyCandidates = caseNumberToCelexCandidates(parsed, { court: 'any', type: 'any' })
    expect(anyCandidates).toContain('62015CJ0601')
    expect(anyCandidates).toContain('62015CP0601')
    expect(anyCandidates).not.toContain('62015CN0601')
    // Specific procedure types do not include CP (whose resource-type is VIEW_AG).
    expect(
      caseNumberToCelexCandidates(parsed, { court: 'any', type: 'OPIN_AG' }),
    ).not.toContain('62015CP0601')
  })

  it('CN11 – expands T- case numbers including TC (General Court AG opinion) and multi-order suffixes', () => {
    const parsed = { court: 'T' as const, year: 2025, number: 548 }
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'any' })).toEqual([
      ...withSuffixes('62025TJ0548'),
      ...withSuffixes('62025TO0548'),
      ...withSuffixes('62025TC0548'),
    ])
    expect(caseNumberToCelexCandidates(parsed, { court: 'GENERAL_COURT', type: 'ORDER' })).toEqual(
      withSuffixes('62025TO0548'),
    )
    expect(caseNumberToCelexCandidates(parsed, { court: 'GENERAL_COURT', type: 'OPIN_AG' })).toEqual(
      withSuffixes('62025TC0548'),
    )

    // Multi-order General Court case T-201/04 carries (02) and (03) orders.
    const msft = caseNumberToCelexCandidates(parseCaseNumber('T-201/04')!, {
      court: 'any',
      type: 'any',
    })
    expect(msft).toContain('62004TJ0201')
    expect(msft).toContain('62004TO0201')
    expect(msft).toContain('62004TO0201(02)')
    expect(msft).toContain('62004TO0201(03)')
  })

  it('CN12 – expands F- case numbers (CST: FJ/FO only, no OPIN_AG, only court=any)', () => {
    const parsed = { court: 'F' as const, year: 2011, number: 1 }
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'any' })).toEqual([
      ...withSuffixes('62011FJ0001'),
      ...withSuffixes('62011FO0001'),
    ])
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'JUDG' })).toEqual(
      withSuffixes('62011FJ0001'),
    )
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'OPIN_AG' })).toEqual([])
    expect(caseNumberToCelexCandidates(parsed, { court: 'COURT_JUSTICE', type: 'any' })).toEqual([])
    expect(caseNumberToCelexCandidates(parsed, { court: 'GENERAL_COURT', type: 'any' })).toEqual([])
  })

  it('CN13 – pads pre-1989 numbers to 4 digits', () => {
    const parsed = { court: 'C' as const, year: 1962, number: 26 }
    expect(caseNumberToCelexCandidates(parsed, { court: 'any', type: 'JUDG' })).toEqual(
      withSuffixes('61962CJ0026'),
    )
  })

  it('CN14 – returns empty array when court filter contradicts the case prefix', () => {
    expect(
      caseNumberToCelexCandidates(
        { court: 'C', year: 2012, number: 131 },
        { court: 'GENERAL_COURT', type: 'any' },
      ),
    ).toEqual([])
    expect(
      caseNumberToCelexCandidates(
        { court: 'T', year: 2025, number: 548 },
        { court: 'COURT_JUSTICE', type: 'any' },
      ),
    ).toEqual([])
  })
})

describe('caseNumberTitleQueries()', () => {
  it.each([
    ['C-415/05 P', ['C-415/05 P']],
    ['6/64', ['6/64', '6-64']],
    ['C-58/64', ['C-58/64', '58/64', '58-64']],
    ['Schrems', ['Schrems']],
  ])('CN15 – %s', (input, expected) => {
    expect(caseNumberTitleQueries(input)).toEqual(expected)
  })
})

describe('matchesCaseNumber()', () => {
  const matches = (input: string, title: string, celex = '61999CJ9999') =>
    matchesCaseNumber(parseCaseNumber(input)!, { celex, title })

  it('CN16 – accepts the number in a joined title, with any hyphen', () => {
    expect(matches('C-415/05 P', 'Joined cases C-402/05 P and C-415/05 P.')).toBe(true)
    expect(matches('C-415/05', 'Joined cases C\u2011402/05 P and C\u2011415/05 P.')).toBe(true)
    expect(matches('58/64', 'Joined cases 56 and 58-64.')).toBe(true)
    expect(matches('6/64', 'Case 6/64.')).toBe(true)
  })

  it('CN17 – rejects longer numbers and other courts', () => {
    expect(matches('6/64', 'Case 26-64.')).toBe(false)
    expect(matches('6/64', 'Case 6-641.')).toBe(false)
    expect(matches('C-15/05', 'Case C-415/05 P.')).toBe(false)
    expect(matches('C-315/01', 'Case T-315/01.')).toBe(false)
    expect(matches('26/89', 'Case T-26/89.')).toBe(false)
  })

  it('CN18 – accepts any document type of the case by CELEX', () => {
    expect(matches('6/64', '', '61964CJ0006')).toBe(true)
    expect(matches('T-201/04', '', '62004TO0201(02)')).toBe(true)
    expect(matches('6/64', '', '61964CJ0026')).toBe(false)
  })
})
