/**
 * A `fetch` for the MCP client that tries a request again when it failed in passing.
 *
 * A site's MCP server can fail for a moment and then answer: a gateway gives up (502, 503 or 504), the request is
 * dropped or times out, or a service behind the server reports gRPC `UNAVAILABLE`. Without this the tool call fails,
 * the model says it couldn't look that up, and the visitor has to ask again. The turn's thinking bubble, with its
 * words for a long wait, stays up through the retries.
 *
 * What may be sent again depends on what the request does:
 *
 * - `initialize`, `tools/list`, `ping` and notifications, and a `tools/call` of a read-only tool: on any of the
 *   failures above.
 * - An `nxis_action` call that carries an `idempotency_key`: the same, because the server runs a key once. The
 *   body is sent again byte for byte, so the key is the same key.
 * - Any other call, whose effect can't be told: only on a 502, 503 or 504, where the gateway answered for a server
 *   that didn't. A network error or a timeout may have reached the server, and a tool error came from it, so neither
 *   is retried.
 *
 * Never retried: a 4xx, a 500, any other tool error, and the caller's own abort. The waits are about 1, 2 and 4 s,
 * jittered, within a 30 s budget for the request. When it runs out, the last response is returned unchanged (or the
 * last error thrown), so the client reports the failure as it did before.
 *
 * @module
 */

/** The waits before each retry, before jitter. */
export const MCP_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];
/** The most time a request and its retries may take, waits included. */
export const MCP_RETRY_BUDGET_MS = 30_000;
/** How far a wait may move either way, so clients that failed together don't retry together. */
const JITTER = 0.25;

const GATEWAY = new Set([502, 503, 504]);
/** gRPC's status word, on its own: `service_unavailable` or "unavailable" in prose doesn't count. */
const UNAVAILABLE = /(?:^|[^A-Za-z0-9_])UNAVAILABLE(?![A-Za-z0-9_])/;
/** What `fetch` rejects with when the request got no answer, across browsers and Node. */
const NETWORK = /failed to fetch|fetch failed|networkerror|network error|load failed|network request failed/i;
/** Methods that only read or set up the session. */
const SAFE_METHODS = new Set(['initialize', 'tools/list', 'ping']);
/** The server-side write tool whose calls are idempotent by their key. */
const ACTION_TOOL = 'nxis_action';

type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** Each endpoint's read-only tools, as the bridge registered them. */
const readOnlyByEndpoint = new Map<string, Set<string>>();

const endpointKey = (url: string | URL): string => {
  try {
    const u = new URL(String(url));
    return u.origin + u.pathname;
  } catch {
    return String(url);
  }
};

/**
 * Record that `name`, on the server at `endpoint`, only reads: its calls may be retried on any passing failure.
 *
 * @param endpoint - The server's MCP endpoint.
 * @param name - The tool's name.
 */
export function noteReadOnly(endpoint: string, name: string): void {
  const key = endpointKey(endpoint);
  let names = readOnlyByEndpoint.get(key);
  if (!names) readOnlyByEndpoint.set(key, (names = new Set()));
  names.add(name);
}

/** How freely a request may be sent again. */
type Policy = 'safe' | 'gateway' | 'never';

/** What the request does, from its JSON-RPC body. */
function policyOf(url: string | URL, init?: RequestInit): { policy: Policy; label: string } {
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST' || typeof init?.body !== 'string') return { policy: 'never', label: '' };
  let msg: { method?: unknown; params?: { name?: unknown; arguments?: Record<string, unknown> } };
  try {
    msg = JSON.parse(init.body);
  } catch {
    return { policy: 'never', label: '' };
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') return { policy: 'never', label: '' };
  const method = msg.method;
  if (SAFE_METHODS.has(method) || method.startsWith('notifications/')) return { policy: 'safe', label: method };
  if (method !== 'tools/call') return { policy: 'gateway', label: method };
  const name = typeof msg.params?.name === 'string' ? msg.params.name : '';
  if (readOnlyByEndpoint.get(endpointKey(url))?.has(name)) return { policy: 'safe', label: name };
  const key = msg.params?.arguments?.idempotency_key;
  if (name === ACTION_TOOL && typeof key === 'string' && key.trim()) return { policy: 'safe', label: name };
  return { policy: 'gateway', label: name };
}

/** Whether a JSON-RPC message is an error, or a tool result marked as one, carrying gRPC `UNAVAILABLE`. */
function unavailable(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const m = message as { error?: { message?: unknown; data?: unknown }; result?: { isError?: unknown; content?: unknown } };
  if (m.error) return UNAVAILABLE.test(`${m.error.message ?? ''} ${JSON.stringify(m.error.data ?? '')}`);
  if (m.result?.isError === true) {
    const content = Array.isArray(m.result.content) ? m.result.content : [];
    return content.some((c) => typeof (c as { text?: unknown })?.text === 'string' && UNAVAILABLE.test((c as { text: string }).text));
  }
  return false;
}

/** The JSON-RPC messages in a body, as JSON or as server-sent events. */
function messagesIn(body: string, type: string): unknown[] {
  const parse = (s: string): unknown[] => {
    try {
      const v = JSON.parse(s);
      return Array.isArray(v) ? v : [v];
    } catch {
      return [];
    }
  };
  if (type.includes('text/event-stream')) {
    const out: unknown[] = [];
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) out.push(...parse(data));
    }
    return out;
  }
  return type.includes('json') ? parse(body) : [];
}

const aborted = (): Error => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });

const defaultSleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const onAbort = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Overrides, so the waits can be tested without spending them. */
export interface McpRetryOptions {
  /** The waits before each retry, before jitter. */
  delays?: readonly number[];
  /** The most time a request and its retries may take. */
  budgetMs?: number;
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  now?: () => number;
  /** A number in [0, 1) for the jitter. */
  random?: () => number;
}

/**
 * Wrap `base` so an MCP request is tried again when it failed in passing and may safely be sent again.
 *
 * @param base - The `fetch` to send with. Defaults to the global one, read at each call.
 * @param opts - The waits and the budget, for tests.
 */
export function retryingMcpFetch(base?: FetchLike, opts: McpRetryOptions = {}): FetchLike {
  const send: FetchLike = base ?? ((url, init) => fetch(url, init));
  const delays = opts.delays ?? MCP_RETRY_DELAYS_MS;
  const budget = opts.budgetMs ?? MCP_RETRY_BUDGET_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;

  return async (url, init) => {
    const { policy, label } = policyOf(url, init);
    if (policy === 'never') return send(url, init);
    const started = now();
    const signal = init?.signal;

    for (let attempt = 0; ; attempt++) {
      let response: Response | null = null;
      let error: unknown = null;
      let why = '';
      try {
        // The same init each time: the same body, byte for byte.
        response = await send(url, init);
      } catch (err) {
        if (signal?.aborted || (err as { name?: unknown })?.name === 'AbortError') throw err;
        error = err;
      }

      if (response) {
        if (GATEWAY.has(response.status)) why = String(response.status);
        else if (response.ok && policy === 'safe') {
          const type = response.headers.get('content-type') ?? '';
          if (type.includes('json') || type.includes('text/event-stream')) {
            // Read in full, then handed on as it came: a request's own stream ends with its answer.
            const body = await response.text();
            const same = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
            if (messagesIn(body, type).some(unavailable)) {
              why = 'UNAVAILABLE';
              response = same;
            } else return same;
          }
        }
        if (!why) return response;
      } else {
        const name = (error as { name?: unknown })?.name;
        if (name === 'TimeoutError') why = 'timeout';
        else if (error instanceof TypeError && NETWORK.test(error.message)) why = 'network';
        // Either may have reached the server: only a request that is safe to repeat is sent again.
        if (!why || policy !== 'safe') throw error;
      }

      const step = delays[attempt];
      const wait = step === undefined ? undefined : Math.round(step * (1 - JITTER + 2 * JITTER * random()));
      if (wait === undefined || now() - started + wait > budget) {
        if (response) return response;
        throw error;
      }
      // The failed answer is not read: let its connection go.
      if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {});
      // Debug output only, and never the arguments or the answer.
      console.debug(`[nxis] mcp ${label} attempt ${attempt + 1} failed (${why}); retrying`);
      await sleep(wait, signal);
    }
  };
}
