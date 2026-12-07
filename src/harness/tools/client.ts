/**
 * Connects an MCP client to a discovered server over Streamable HTTP.
 *
 * @module
 */
import './no-eval.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import type { McpServerInfo } from '../../types.js';
import { retryingMcpFetch, type McpRetryOptions } from './mcp-retry.js';

/**
 * The options every MCP client is built with.
 *
 * `jsonSchemaValidator` checks a tool's structured result against its output schema. The SDK's default is Ajv, which
 * compiles each schema into code with `new Function`: on a page whose Content Security Policy has no
 * `'unsafe-eval'`, `tools/list` threw and the harness fell back to the card's tool names, without output validation.
 * `@cfworker/json-schema` interprets the schema instead, so it runs under any `script-src`.
 */
export const MCP_CLIENT_OPTIONS = { capabilities: {}, jsonSchemaValidator: new CfWorkerJsonSchemaValidator() };

/** Open an initialized MCP session to `info.endpoint`. Pass `apiKey` only for
 * private tools. Public typed retrieval needs no credential. `retry` overrides the waits, for tests. */
export async function connectMcp(info: McpServerInfo, apiKey?: string, retry?: McpRetryOptions): Promise<Client> {
  const headers: Record<string, string> = {};
  if (apiKey && info.authHeaderName) headers[info.authHeaderName] = apiKey;

  const transport = new StreamableHTTPClientTransport(new URL(info.endpoint), {
    requestInit: { headers },
    // A request that failed in passing is sent again when that is safe (see ./mcp-retry.ts).
    fetch: retryingMcpFetch(undefined, retry),
  });

  const client = new Client({ name: 'nxisai-browser-agent', version: '1.0.0' }, MCP_CLIENT_OPTIONS);
  await client.connect(transport);
  return client;
}
