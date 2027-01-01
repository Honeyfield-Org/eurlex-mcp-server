import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, it } from 'vitest'

it.each(['legacy', 'auto'] as const)('stdio serves the %s handshake and tool calls', async (mode) => {
  const client = new Client({ name: 'stdio-test', version: '1' }, { versionNegotiation: { mode } })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'src/index.ts'],
  })
  try {
    await client.connect(transport)
    expect(client.getNegotiatedProtocolVersion()).toBe(mode === 'legacy' ? '2025-11-25' : '2026-07-28')
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(13)
    for (const { name, inputSchema, outputSchema } of tools) {
      for (const schema of [inputSchema, outputSchema]) {
        expect(schema?.type, name).toBe('object')
        expect([undefined, 'https://json-schema.org/draft/2020-12/schema'], name).toContain(schema?.$schema)
      }
    }
    const result = await client.callTool({ name: 'eurlex_guide', arguments: {} })
    expect(result.structuredContent).toEqual({ guide: expect.stringContaining('CELEX') })
  } finally {
    await client.close()
  }
}, 15_000)
