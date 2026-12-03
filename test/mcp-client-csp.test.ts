/**
 * The MCP client works on a page whose Content Security Policy has no `'unsafe-eval'`.
 *
 * The SDK's default validator, Ajv, compiles each tool's output schema with `new Function`, so on such a page
 * `tools/list` threw and the harness fell back to the card's tool names. `connectMcp` passes the eval-free
 * `@cfworker/json-schema` validator instead.
 *
 * Covered, with code generation from strings refused as a strict CSP refuses it (the global `Function` throws an
 * `EvalError` while the client runs): `tools/list` succeeds; a result that matches its output schema comes back; one
 * that doesn't is still rejected; and, as a control, a client built with the SDK's default validator fails the same
 * `tools/list`, so the stand-in for the CSP is real.
 *
 * The server is the SDK's own low-level `Server`, reached through an in-memory transport in place of Streamable HTTP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// First, as the harness's entries import it: the SDK's zod schemas are built without zod's eval probe.
import { connectMcp } from '../src/harness/tools/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const link = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  // connectMcp builds one per session; the test hands it the client side of an in-memory pair.
  StreamableHTTPClientTransport: class {
    constructor() {
      return link.client;
    }
  },
}));

const INFO = { endpoint: 'https://mcp.example.test/mcp', authRequired: false, publicTools: [], protocolVersions: [] };

const OUTPUT = {
  type: 'object',
  properties: { total: { type: 'number' }, names: { type: 'array', items: { type: 'string' } } },
  required: ['total', 'names'],
};
/** What each tool answers: `count_wrong` declares the same schema, then sends a string where a number belongs. */
const ANSWERS: Record<string, Record<string, unknown>> = {
  count_things: { total: 2, names: ['a', 'b'] },
  count_wrong: { total: 'two', names: ['a', 'b'] },
};

/** The SDK's low-level server, which sends what it is given: McpServer would check its own results first. */
function stubServer(): Server {
  const server = new Server({ name: 'stub', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.keys(ANSWERS).map((name) => ({ name, inputSchema: { type: 'object' as const }, outputSchema: OUTPUT })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const out = ANSWERS[req.params.name];
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  });
  return server;
}

/** `new Function` and `Function(...)` refused, as under `script-src` without `'unsafe-eval'`. */
const RealFunction = globalThis.Function;
function refuseEval(): void {
  const blocked = function () {
    throw new EvalError("Evaluating a string as JavaScript violates the page's Content Security Policy");
  } as unknown as FunctionConstructor;
  (blocked as { prototype: unknown }).prototype = RealFunction.prototype;
  globalThis.Function = blocked;
}

let server: Server;
beforeEach(async () => {
  server = stubServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  link.client = clientSide;
  await server.connect(serverSide);
});
afterEach(async () => {
  globalThis.Function = RealFunction;
  await server.close();
});

describe('connectMcp under a strict Content Security Policy', () => {
  it('lists tools with their output schemas, with no eval', async () => {
    refuseEval();
    const client = await connectMcp(INFO);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['count_things', 'count_wrong']);
    expect(tools[0].outputSchema).toBeTruthy();
  });

  it('returns a result that matches its output schema', async () => {
    refuseEval();
    const client = await connectMcp(INFO);
    await client.listTools();
    const res = await client.callTool({ name: 'count_things', arguments: {} });
    expect(res.structuredContent).toEqual({ total: 2, names: ['a', 'b'] });
  });

  it("still rejects a result that doesn't match its output schema", async () => {
    refuseEval();
    const client = await connectMcp(INFO);
    await client.listTools();
    await expect(client.callTool({ name: 'count_wrong', arguments: {} })).rejects.toThrow(/does not match the tool's output schema/);
  });

  it("control: the SDK's default validator (Ajv) can't list the same tools without eval", async () => {
    const client = new Client({ name: 'control', version: '1.0.0' }, { capabilities: {} });
    await client.connect(link.client as InMemoryTransport);
    refuseEval();
    await expect(client.listTools()).rejects.toThrow(/Content Security Policy/);
  });
});
