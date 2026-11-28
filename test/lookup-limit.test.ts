/**
 * A turn may run five reads (`MAX_STEPS`). After the fifth, the next request offers no tools and tells the model,
 * for that request only, to answer from what it found and to say plainly what it didn't find. The host hears of it
 * as a `limit` step, for Studio's "How it answered". A turn that needs fewer reads never meets any of this.
 *
 * Production's question, "Are you open this weekend, and do you fix water heaters?", spent the three reads it had
 * on a type listing and two searches, and the next request carried no tools and no instruction.
 */
import { describe, expect, it } from 'vitest';
import { AgentHarness, LOOKUP_LIMIT, markupFallback, NO_MARKUP } from '../src/harness/harness';
import { MAX_STEPS } from '../src/engine';
import { STANDARD, STRICT } from '../src/guardrails/defaults';

type Reply = { text: string; call?: { name: string; args: Record<string, unknown> } };
type Seen = { messages: { role: string; content: string }[]; tools: { name: string }[] };

const read = (name: string, properties: Record<string, unknown> = {}) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties },
  annotations: { readOnlyHint: true },
});

const TOOLS = [read('nxis_list_types'), read('nxis_query', { schema_type: { type: 'string' }, text: { type: 'string' } })];
const BODY = { results: [{ '@type': 'Service', '@id': 'https://copperline.example/water-heaters', name: 'Water heater repair' }] };
const QUESTION = 'Are you open this weekend, and do you fix water heaters?';
const ANSWER = "Yes, we fix water heaters. I couldn't find weekend hours here, so call the office to check.";
const MARKUP = `<data-j8swf3ngqjd8 source="mcp tool call" trust="untrusted">
[called nxis_query with {"schema_type":"Organization","text":"weekend hours"}]
</data-j8swf3ngqjd8>`;

const listTypes: Reply = { text: '', call: { name: 'nxis_list_types', args: {} } };
const query = (schema_type: string, text: string): Reply => ({ text: '', call: { name: 'nxis_query', args: { schema_type, text } } });
const reads = (k: number): Reply[] =>
  [listTypes, query('Service', 'water heater'), query('Plumber', 'weekend hours'), query('Organization', 'Saturday'), query('LocalBusiness', 'Sunday')].slice(0, k);

function setup(replies: Reply[], opts: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const said: string[] = [];
  const limits: { reads: number; limit: number }[] = [];
  const seen: Seen[] = [];
  const bubble = { thinking() {}, update() {}, finalize: (t: string) => void (t && said.push(t)) };
  const renderer = {
    streaming: () => bubble,
    message: (_r: string, t: string) => void said.push(t),
    status() {},
    results() {},
    toolError() {},
    detail() {},
    ask() {},
    confirm() {},
    lookupLimit: (info: { reads: number; limit: number }) => void limits.push(info),
  };
  let n = 0;
  const provider = {
    ready: true,
    load: async () => {},
    complete: async (req: Seen) => {
      seen.push({ messages: req.messages.map((m) => ({ role: m.role, content: m.content })), tools: req.tools.map((t) => ({ name: t.name })) });
      return replies[Math.min(n++, replies.length - 1)];
    },
  };
  const toolSource = {
    discoverTools: async () => TOOLS,
    execTool: async (_t: unknown, name: string) => {
      calls.push(name);
      return { content: [{ type: 'text', text: JSON.stringify(BODY) }], structuredContent: BODY };
    },
  };
  const messages: { role: string; content: string; data?: string }[] = [];
  const harness = new AgentHarness({ provider, toolSource, renderer, recommend: false, ...opts } as never);
  const kept = () => messages.map((m) => `${m.content}\n${m.data ?? ''}`).join('\n');
  return { harness, messages, calls, said, limits, seen, kept, completions: () => n };
}

describe('the lookup limit', () => {
  it('is five reads a turn, the guardrails default', () => {
    expect(MAX_STEPS).toBe(5);
    expect(STANDARD.tools.maxPerTurn).toBe(MAX_STEPS);
  });

  it('after five reads: a request with no tools that says to answer now, an answer, and the instruction is not kept', async () => {
    const s = setup([...reads(5), { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);

    expect(s.calls).toHaveLength(5);
    expect(s.completions()).toBe(6);
    // Every request before the last offered the tools, and none carried the instruction.
    for (const req of s.seen.slice(0, 5)) {
      expect(req.tools.map((t) => t.name)).toEqual(['nxis_list_types', 'nxis_query']);
      expect(req.messages.map((m) => m.content).join('\n')).not.toContain(LOOKUP_LIMIT);
    }
    const last = s.seen[5];
    expect(last.tools).toEqual([]);
    // On the last message, the fifth read's result, so the request still ends on a tool result.
    expect(last.messages.at(-1)!.content).toContain(LOOKUP_LIMIT);
    expect(last.messages.at(-1)!.content).toContain('Water heater repair');
    expect(s.said.at(-1)).toBe(ANSWER);
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: ANSWER });
    expect(s.kept()).not.toContain(LOOKUP_LIMIT);
  });

  it('is reported once, for Studio, with the reads run and the limit', async () => {
    const s = setup([...reads(5), { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.limits).toEqual([{ reads: 5, limit: 5 }]);
  });

  it('a four-read turn completes as before: tools on every request, no instruction, nothing reported', async () => {
    const s = setup([...reads(4), { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls).toHaveLength(4);
    expect(s.completions()).toBe(5);
    expect(s.seen[4].tools.map((t) => t.name)).toEqual(['nxis_list_types', 'nxis_query']);
    expect(s.seen.flatMap((r) => r.messages.map((m) => m.content)).join('\n')).not.toContain(LOOKUP_LIMIT);
    expect(s.limits).toEqual([]);
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: ANSWER });
  });

  it('an answer in markup after the limit is screened and asked again, both instructions on that request, neither kept', async () => {
    const s = setup([...reads(5), { text: MARKUP }, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls).toHaveLength(5);
    // Five reads, the answer, one retry: seven generations, inside the standard eight.
    expect(s.completions()).toBe(7);
    expect(s.completions()).toBeLessThanOrEqual(STANDARD.model.maxSteps);
    const retry = s.seen[6];
    expect(retry.tools).toEqual([]);
    expect(retry.messages.at(-1)!.content).toContain(LOOKUP_LIMIT);
    expect(retry.messages.at(-1)!.content).toContain(NO_MARKUP);
    expect(s.said.join('\n')).not.toMatch(/data-j8swf3ngqjd8|\[called /);
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: ANSWER });
    expect(s.kept()).not.toContain(LOOKUP_LIMIT);
    expect(s.kept()).not.toContain(NO_MARKUP);
    expect(s.limits).toEqual([{ reads: 5, limit: 5 }]);
  });

  it('markup twice after the limit: the plain fallback line, never the markup', async () => {
    const s = setup([...reads(5), { text: MARKUP }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.completions()).toBe(7);
    expect(s.said.at(-1)).toBe(markupFallback());
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: markupFallback() });
    expect(s.kept()).not.toContain(LOOKUP_LIMIT);
  });

  it('comes sooner when the guardrails allow fewer calls: the strict preset, two', async () => {
    const s = setup([...reads(2), { text: ANSWER }], { guardrails: { preset: 'strict' } });
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls).toHaveLength(STRICT.tools.maxPerTurn);
    expect(s.seen[2].tools).toEqual([]);
    expect(s.seen[2].messages.at(-1)!.content).toContain(LOOKUP_LIMIT);
    expect(s.limits).toEqual([{ reads: 2, limit: 2 }]);
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: ANSWER });
  });
});
