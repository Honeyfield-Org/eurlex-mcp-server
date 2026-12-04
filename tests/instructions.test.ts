import { describe, it, expect, afterAll } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { INSTRUCTIONS_MAX_CHARS, SERVER_INSTRUCTIONS } from '../src/instructions.js'
import { createServer } from '../src/server.js'

const transports: Array<{ close: () => Promise<void> }> = []

afterAll(async () => {
  for (const t of transports) await t.close().catch(() => {})
})

/** Tool names as a client sees them in tools/list, however a tool is registered. */
async function listedToolNames(): Promise<string[]> {
  const server = createServer()
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  transports.push(clientTransport, serverTransport)
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const { tools } = await client.listTools()
  return tools.map((t) => t.name)
}

describe('server instructions (#88)', () => {
  it('IN1 – stay under the 2048-character cap (Claude Code truncates silently)', () => {
    expect(INSTRUCTIONS_MAX_CHARS).toBe(2048)
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(INSTRUCTIONS_MAX_CHARS)
  })

  it('IN2 – name every tool the server lists', async () => {
    const names = await listedToolNames()
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      expect(SERVER_INSTRUCTIONS, `instructions mention ${name}`).toContain(name)
    }
  })

  it('IN3 – explain legislation and case-law CELEX numbers', () => {
    expect(SERVER_INSTRUCTIONS).toContain('32016R0679')
    // Case number -> CELEX, verified live against Cellar on 2026-12-04.
    expect(SERVER_INSTRUCTIONS).toContain('C-131/12 -> 62012CJ0131')
    expect(SERVER_INSTRUCTIONS).toContain('T-548/25 -> 62025TO0548')
    for (const code of ['CJ', 'TJ', 'CO', 'TO', 'CC']) {
      expect(SERVER_INSTRUCTIONS).toContain(code)
    }
    // A fallback when the CELEX cannot be derived (joined cases, unknown code).
    expect(SERVER_INSTRUCTIONS).toContain('eurlex_case_law(query)')
  })

  it('IN4 – send the model to eurlex_guide before eurlex_sparql', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/eurlex_sparql\. Call eurlex_guide first/)
  })

  it('IN5 – name the pagination input parameter, not only the response field', () => {
    expect(SERVER_INSTRUCTIONS).toContain('next_offset as offset')
  })

  it('IN6 – point rulings on one article to the provision filter (#89)', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/eurlex_case_law[^\n]*add provision/)
    expect(SERVER_INSTRUCTIONS).toContain('provision "17(1)"')
  })
})
