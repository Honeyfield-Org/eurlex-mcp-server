import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { resolve } from 'path'

import { INSTRUCTIONS_MAX_CHARS, SERVER_INSTRUCTIONS } from '../src/instructions.js'

// Tool names as registered in src/tools/*.ts — read from source so a new tool
// that is not mentioned in the instructions fails this test.
const toolsDir = resolve(__dirname, '../src/tools')
const registeredTools = readdirSync(toolsDir)
  .filter((f) => f.endsWith('.ts'))
  .flatMap((f) => {
    const src = readFileSync(resolve(toolsDir, f), 'utf-8')
    return [...src.matchAll(/registerTool\(\s*'(eurlex_\w+)'/g)].map((m) => m[1])
  })

describe('server instructions (#88)', () => {
  it('IN1 – stay under the 2048-character cap (Claude Code truncates silently)', () => {
    expect(INSTRUCTIONS_MAX_CHARS).toBe(2048)
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(INSTRUCTIONS_MAX_CHARS)
  })

  it('IN2 – name every registered tool', () => {
    expect(registeredTools.length).toBe(12)
    for (const name of registeredTools) {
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
  })

  it('IN4 – send the model to eurlex_guide before eurlex_sparql', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/eurlex_sparql\. Call eurlex_guide first/)
  })
})
