import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, it, vi } from 'vitest';

import { createServer } from '../src/server.js';

const act = { celex_id: '32016R0679' };
const cases: [string, Record<string, unknown>, string, string][] = [
  ['eurlex_search', { query: 'data protection' }, 'type', 'REG'],
  ['eurlex_fetch', act, 'lang', 'DEU'],
  ['eurlex_metadata', act, 'lang', 'DEU'],
  ['eurlex_citations', act, 'lang', 'DEU'],
  ['eurlex_preparatory', act, 'lang', 'DEU'],
  ['eurlex_by_eurovoc', { concept: 'data protection' }, 'date_from', '2024-01-01'],
  ['eurlex_consolidated', act, 'lang', 'DEU'],
  ['eurlex_case_law', { query: 'Schrems' }, 'resource_type', 'JUDG'],
  ['eurlex_transposition', { celex_id: '32022L2555' }, 'lang', 'DEU'],
  ['eurlex_structure', act, 'lang', 'DEU'],
  ['eurlex_summary', act, 'lang', 'DEU'],
  ['eurlex_sparql', { query: 'ASK { ?s ?p ?o }' }, 'lang', 'DEU'],
  ['eurlex_guide', {}, 'lang', 'DEU'],
];

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(cases)('%s rejects an unknown field before fetching', async (name, args, key, value) => {
  const request = vi.fn().mockRejectedValue(new Error('Unexpected network request'));
  vi.stubGlobal('fetch', request);
  const server = createServer();
  const client = new Client({ name: 'strict-inputs', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left);
    await client.connect(right);
    const result = await client.callTool({ name, arguments: { ...args, [key]: value } });
    expect(request).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content).toContainEqual(
      expect.objectContaining({ type: 'text', text: expect.stringContaining(key) }),
    );
  } finally {
    await client.close();
    await server.close();
  }
});
