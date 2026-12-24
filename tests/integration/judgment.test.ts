import { expect, it } from 'vitest'

import { handleEurlexMetadata } from '../../src/tools/metadata.js'

it('Schmidberger has a German procedure language even with an English title', async () => {
  const result = await handleEurlexMetadata({ celex_id: '62000CJ0112', language: 'ENG' })
  expect(result.structuredContent?.case_details).toMatchObject({
    procedure_languages: ['DEU'],
    advocates_general: ['Jacobs'],
    opinion_celex_ids: ['62000CC0112'],
    judges_rapporteur: ['Schintgen'],
    court_formations: ['FULL_COURT_C'],
  })
  expect(result.structuredContent?.case_details).not.toHaveProperty('literature')
}, 60_000)

it('Google Spain counts literature beyond the first 100 rows and returns national references', async () => {
  const result = await handleEurlexMetadata({
    celex_id: '62012CJ0131', language: 'ENG', include_case_references: true,
  })
  const details = result.structuredContent?.case_details
  expect(details?.procedure_languages).toContain('SPA')
  expect(details?.national_decisions).toContainEqual(expect.stringContaining('Audiencia Nacional'))
  expect(details?.literature_total).toBeGreaterThan(100)
  expect(details?.literature).toHaveLength(20)
  expect(details?.literature_truncated).toBe(true)
}, 60_000)
