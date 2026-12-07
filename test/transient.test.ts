/**
 * Which completion failures get one quiet second try, and the proxy provider's part in it. The element's side,
 * what the visitor sees, is ./slow-reply.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentHarness, createProxyProvider } from '../src/index';
import { isTransient, RETRY_DELAY_MS, retryingProvider } from '../src/providers/transient';
import type { Completion, CompletionRequest, ModelProvider } from '../src/providers/types';

afterEach(() => {
  vi.useRealTimers();
});

const req = (extra: Partial<CompletionRequest> = {}): CompletionRequest => ({ messages: [{ role: 'user', content: 'hi' }], tools: [], ...extra });

describe('isTransient', () => {
  it.each([
    ['a 502', { status: 502 }],
    ['a 503', { status: 503 }],
    ['a 504', { status: 504 }],
    ['a timeout', Object.assign(new Error('timed out'), { name: 'TimeoutError' })],
    ['a network failure', new TypeError('Failed to fetch')],
    ['a network failure (Safari)', new TypeError('Load failed')],
    ['one a provider marks', Object.assign(new Error('x'), { transient: true })],
  ])('is true for %s', (_n, err) => expect(isTransient(err)).toBe(true));

  it.each([
    ['a stop', Object.assign(new Error('aborted'), { name: 'AbortError' })],
    ['a 500', { status: 500 }],
    ['a 429', { status: 429 }],
    ['a 400', { status: 400 }],
    ['a bug', new TypeError("Cannot read properties of undefined (reading 'text')")],
    ['nothing', undefined],
  ])('is false for %s', (_n, err) => expect(isTransient(err)).toBe(false));
});

function scripted(...steps: ((r: CompletionRequest) => Completion | Promise<Completion>)[]): ModelProvider & { complete: ReturnType<typeof vi.fn> } {
  const complete = vi.fn(async (r: CompletionRequest) => steps[Math.min(complete.mock.calls.length - 1, steps.length - 1)](r));
  return { name: 's', local: false, ready: true, loading: false, complete } as never;
}

describe('retryingProvider', () => {
  it('asks once more after a 503, and returns the second answer', async () => {
    const p = scripted(
      () => {
        throw { status: 503 };
      },
      () => ({ text: 'ok' }),
    );
    await expect(retryingProvider(p, 0).complete(req())).resolves.toEqual({ text: 'ok' });
    expect(p.complete).toHaveBeenCalledTimes(2);
  });

  it('reports the second failure', async () => {
    const p = scripted(() => {
      throw Object.assign(new Error('second'), { status: 504 });
    });
    await expect(retryingProvider(p, 0).complete(req())).rejects.toThrow('second');
    expect(p.complete).toHaveBeenCalledTimes(2);
  });

  it('never retries once text has streamed', async () => {
    const p = scripted((r) => {
      r.onToken?.('Part of an');
      throw { status: 503 };
    });
    const shown: string[] = [];
    await expect(retryingProvider(p, 0).complete(req({ onToken: (t) => shown.push(t) }))).rejects.toEqual({ status: 503 });
    expect(p.complete).toHaveBeenCalledTimes(1);
    expect(shown).toEqual(['Part of an']);
  });

  it('does not retry a stopped turn, and a stop during the wait ends it as a stop', async () => {
    vi.useFakeTimers();
    const p = scripted(() => {
      throw { status: 503 };
    });
    const stop = new AbortController();
    const asked = retryingProvider(p, 1000).complete(req({ signal: stop.signal }));
    const settled = expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10);
    stop.abort();
    await settled;
    expect(p.complete).toHaveBeenCalledTimes(1);
  });

  it('reads the provider through, so ready and loading stay live', () => {
    const p = scripted(() => ({ text: '' }));
    const r = retryingProvider(p);
    (p as { ready: boolean }).ready = false;
    expect(r.ready).toBe(false);
    expect(r.name).toBe('s');
  });
});

describe('through the harness and the proxy provider', () => {
  const tool = { name: 'lookup', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: {} } };
  const renderer = (said: string[]) =>
    ({
      streaming: () => ({ thinking() {}, update() {}, finalize: (t: string) => void (t && said.push(t)) }),
      message: (_r: string, t: string) => void said.push(t),
      status() {},
      results() {},
      detail() {},
      toolError() {},
      dismissPrompt() {},
    }) as never;

  it('a 503 from the endpoint, then an answer: the turn answers, and nothing was thrown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 'Nine to five.' }), { status: 200 }));
    const said: string[] = [];
    const harness = new AgentHarness({
      provider: createProxyProvider({ endpoint: '/api/agent', fetchImpl }),
      renderer: renderer(said),
      toolSource: { discoverTools: async () => [tool] } as never,
    });
    const turn = harness.turn('What are your hours?', []);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await expect(turn).resolves.toEqual({ decision: 'none' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(said).toEqual(['Nine to five.']);
  });

  it('the proxy provider says which status failed', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('', { status: 502, statusText: 'Bad Gateway' }));
    const p = createProxyProvider({ endpoint: '/api/agent', fetchImpl });
    await expect(p.complete(req())).rejects.toMatchObject({ status: 502 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
