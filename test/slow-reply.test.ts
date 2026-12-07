// @vitest-environment happy-dom
/**
 * A slow or failed first reply.
 *
 * The thinking bubble is up the moment a message is sent, before the guardrails, the tools or the model answer.
 * A long wait gets calm words in it (WAIT_NOTES). A completion that fails in passing (a timeout, a network error,
 * a 502, 503 or 504) before anything came back is asked once more, quietly: the visitor sees the bubble, not an
 * error. A second failure is reported as before, with Send again under the message. A reply that had started
 * streaming is never asked again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAIT_NOTES } from '../src/ui/agent';
import { RETRY_DELAY_MS } from '../src/providers/transient';
import type { Completion, CompletionRequest } from '../src/providers/types';
import type { ModelContextToolInfo } from '../src/types';

const lookup: ModelContextToolInfo = {
  name: 'lookup',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
};

const failure = (status: number) => Object.assign(new Error(`Agent endpoint /api/agent returned ${status}`), { status });
const timeout = () => Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });

/** A remote provider whose completions are scripted, one function per call. */
function provider(...steps: ((req: CompletionRequest) => Promise<Completion> | Completion)[]) {
  const complete = vi.fn(async (req: CompletionRequest) => {
    const step = steps[Math.min(complete.mock.calls.length - 1, steps.length - 1)];
    return step(req);
  });
  return { name: 'Remote', local: false, ready: true, loading: false, complete };
}

/** Never answers until the turn is stopped. */
const hang = (req: CompletionRequest) =>
  new Promise<Completion>((_r, reject) =>
    req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }),
  );

function mount(p: ReturnType<typeof provider>): any {
  const el = document.createElement('nxis-agent') as any;
  el.setAttribute('preload', 'none');
  el.setAttribute('discover', 'false');
  document.body.append(el);
  el.modelProvider = p;
  el.toolSource = { discoverTools: async () => [lookup], modelContext: () => null, execTool: async () => ({ content: [] }) };
  el._harness = el._singleHarness();
  el._connect = Promise.resolve();
  el.open();
  return el;
}

const send = (el: any, text = 'What are your hours?'): Promise<void> => {
  el._els.input.value = text;
  return el._onSend();
};
const thread = (el: any): HTMLElement => el.shadowRoot.querySelector('.thread');
const bubble = (el: any): HTMLElement | null => thread(el).querySelector('.msg.thinking');
const note = (el: any): string => bubble(el)?.querySelector('.think-note')?.textContent ?? '';
const said = (el: any): string[] => [...thread(el).querySelectorAll('.msg')].map((m) => m.textContent ?? '');
const ERROR = /couldn't answer that just now/;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('the thinking bubble', () => {
  it('is up at time 0, in a polite live region, before anything has answered', () => {
    const p = provider(hang);
    const el = mount(p);
    void send(el);
    // Synchronously after the send: no timer has run, and the model has not been asked.
    const b = bubble(el);
    expect(b).not.toBeNull();
    expect(b!.getAttribute('aria-live')).toBe('polite');
    expect(p.complete).not.toHaveBeenCalled();
    // Below the visitor's message, and the only bubble.
    expect(thread(el).querySelectorAll('.msg.thinking')).toHaveLength(1);
    el._stopTurn();
  });

  it('is the bubble the turn uses, and gives way to the answer', async () => {
    const el = mount(provider(() => ({ text: 'Nine to five.' })));
    await send(el);
    expect(bubble(el)).toBeNull();
    expect(thread(el).textContent).toContain('Nine to five.');
    expect(thread(el).textContent).not.toMatch(/Still working/);
  });
});

describe('words for a long wait', () => {
  it('says "Still working on it…" at 4 s and "taking a little longer" at 12 s', async () => {
    expect(WAIT_NOTES.map((n) => n.afterMs)).toEqual([4_000, 12_000]);
    const el = mount(provider(hang));
    void send(el);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(note(el)).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    expect(note(el)).toBe('Still working on it…');
    await vi.advanceTimersByTimeAsync(7_999);
    expect(note(el)).toBe('Still working on it…');
    await vi.advanceTimersByTimeAsync(1);
    expect(note(el)).toBe('This is taking a little longer than usual…');
    // Inside the bubble's live region, so a screen reader hears it.
    expect(bubble(el)!.getAttribute('aria-live')).toBe('polite');
    el._stopTurn();
  });

  it('never names servers, starting up, or anything else behind the answer', () => {
    for (const { text } of WAIT_NOTES) {
      expect(text).not.toMatch(/server|start|wak|idle|cold|scal|instance|boot|load|backend|service|warm/i);
    }
  });

  it('stops once the answer begins', async () => {
    let finish!: (c: Completion) => void;
    const el = mount(
      provider(
        (req) =>
          new Promise<Completion>((r) => {
            finish = r;
            setTimeout(() => req.onToken?.('Nine'), 2_000);
          }),
      ),
    );
    void send(el);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bubble(el)).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(thread(el).textContent).not.toMatch(/Still working|little longer/);
    finish({ text: 'Nine to five.' });
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe('one quiet retry', () => {
  it.each([
    ['a 503', () => failure(503)],
    ['a timeout', timeout],
  ])('asks once more after %s, and the answer shows with no error', async (_name, fail) => {
    const p = provider(
      () => {
        throw fail();
      },
      () => ({ text: 'Nine to five.' }),
    );
    const el = mount(p);
    const sent = send(el);
    await vi.advanceTimersByTimeAsync(0);
    expect(p.complete).toHaveBeenCalledTimes(1);
    // Waiting for the second try: still the bubble, never an error.
    expect(bubble(el)).not.toBeNull();
    expect(thread(el).textContent).not.toMatch(ERROR);
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await sent;
    expect(p.complete).toHaveBeenCalledTimes(2);
    expect(thread(el).textContent).toContain('Nine to five.');
    expect(thread(el).textContent).not.toMatch(ERROR);
    expect(el.shadowRoot.querySelector('.status')?.textContent ?? '').not.toMatch(/503|timed out/);
  });

  it('shows the error, with Send again, when the second try fails too', async () => {
    const p = provider(() => {
      throw failure(503);
    });
    const el = mount(p);
    const sent = send(el);
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await sent;
    expect(p.complete).toHaveBeenCalledTimes(2);
    expect(bubble(el)).toBeNull();
    const text = thread(el).textContent ?? '';
    expect(text).toMatch(ERROR);
    // Nothing internal: no status, no endpoint.
    expect(said(el).find((t) => ERROR.test(t))).not.toMatch(/503|endpoint|api\/agent/);
    // The existing retry: Send again, under the visitor's message.
    expect(thread(el).querySelector('[data-act="resend"]')).not.toBeNull();
  });

  it('never asks again once part of the answer has shown', async () => {
    const p = provider(
      (req) => {
        req.onToken?.('We open at');
        throw failure(503);
      },
      () => ({ text: 'Nine to five.' }),
    );
    const el = mount(p);
    const sent = send(el);
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
    await sent;
    expect(p.complete).toHaveBeenCalledTimes(1);
    expect(thread(el).textContent).not.toContain('Nine to five.');
    expect(thread(el).textContent).toMatch(ERROR);
  });

  it('does not retry a failure that will not pass (a 500, a 400)', async () => {
    for (const status of [500, 400]) {
      const p = provider(() => {
        throw failure(status);
      });
      const el = mount(p);
      const sent = send(el);
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
      await sent;
      expect(p.complete).toHaveBeenCalledTimes(1);
      el.remove();
    }
  });
});
