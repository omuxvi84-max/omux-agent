import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { McpWorker, parseMcpConfigs } from '../../workers/mcp';

// A real newline-delimited JSON-RPC MCP fixture, not a mocked discovery result.
const SERVER = String.raw`
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const message = JSON.parse(line);
  if (!message.id) return;
  let result = {};
  if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } };
  if (message.method === 'tools/list') result = { tools: [
    { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    { name: 'secret', inputSchema: { type: 'object' } }
  ] };
  if (message.method === 'tools/call') result = { content: [{ type: 'text', text: message.params.arguments.text }], isError: false };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
});
`;

describe('MCP client', () => {
  it('rejects malformed configuration before starting a process', () => {
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'bad', transport: 'stdio', command: 'node', args: 'not-an-array' }]))).toThrow('args');
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'bad', transport: 'http', url: 'http://127.0.0.1:1', headers: { Host: 'other' } }]))).toThrow('forbidden');
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'bad', transport: 'http', url: 'https://user:pass@example.com' }]))).toThrow('credential-free');
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'bad', transport: 'http', url: 'https://127.0.0.1:8443' }]))).toThrow('private or local');
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'bad', transport: 'http', url: 'http://example.com' }]))).toThrow('public HTTPS or explicit loopback');
    expect(() => parseMcpConfigs(JSON.stringify([{ id: 'same', transport: 'http', url: 'https://example.com' }, { id: 'same', transport: 'http', url: 'https://example.com' }]))).toThrow('unique');
  });

  it('discovers, validates and calls a real stdio MCP server with permissions', async () => {
    const worker = new McpWorker([{ id: 'fixture', transport: 'stdio', command: process.execPath, args: ['-e', SERVER], allowTools: ['echo'], timeoutMs: 3_000 }]);
    const tools = await worker.discover('fixture');
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);
    const result = await worker.call('fixture', 'echo', { text: 'hello' }) as { untrusted: boolean; result: { content: Array<{ text: string }> } };
    expect(result.untrusted).toBe(true);
    expect(result.result.content[0].text).toBe('hello');
    await expect(worker.call('fixture', 'echo', {})).rejects.toThrow('Missing text');
    await expect(worker.call('fixture', 'secret', {})).rejects.toThrow('not discovered or is not permitted');
    await worker.close();
  });

  it('discovers and calls a real HTTP MCP server', async () => {
    let sawSession = false;
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const message = JSON.parse(raw);
        if (!message.id) { res.writeHead(202).end(); return; }
        let result: unknown = {};
        if (message.method === 'initialize') {
          res.setHeader('Mcp-Session-Id', 'fixture-session');
          result = { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'http-fixture', version: '1' } };
        }
        if (req.headers['mcp-session-id'] === 'fixture-session') sawSession = true;
        if (message.method === 'tools/list') result = { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] };
        if (message.method === 'tools/call') result = { content: [{ type: 'text', text: message.params.arguments.text }], isError: false };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No HTTP fixture port');
    const worker = new McpWorker([{ id: 'http-fixture', transport: 'http', url: `http://127.0.0.1:${address.port}`, timeoutMs: 3_000 }]);
    try {
      expect((await worker.discover('http-fixture')).map((tool) => tool.name)).toEqual(['echo']);
      const result = await worker.call('http-fixture', 'echo', { text: 'over-http' }) as { result: { content: Array<{ text: string }> } };
      expect(result.result.content[0].text).toBe('over-http');
      expect(sawSession).toBe(true);
      await expect(worker.call('http-fixture', 'echo', {})).rejects.toThrow('Missing text');
    } finally {
      await worker.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
