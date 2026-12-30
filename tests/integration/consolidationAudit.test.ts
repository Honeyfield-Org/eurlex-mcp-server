import { describe, expect, it } from 'vitest'

import { CellarClient } from '../../src/services/cellarClient.js'
import { handleEurlexConsolidated } from '../../src/tools/consolidated.js'

// Live regressions for A03 and A09 of the audit of 2026-12-30.
const timeout = 100_000

async function consolidated(celex_id: string, date: string) {
  const result = await handleEurlexConsolidated({
    celex_id,
    date,
    language: 'ENG',
    format: 'plain',
    max_chars: 1000,
    offset: 0,
  })
  if (result.isError || !result.structuredContent) throw new Error(result.content[0].text)
  return result.structuredContent
}

describe('A03 – complete consolidation history (live)', () => {
  it.each([
    // Position 101+ of the history, on the version date and between two versions.
    ['2012-03-14', '02002R0881-20120314'],
    ['2012-05-16', '02002R0881-20120314'],
    // Linked to the act only through 02002R0881-20121212.
    ['2018-08-27', '02002R0881-20180827'],
  ])('32002R0881 on %s is %s', async (date, celex) => {
    expect((await consolidated('32002R0881', date)).consolidated_celex).toBe(celex)
  }, timeout)

  it('lists the history of 32002R0881 back to its first version', async () => {
    const versions = await new CellarClient().listConsolidatedCelexes('reg', 2002, 881)
    expect(versions.length).toBeGreaterThanOrEqual(157)
    expect(versions.at(-1)).toBe('02002R0881-20020604')
  }, timeout)
})

describe('A09 – the returned ELI resolves back to the returned version (live)', () => {
  it.each([
    ['32015R2447', '2026-07-01', '02015R2447-20260701', 'reg_impl/2015/2447/2026-07-01'],
    ['32015R2446', '2026-11-01', '02015R2446-20261101', 'reg_del/2015/2446/2026-11-01'],
    ['32015R0035', '2024-11-14', '02015R0035-20241114', 'reg_del/2015/35/2024-11-14'],
    ['32016R0679', '2020-01-01', '02016R0679-20160504', 'reg/2016/679/2016-05-04'],
  ])('%s on %s', async (act, date, celex, eli) => {
    const result = await consolidated(act, date)
    expect(result.consolidated_celex).toBe(celex)
    expect(result.eli_url).toBe(`http://data.europa.eu/eli/${eli}`)
    expect(await new CellarClient().resolveEliToCelex(result.eli_url as string)).toBe(celex)
  }, timeout)
})
