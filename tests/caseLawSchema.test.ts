import { describe, it, expect } from 'vitest'
import {
  caseLawSchema,
  caseLawInputSchema,
  ECLI_REGEX,
} from '../src/schemas/caseLawSchema.js'

describe('caseLawSchema', () => {
  it.each(['date_from', 'date_to'])('requires a real calendar day for %s', (field) => {
    expect(caseLawSchema.safeParse({ [field]: '2024-02-29' }).success).toBe(true)
    expect(caseLawSchema.safeParse({ [field]: '2024-02-30' }).success).toBe(false)
  })

  it('applies defaults for court/type/language/limit', () => {
    const parsed = caseLawSchema.parse({ query: 'Schrems' })
    expect(parsed.court).toBe('any')
    expect(parsed.type).toBe('any')
    expect(parsed.language).toBe('ENG')
    expect(parsed.limit).toBe(10)
  })

  it('accepts a valid ECLI', () => {
    expect(caseLawSchema.parse({ ecli: 'ECLI:EU:C:2014:317' }).ecli).toBe('ECLI:EU:C:2014:317')
    expect(caseLawSchema.parse({ ecli: 'ECLI:EU:T:2007:289' }).ecli).toBe('ECLI:EU:T:2007:289')
  })

  it('accepts a lowercase ECLI (case-insensitive regex; normalization happens client-side)', () => {
    expect(caseLawSchema.parse({ ecli: 'ecli:eu:c:2014:317' }).ecli).toBe('ecli:eu:c:2014:317')
  })

  it('rejects a malformed ECLI', () => {
    expect(() => caseLawSchema.parse({ ecli: 'not-an-ecli' })).toThrow()
    expect(() => caseLawSchema.parse({ ecli: 'ECLI:EU:C:2014' })).toThrow()
  })

  it('ECLI_REGEX matches EU court identifiers', () => {
    expect(ECLI_REGEX.test('ECLI:EU:C:2014:317')).toBe(true)
    expect(ECLI_REGEX.test('ECLI:EU:T:2007:289')).toBe(true)
    expect(ECLI_REGEX.test('ECLI:EU:F:2011:1')).toBe(true)
    expect(ECLI_REGEX.test('random')).toBe(false)
  })

  it('rejects an invalid court/type enum value', () => {
    expect(() => caseLawSchema.parse({ query: 'x', court: 'SUPREME' })).toThrow()
    expect(() => caseLawSchema.parse({ query: 'x', type: 'REG' })).toThrow()
  })

  it('rejects unknown keys (strict)', () => {
    expect(() => caseLawSchema.parse({ query: 'x', foo: 'bar' })).toThrow()
  })

  it('rejects a query shorter than 3 chars', () => {
    expect(() => caseLawSchema.parse({ query: 'ab' })).toThrow()
  })

  it('rejects a bad CELEX for celex_id / related_celex', () => {
    expect(() => caseLawSchema.parse({ celex_id: 'x' })).toThrow()
    expect(() => caseLawSchema.parse({ related_celex: '!' })).toThrow()
  })

  it.each(['E2007C0660', '32016R0679'])('accepts %s as a related act but not a sector-6 ruling', (id) => {
    expect(() => caseLawInputSchema.parse({ celex_id: id })).toThrow(/sector-6/i)
    expect(caseLawInputSchema.parse({ related_celex: id }).related_celex).toBe(id)
  })
})

describe('caseLawInputSchema (at-least-one refinement)', () => {
  it('accepts a single primary input', () => {
    expect(() => caseLawInputSchema.parse({ query: 'Schrems' })).not.toThrow()
    expect(() => caseLawInputSchema.parse({ celex_id: '62012CJ0131' })).not.toThrow()
    expect(() => caseLawInputSchema.parse({ ecli: 'ECLI:EU:C:2014:317' })).not.toThrow()
    expect(() => caseLawInputSchema.parse({ related_celex: '32016R0679' })).not.toThrow()
  })

  it('accepts combined primary inputs', () => {
    expect(() =>
      caseLawInputSchema.parse({ query: 'Schrems', related_celex: '32016R0679' }),
    ).not.toThrow()
  })

  it('rejects when no primary input is provided', () => {
    expect(() => caseLawInputSchema.parse({ court: 'COURT_JUSTICE' })).toThrow(
      /at least one search input/i,
    )
  })
})

describe('caseLawInputSchema provision (#89)', () => {
  it('accepts a provision together with related_celex', () => {
    const parsed = caseLawInputSchema.parse({ related_celex: '32016R0679', provision: '17(1)(b)' })
    expect(parsed.provision).toBe('17(1)(b)')
  })

  it('rejects a provision without related_celex', () => {
    expect(() => caseLawInputSchema.parse({ query: 'Schrems', provision: '17' })).toThrow(
      /provision requires related_celex/,
    )
  })

  it('rejects an unrecognised provision with the accepted forms', () => {
    expect(() =>
      caseLawInputSchema.parse({ related_celex: '32016R0679', provision: '17 Abs. 1' }),
    ).toThrow(/Unrecognised provision.*17 Abs\. 1/)
  })

  it('caps the provision length', () => {
    expect(() =>
      caseLawSchema.parse({ related_celex: '32016R0679', provision: 'x'.repeat(41) }),
    ).toThrow()
  })
})
