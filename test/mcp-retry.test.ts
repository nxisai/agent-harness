/**
 * The MCP client tries a request again when the site's server failed in passing, and only when sending it again is
 * safe: a read, a session's setup, or an `nxis_action` commit carrying its `idempotency_key`. See
 * src/harness/tools/mcp-retry.ts.
 *
 * The server is the SDK's own, answering Streamable HTTP requests through its web-standard transport, behind a
 * `fetch` stub that can fail a request first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectMcp } from '../src/harness/tools/client';
import { registerRemoteTools } from '../src/harness/tools/bridge';
import { MCP_RETRY_BUDGET_MS, noteReadOnly, retryingMcpFetch } from '../src/harness/tools/mcp-retry';
import { AgentHarness } from '../src/harness/harness';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const ENDPOINT = 'https://mcp.example.test/mcp';
const INFO = { endpoint: ENDPOINT, authRequired: false, publicTools: [], protocolVersions: [] } as never;
const TOOLS = [
  { name: 'nxis_query', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' as const } },
  { name: 'nxis_action', inputSchema: { type: 'object' as const } },
  { name: 'send_note', inputSchema: { type: 'object' as const } },
];

type Failure = number | 'network' | 'timeout' | 'tool-unavailable' | 'tool-error';

/** A stub MCP server. `fail[method or tool]` lists what its next requests of that kind get instead of an answer. */
function stub() {
  const fail: Record<string, Failure[]> = {};
  const bodies: Record<string, string[]> = {};
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    const msg = body ? JSON.parse(body) : {};
    const kind: string = msg.method === 'tools/call' ? msg.params.name : msg.method;
    if (kind) (bodies[kind] ??= []).push(body);
    const next = kind ? fail[kind]?.shift() : undefined;
    if (next === 'network') throw new TypeError('Failed to fetch');
    if (next === 'timeout') throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
    if (typeof next === 'number') return new Response('upstream', { status: next });
    const server = new Server({ name: 'stub', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (next === 'tool-unavailable') return { content: [{ type: 'text', text: '14 UNAVAILABLE: connection refused' }], isError: true };
      if (next === 'tool-error') return { content: [{ type: 'text', text: 'Bad filter' }], isError: true };
      return { content: [{ type: 'text', text: JSON.stringify({ results: [{ name: 'Open nine to five' }], called: req.params.name }) }] };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(new Request(String(url), init));
  });
  return { fail, bodies, fetchImpl };
}

const noWait = { sleep: async () => {} };
let s: ReturnType<typeof stub>;
beforeEach(() => {
  s = stub();
  vi.stubGlobal('fetch', s.fetchImpl);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The site's tools, registered as the page does, and a registry to run them from. */
async function bridged(retry = noWait) {
  const client = await connectMcp(INFO, undefined, retry);
  const registered = new Map<string, { execute: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }>();
  const mc = { registerTool: (t: any) => void registered.set(t.name, t), getTools: async () => [] };
  await registerRemoteTools(client, mc as never, INFO, { storage: null, accept: () => true });
  return { client, registered };
}

describe('a read', () => {
  it('fails twice with 503, then answers, and the turn succeeds', async () => {
    const { registered } = await bridged();
    s.fail.nxis_query = [503, 503];
    const said: string[] = [];
    const bubble = { thinking() {}, update() {}, finalize: (t: string) => t && said.push(t) };
    const renderer = { streaming: () => bubble, message: (_r: string, t: string) => said.push(t), status() {}, results() {}, toolError: (_t: unknown, m: string) => said.push(`error: ${m}`) };
    const replies = [{ text: '', call: { name: 'nxis_query', args: { text: 'hours' } } }, { text: 'They are open nine to five.' }];
    let n = 0;
    const provider = { name: 'p', local: false, ready: true, loading: false, complete: async () => replies[Math.min(n++, 1)] };
    const toolSource = {
      discoverTools: async () => [{ name: 'nxis_query', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
      execTool: (_t: unknown, name: string, args: Record<string, unknown>) => registered.get(name)!.execute(args),
    };
    const messages: any[] = [];
    await new AgentHarness({ provider, toolSource, renderer, recommend: false } as never).turn('When are you open?', messages);
    expect(s.bodies.nxis_query).toHaveLength(3);
    expect(said).toContain('They are open nine to five.');
    expect(said.some((t) => t.startsWith('error:'))).toBe(false);
    expect(JSON.stringify(messages)).toContain('Open nine to five');
    // One line a retry, in debug output only, without the arguments.
    const lines = (console.debug as any).mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toEqual(['[nxis] mcp nxis_query attempt 1 failed (503); retrying', '[nxis] mcp nxis_query attempt 2 failed (503); retrying']);
    expect(lines.join(' ')).not.toContain('hours');
  });

  it.each([
    ['a network error', ['network'] as Failure[]],
    ['a timeout', ['timeout'] as Failure[]],
    ['a 502 and a 504', [502, 504] as Failure[]],
    ['a tool error carrying UNAVAILABLE', ['tool-unavailable'] as Failure[]],
  ])('is sent again after %s', async (_n, failures) => {
    const { registered } = await bridged();
    s.fail.nxis_query = [...failures];
    const res = await registered.get('nxis_query')!.execute({ text: 'hours' });
    expect(res.isError).toBeFalsy();
    expect(s.bodies.nxis_query).toHaveLength(failures.length + 1);
  });

  it.each([
    ['a 400', [400] as Failure[]],
    ['a 500', [500] as Failure[]],
    ['a tool error', ['tool-error'] as Failure[]],
  ])('is not sent again after %s', async (_n, failures) => {
    const { registered } = await bridged();
    s.fail.nxis_query = [...failures];
    const res = await registered.get('nxis_query')!.execute({ text: 'hours' });
    expect(res.isError).toBe(true);
    expect(s.bodies.nxis_query).toHaveLength(1);
  });

  it('gives the existing error once the budget runs out', async () => {
    const { registered } = await bridged();
    s.fail.nxis_query = [503, 503, 503, 503, 503];
    const res = await registered.get('nxis_query')!.execute({ text: 'hours' });
    // As without retries: the bridge's tool error for the HTTP failure.
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Error POSTing to endpoint/);
    // The first try and three retries (about 1, 2 and 4 s).
    expect(s.bodies.nxis_query).toHaveLength(4);
  });

  it('sets the session up again when initialize and tools/list fail in passing', async () => {
    s.fail.initialize = [503];
    s.fail['tools/list'] = ['network'];
    const { registered } = await bridged();
    expect(registered.has('nxis_query')).toBe(true);
    expect(s.bodies.initialize).toHaveLength(2);
    expect(s.bodies['tools/list']).toHaveLength(2);
  });
});

describe('a commit', () => {
  it('with an idempotency_key: sent again byte for byte, so the key is the same', async () => {
    const { client } = await bridged();
    s.fail.nxis_action = [503, 'network', 'timeout'];
    const res: any = await client.callTool({ name: 'nxis_action', arguments: { action: 'https://example.test/#book', idempotency_key: 'k-123', values: { day: 'Thursday' } } });
    expect(res.isError).toBeFalsy();
    const sent = s.bodies.nxis_action;
    expect(sent).toHaveLength(4);
    expect(new Set(sent).size).toBe(1);
    expect(JSON.parse(sent[3]).params.arguments.idempotency_key).toBe('k-123');
  });

  it('without one: only a gateway status is retried, never a network error, a timeout or UNAVAILABLE', async () => {
    const { client } = await bridged();
    s.fail.nxis_action = [503];
    await client.callTool({ name: 'nxis_action', arguments: { action: 'x' } });
    expect(s.bodies.nxis_action).toHaveLength(2);

    for (const f of ['network', 'timeout'] as Failure[]) {
      s.bodies.nxis_action = [];
      s.fail.nxis_action = [f];
      await expect(client.callTool({ name: 'nxis_action', arguments: { action: 'x' } })).rejects.toBeTruthy();
      expect(s.bodies.nxis_action).toHaveLength(1);
    }
    s.bodies.nxis_action = [];
    s.fail.nxis_action = ['tool-unavailable'];
    const res: any = await client.callTool({ name: 'nxis_action', arguments: { action: 'x' } });
    expect(res.isError).toBe(true);
    expect(s.bodies.nxis_action).toHaveLength(1);
  });

  it('a tool whose effect is unknown is treated the same way', async () => {
    const { client } = await bridged();
    s.fail.send_note = ['network'];
    await expect(client.callTool({ name: 'send_note', arguments: { text: 'hi' } })).rejects.toBeTruthy();
    expect(s.bodies.send_note).toHaveLength(1);
  });
});

describe('retryingMcpFetch', () => {
  const call = (name: string, args: Record<string, unknown> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });

  it('waits about 1, 2 and 4 s, jittered, and takes no wait that would pass the budget', async () => {
    const waits: number[] = [];
    let t = 0;
    const base = vi.fn(async () => new Response('', { status: 503 }));
    noteReadOnly('https://a.example/mcp', 'read');
    const f = retryingMcpFetch(base, { sleep: async (ms) => void ((t += ms), waits.push(ms)), now: () => t, random: () => 0.5 });
    const res = await f('https://a.example/mcp', call('read'));
    expect(res.status).toBe(503);
    expect(waits).toEqual([1000, 2000, 4000]);

    waits.length = 0;
    t = 0;
    const tight = retryingMcpFetch(base, { sleep: async (ms) => void ((t += ms), waits.push(ms)), now: () => t, random: () => 0.5, budgetMs: 2500 });
    await tight('https://a.example/mcp', call('read'));
    expect(waits).toEqual([1000]);
    expect(MCP_RETRY_BUDGET_MS).toBe(30_000);
  });

  it("stops at the caller's abort", async () => {
    const stop = new AbortController();
    const base = vi.fn(async () => {
      stop.abort();
      return new Response('', { status: 503 });
    });
    noteReadOnly('https://b.example/mcp', 'read');
    const f = retryingMcpFetch(base);
    await expect(f('https://b.example/mcp', { ...call('read'), signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('matches UNAVAILABLE as the status word only, in JSON-RPC errors and in server-sent events', async () => {
    noteReadOnly('https://c.example/mcp', 'read');
    const answers = [
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'rpc error: code = Unavailable desc = UNAVAILABLE' } }), { headers: { 'content-type': 'application/json' } }),
      new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'UNAVAILABLE: upstream' }] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }),
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'service_unavailable' }] } }), { headers: { 'content-type': 'application/json' } }),
    ];
    const base = vi.fn(async () => answers.shift()!);
    const res = await retryingMcpFetch(base, noWait)('https://c.example/mcp', call('read'));
    expect(base).toHaveBeenCalledTimes(3);
    // The last answer comes back as it was.
    expect(await res.json()).toMatchObject({ result: { content: [{ text: 'service_unavailable' }] } });
  });
});
