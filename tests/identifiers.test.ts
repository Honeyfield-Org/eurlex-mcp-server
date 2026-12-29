import { describe, it, expect } from 'vitest'
import { CELEX_REGEX, DOCUMENT_CELEX_REGEX } from '../src/constants.js'
import {
  normalizeEliToCanonicalUri,
  normalizeOjRefToResourceUri,
} from '../src/services/identifiers.js'

// ===========================================================================
// Task 2: pure identifier normalization (no network)
// ===========================================================================

describe('normalizeEliToCanonicalUri()', () => {
  it.each([
    'REG/2016/679',
    'Reg/2016/679/OJ',
    'reg/2016/679/oj/eng',
    'https://eur-lex.europa.eu/eli/reg/2016/679/oj',
    'https://eur-lex.europa.eu/eli/REG/2016/679/OJ/eng?locale=en#art_5',
  ])('canonicalizes %s to the same act', (eli) => {
    expect(normalizeEliToCanonicalUri(eli)).toBe('http://data.europa.eu/eli/reg/2016/679/oj')
  })

  it.each([
    'C/1999/202/1/oj',
    'C/2016/101/1/corrigendum/2016-06-01/oj',
    'reg/2016/679/AnnexA/oj',
  ])('preserves case-sensitive ELI path segments in %s', (path) => {
    const expected = 'http://data.europa.eu/eli/' + path
    expect(normalizeEliToCanonicalUri(path)).toBe(expected)
    expect(normalizeEliToCanonicalUri(expected + '/DEU')).toBe(expected)
  })

  it('retains the exact version in a localized EUR-Lex link', () => {
    expect(
      normalizeEliToCanonicalUri('https://eur-lex.europa.eu/eli/DIR/2015/2366/2025-01-17/deu'),
    ).toBe('http://data.europa.eu/eli/dir/2015/2366/2025-01-17')
    expect(() =>
      normalizeEliToCanonicalUri('https://eur-lex.europa.eu.example/eli/reg/2016/679'),
    ).toThrow()
  })

  it('ID-E1 – short form gets the /oj suffix and the data.europa.eu base', () => {
    expect(normalizeEliToCanonicalUri('reg/2016/679')).toBe(
      'http://data.europa.eu/eli/reg/2016/679/oj'
    )
  })

  it('ID-E2 – full data.europa.eu URL (already /oj) is preserved', () => {
    expect(normalizeEliToCanonicalUri('http://data.europa.eu/eli/reg/2016/679/oj')).toBe(
      'http://data.europa.eu/eli/reg/2016/679/oj'
    )
  })

  it('ID-E3 – full URL without /oj gets the suffix appended', () => {
    expect(normalizeEliToCanonicalUri('http://data.europa.eu/eli/reg/2016/679')).toBe(
      'http://data.europa.eu/eli/reg/2016/679/oj'
    )
  })

  it('ID-E4 – https and the publications.europa.eu resource host both normalize', () => {
    expect(normalizeEliToCanonicalUri('https://data.europa.eu/eli/dir/2022/2555/oj')).toBe(
      'http://data.europa.eu/eli/dir/2022/2555/oj'
    )
    expect(
      normalizeEliToCanonicalUri('http://publications.europa.eu/resource/eli/dec/2013/490/oj')
    ).toBe('http://data.europa.eu/eli/dec/2013/490/oj')
  })

  it('ID-E5 – surrounding whitespace and slashes are trimmed', () => {
    expect(normalizeEliToCanonicalUri('  /reg/2016/679/  ')).toBe(
      'http://data.europa.eu/eli/reg/2016/679/oj'
    )
  })

  it('ID-E6 – unpadded natural number is kept verbatim (matches the stored ELI literal)', () => {
    // 1995 Data Protection Directive: ELI number "46", CELEX is "31995L0046".
    expect(normalizeEliToCanonicalUri('dir/1995/46')).toBe(
      'http://data.europa.eu/eli/dir/1995/46/oj'
    )
  })

  it('ID-E8 – a dated ELI (consolidated version) keeps its date and gets no /oj suffix (issue #86)', () => {
    expect(normalizeEliToCanonicalUri('http://data.europa.eu/eli/dir/2015/2366/2025-01-17')).toBe(
      'http://data.europa.eu/eli/dir/2015/2366/2025-01-17'
    )
    expect(normalizeEliToCanonicalUri('reg/2016/679/2016-05-04')).toBe(
      'http://data.europa.eu/eli/reg/2016/679/2016-05-04'
    )
  })

  it('ID-E7 – rejects garbage with an example-bearing message', () => {
    expect(() => normalizeEliToCanonicalUri('not-an-eli')).toThrow(/Invalid ELI/)
    expect(() => normalizeEliToCanonicalUri('reg/2016')).toThrow(/reg\/2016\/679/)
    expect(() => normalizeEliToCanonicalUri('')).toThrow(/Invalid ELI/)
  })
})

describe.each([CELEX_REGEX, DOCUMENT_CELEX_REGEX])('CELEX forms %s', (re) => {
  it.each([
    'E2007C0660',
    'E2006C1221(04)',
    'E2024G01124',
    'E2009C0326(01)R(01)',
    'E2006C0150R(01)',
  ])('accepts EFTA sector IDs such as %s (#130)', (id) => expect(id).toMatch(re))
  it.each(['EUROPE', 'E2007', 'E2007C0660/TXT', 'E2007C0660(1)', 'E2024G01124_1'])(
    'rejects malformed EFTA sector ID %s',
    (id) => expect(id).not.toMatch(re),
  )

  it.each([
    '12016E/TXT',
    '12016M/TXT',
    '12016P/TXT',
    '72022L2555AUT_202500243',
    '72002F0584HRV_202608635',
    '72002D0584HRV_1',
    '72002R0584HRV_1',
  ])('accepts treaty and national measure formats such as %s', (id) => expect(id).toMatch(re))
  it.each([
    '12016E//TXT',
    '12016E/../TXT',
    '12016E%2FTXT',
    '32016R0679/TXT',
    '32016R0679_1',
    '72022L2555AUT_',
    '72002_0584HRV_1',
    '72002F0584HRV_1/TXT',
  ])('rejects malformed or unrelated separators in %s', (id) => expect(id).not.toMatch(re))
})

describe('normalizeOjRefToResourceUri()', () => {
  it('ID-O1 – canonical OJ reference maps to the oj resource URI', () => {
    expect(normalizeOjRefToResourceUri('OJ:L_202401689')).toBe(
      'http://publications.europa.eu/resource/oj/L_202401689'
    )
  })

  it('ID-O2 – prefix and series letter are case-normalized', () => {
    expect(normalizeOjRefToResourceUri('oj:l_202401689')).toBe(
      'http://publications.europa.eu/resource/oj/L_202401689'
    )
  })

  it('ID-O3 – surrounding whitespace is trimmed', () => {
    expect(normalizeOjRefToResourceUri('  OJ:C_202400001  ')).toBe(
      'http://publications.europa.eu/resource/oj/C_202400001'
    )
  })

  it('ID-O4 – rejects references without the OJ: prefix or with unsafe chars', () => {
    expect(() => normalizeOjRefToResourceUri('L_202401689')).toThrow(/Invalid OJ reference/)
    expect(() => normalizeOjRefToResourceUri('OJ:L 202401689')).toThrow(/Invalid OJ reference/)
    expect(() => normalizeOjRefToResourceUri('OJ:L_2024/1689')).toThrow(/OJ:L_202401689/)
    expect(() => normalizeOjRefToResourceUri('')).toThrow(/Invalid OJ reference/)
  })
})
