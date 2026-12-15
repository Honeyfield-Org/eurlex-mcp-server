import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'

import type { ToolResult } from '../../src/types.js'

// Opt in explicitly. The normal integration suite should never generate benchmark traffic.
const mode = (import.meta as ImportMeta & { env: { MODE: string } }).env.MODE
const live = mode === 'cache-bench-live'
const rounds = live ? 1 : 7
const celex_id = '32024R1689'
const eli = 'reg/2024/1689'
const language = 'ENG'
const page = { language, format: 'plain' as const, max_chars: 20000, offset: 0 }
const fixture = readFileSync(
  new URL('../fixtures/aiact-32024R1689-abridged.xhtml', import.meta.url),
  'utf8',
).repeat(128)
const realFetch = globalThis.fetch

function unwrap<T>(result: ToolResult<T>): T {
  if (!result.structuredContent) throw new Error(result.content[0].text)
  return result.structuredContent
}

async function handlers() {
  // A fresh singleton for each cold sample. Exclude module loading from timings.
  vi.resetModules()
  const { handleEurlexFetch: fetchPage } = await import('../../src/tools/fetch.js')
  const { handleEurlexStructure: structure } = await import('../../src/tools/structure.js')
  const { sharedCellarClient: client } = await import('../../src/services/cellarClient.js')
  return { fetchPage, structure, client }
}

afterEach(() => vi.unstubAllGlobals())

it.skipIf(mode !== 'cache-bench-mock' && !live)(
  'measures AI Act reads and upstream requests',
  async () => {
    let rest = 0
    let sparql = 0
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const lookup = init.method === 'POST'
      if (lookup) sparql++
      else rest++
      if (live) return realFetch(url, init)
      await delay(25)
      return lookup
        ? Response.json({ results: { bindings: [{ celex: { value: celex_id } }] } })
        : new Response(fixture)
    })

    const samples = new Map<string, number[]>()
    const checks = new Map<string, string>()
    async function measure(name: string, run: () => Promise<unknown>) {
      rest = sparql = 0
      const start = performance.now()
      const result = await run()
      const elapsed = performance.now() - start
      const hash = createHash('sha256').update(JSON.stringify(result)).digest('hex').slice(0, 12)
      const check = 'REST=' + rest + ' SPARQL=' + sparql + ' hash=' + hash
      expect(check).toBe(checks.get(name) ?? check)
      checks.set(name, check)
      const values = samples.get(name) ?? []
      values.push(elapsed)
      samples.set(name, values)
      if (values.length === rounds) {
        const median = values.sort((a, b) => a - b)[Math.floor(rounds / 2)]
        process.stdout.write(
          [
            live ? 'live' : 'mock',
            name,
            'median_ms=' + median.toFixed(2),
            'n=' + rounds,
            check,
          ].join(' ') + '\n',
        )
      }
    }

    for (let i = 0; i < rounds; i++) {
      const { fetchPage } = await handlers()
      const first = async () => unwrap(await fetchPage({ ...page, celex_id }))
      await measure('cold page', first)
      await measure('warm page', first)

      const research = await handlers()
      await measure('outline + 3 articles', async () => {
        const outline = unwrap(await research.structure({ celex_id, language }))
        const articles = outline.outline.filter((entry) => entry.level === 4).slice(0, 3)
        expect(articles).toHaveLength(3)
        const pages = []
        for (const { offset } of articles) {
          pages.push(unwrap(await research.fetchPage({ ...page, celex_id, offset })))
        }
        return [outline, ...pages]
      })

      const sequential = await handlers()
      await measure('3 pages by ELI', async () => {
        const pages = []
        let offset = 0
        for (let j = 0; j < 3; j++) {
          const data = unwrap(await sequential.fetchPage({ ...page, eli, offset }))
          expect(data.returned_chars).toBe(page.max_chars)
          pages.push(data)
          offset += data.returned_chars
        }
        return pages
      })

      const { client } = await handlers()
      await measure('3 OJ lookups', async () => {
        const ids = []
        for (let j = 0; j < 3; j++) ids.push(await client.resolveOjRefToCelex('OJ:L_202401689'))
        expect(ids).toEqual([celex_id, celex_id, celex_id])
        return ids
      })

      const parallel = await handlers()
      await measure('3 parallel ELI reads', () =>
        Promise.all(
          [0, 20000, 40000].map(async (offset) =>
            unwrap(await parallel.fetchPage({ ...page, eli, offset })),
          ),
        ),
      )
    }
  },
  240_000,
)
