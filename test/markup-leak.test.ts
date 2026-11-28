/**
 * A visitor never reads the transcript's own markup. The guardrails pass untrusted text to the model inside
 * `<data-BOUNDARY …>` blocks, and earlier calls are written `[called name with {…}]`; on a long turn a model can copy
 * both and write its next call as text inside a data block. That reply reached a visitor as the answer.
 *
 * Now a call in a copied data block is run as the call it was meant to be, when it names a tool this turn declared
 * and its arguments are JSON. Any other reply holding the markup is asked for once more, in plain words, and then
 * stood in for with one plain line. Prose that only mentions the notation is shown as it is.
 */
import { describe, expect, it } from 'vitest';
import { AgentHarness, leaksMarkup, LOOKUP_LIMIT, markupFallback, NO_MARKUP, readTranscribedCall } from '../src/harness/harness';

type Reply = { text: string; call?: { name: string; args: Record<string, unknown> } };
type Seen = { messages: { role: string; content: string }[]; tools: { name: string }[] };

/** The reply production showed a visitor on "Are you open this weekend, and do you fix water heaters?" (0.17.0). */
const PRODUCTION_REPLY = `<data-j8swf3ngqjd8 source="mcp tool call" trust="untrusted">
[called nxis_query with {"schema_type":"Organization","text":"Copperline office hours weekend Saturday Sunday","limit":5}]
</data-j8swf3ngqjd8>`;

const read = (name: string, properties: Record<string, unknown> = {}) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties },
  annotations: { readOnlyHint: true },
});

const TOOLS = [
  read('nxis_list_types'),
  read('nxis_query', { schema_type: { type: 'string' }, text: { type: 'string' }, limit: { type: 'number' } }),
];

const RESULTS: Record<string, unknown> = {
  nxis_list_types: { types: [{ type: 'Service', count: 10 }, { type: 'Plumber', count: 5 }, { type: 'Organization', count: 1 }] },
  nxis_query: { results: [{ '@type': 'Service', '@id': 'https://copperline.example/water-heaters', name: 'Water heater repair' }] },
};

const ANSWER = "Yes, we fix water heaters, and we're open Saturday from 8 to 4.";

function setup(replies: Reply[] | ((n: number, req: Seen) => Reply), opts: Record<string, unknown> = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const traced: { name: string; args: unknown }[] = [];
  const said: string[] = [];
  const streamed: string[] = [];
  const seen: Seen[] = [];
  const bubble = { thinking() {}, update: (t: string) => void streamed.push(t), finalize: (t: string) => void (t && said.push(t)) };
  const renderer = {
    streaming: () => bubble,
    message: (_r: string, t: string) => void said.push(t),
    status() {},
    results() {},
    toolError() {},
    detail() {},
    ask() {},
    confirm() {},
    trace: ({ tool, args }: { tool: { name: string }; args: unknown }) => void traced.push({ name: tool.name, args }),
  };
  let n = 0;
  const provider = {
    ready: true,
    load: async () => {},
    complete: async (req: Seen & { onToken?: (t: string) => void }) => {
      seen.push({ messages: req.messages.map((m) => ({ role: m.role, content: m.content })), tools: req.tools.map((t) => ({ name: t.name })) });
      const i = n++;
      const reply = typeof replies === 'function' ? replies(i, seen[i]) : replies[Math.min(i, replies.length - 1)];
      // Streamed as a local model would, the text so far on every token.
      if (reply.text) for (let k = 1; k <= reply.text.length; k += 8) req.onToken?.(reply.text.slice(0, k));
      return reply;
    },
  };
  const toolSource = {
    discoverTools: async () => TOOLS,
    execTool: async (_t: unknown, name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      const body = RESULTS[name] ?? { ok: true };
      return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
    },
  };
  const messages: { role: string; content: string; data?: string }[] = [];
  const harness = new AgentHarness({ provider, toolSource, renderer, recommend: false, ...opts } as never);
  const shown = () => [...said, ...streamed];
  const kept = () => messages.map((m) => `${m.content}\n${m.data ?? ''}`);
  return { harness, messages, calls, traced, said, streamed, seen, shown, kept, completions: () => n };
}

const listTypes: Reply = { text: '', call: { name: 'nxis_list_types', args: {} } };
const query = (schema_type: string, text: string): Reply => ({ text: '', call: { name: 'nxis_query', args: { schema_type, text } } });
const FIRST_STEPS = [listTypes, query('Service', 'water heater'), query('Plumber', 'Copperline hours opening hours weekend')];
/** Production's three reads and two more: every read a turn may run (`MAX_STEPS`, 5). */
const ALL_READS = [...FIRST_STEPS, query('Plumber', 'Saturday Sunday'), query('LocalBusiness', 'weekend hours')];
const QUESTION = 'Are you open this weekend, and do you fix water heaters?';

/** Nothing the visitor saw, streamed or final, and nothing kept, holds a data tag or a written-out call line. */
function neverShown(s: ReturnType<typeof setup>) {
  for (const t of s.shown()) {
    expect(t).not.toMatch(/<\/?data[-_]/i);
    expect(t).not.toMatch(/^\s*\[called /m);
  }
  for (const m of s.messages.filter((m) => m.role === 'assistant')) expect(m.content).not.toMatch(/<\/?data[-_]/i);
}

describe('the production reply, replayed', () => {
  it('after every read the turn may run: no tool is left to run; never shown, and the plain answer is', async () => {
    const s = setup([...ALL_READS, { text: PRODUCTION_REPLY }, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);

    // The turn's five reads were spent, so the sixth request offered no tools and said so: the model wrote its call
    // as text anyway.
    expect(s.seen[5].tools).toEqual([]);
    expect(s.seen[5].messages.at(-1)!.content).toContain(LOOKUP_LIMIT);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types', 'nxis_query', 'nxis_query', 'nxis_query', 'nxis_query']);
    // Asked once more, with no tools, to answer from what it has and never to write the markup. The lookup limit's
    // instruction stays on that request too.
    expect(s.completions()).toBe(7);
    expect(s.seen[6].tools).toEqual([]);
    expect(s.seen[6].messages.at(-1)!.content).toContain(NO_MARKUP);
    expect(s.seen[6].messages.at(-1)!.content).toContain(LOOKUP_LIMIT);
    expect(s.said.at(-1)).toBe(ANSWER);
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: ANSWER });
    expect(s.kept().join('\n')).not.toContain(NO_MARKUP);
    expect(s.kept().join('\n')).not.toContain(LOOKUP_LIMIT);
    neverShown(s);
  });

  it('after every read, with markup again on the second try: the plain fallback line', async () => {
    const s = setup([...ALL_READS, { text: PRODUCTION_REPLY }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.completions()).toBe(7);
    expect(s.kept().join('\n')).not.toContain(LOOKUP_LIMIT);
    expect(s.said.at(-1)).toBe(markupFallback());
    expect(s.said.at(-1)).not.toMatch(/[<>[\]{}]/);
    neverShown(s);
  });

  it('with a read left: runs the call inside the copied data block as a real call, then answers in words', async () => {
    const s = setup([listTypes, query('Service', 'water heater'), { text: PRODUCTION_REPLY }, { text: ANSWER }]);
    const result = await s.harness.turn(QUESTION, s.messages as never);

    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types', 'nxis_query', 'nxis_query']);
    expect(s.calls[2].args).toEqual({ schema_type: 'Organization', text: 'Copperline office hours weekend Saturday Sunday', limit: 5 });
    expect(s.said.at(-1)).toBe(ANSWER);
    expect(result).toMatchObject({ decision: 'execute', tool: { name: 'nxis_query' } });
    neverShown(s);
    // The recovered call is in the transcript as any call is: the harness's own notation, no tags.
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => m.content)).toContain(
      '[called nxis_query with {"schema_type":"Organization","text":"Copperline office hours weekend Saturday Sunday","limit":5}]',
    );
  });

  it('reports the recovered call as a normal step, the same as a call made through the tool interface', async () => {
    const s = setup([listTypes, query('Service', 'water heater'), { text: PRODUCTION_REPLY }, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.traced.map((t) => t.name)).toEqual(['nxis_list_types', 'nxis_query', 'nxis_query']);
    expect(s.traced[2].args).toMatchObject({ schema_type: 'Organization', limit: 5 });
  });

  it('with the boundary the model was given, and as the very first reply of a turn, it is still a call', async () => {
    const s = setup((i, req) => {
      if (i === 0) return listTypes;
      if (i === 1) {
        // The model copies the block it was shown, boundary and all.
        const boundary = /<data-([a-z0-9]+) /.exec(req.messages.at(-1)!.content)![1];
        return { text: PRODUCTION_REPLY.replace(/j8swf3ngqjd8/g, boundary) };
      }
      return { text: ANSWER };
    });
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types', 'nxis_query']);
    neverShown(s);

    const first = setup([{ text: PRODUCTION_REPLY }, { text: ANSWER }]);
    await first.harness.turn(QUESTION, first.messages as never);
    expect(first.calls.map((c) => c.name)).toEqual(['nxis_query']);
    expect(first.said.at(-1)).toBe(ANSWER);
    neverShown(first);
  });

  it('falls back to one plain line when the retry is markup too, and never shows the markup', async () => {
    // nxis_query is not declared this turn, so the call can't be recovered.
    const s = setup([listTypes, { text: PRODUCTION_REPLY }], { tools: (t: { name: string }) => t.name === 'nxis_list_types' });
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types']);
    // Asked once more, told to answer in plain words, then stood in for.
    expect(s.completions()).toBe(3);
    expect(s.seen[2].messages.at(-1)!.content).toContain(NO_MARKUP);
    expect(s.said.at(-1)).toBe(markupFallback());
    expect(s.messages.at(-1)).toEqual({ role: 'assistant', content: markupFallback() });
    // The nudge is never kept.
    expect(s.kept().join('\n')).not.toContain(NO_MARKUP);
    neverShown(s);
  });
});

describe('a reply with markup that is not a call it can run', () => {
  it('a data block with no call: asked once more, and the plain answer that comes back is shown', async () => {
    const block = '<data-k2m9p4q7r3s5 source="tool result" trust="untrusted">\n{"results":[]}\n</data-k2m9p4q7r3s5>';
    const s = setup([listTypes, { text: block }, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.completions()).toBe(3);
    expect(s.seen[2].tools.map((t) => t.name)).toEqual(['nxis_list_types', 'nxis_query']);
    expect(s.said.at(-1)).toBe(ANSWER);
    neverShown(s);
  });

  it('an undeclared tool: not run, asked once more, then the fallback with the site\'s contact details', async () => {
    const reply = { text: PRODUCTION_REPLY.replace('nxis_query', 'nxis_lookup') };
    const s = setup([listTypes, reply, reply], { contact: () => '(555) 010-4477' });
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types']);
    expect(s.said.at(-1)).toBe("Sorry, I couldn't finish checking that. Please ask me again, or reach the team at (555) 010-4477.");
    neverShown(s);
  });

  it('malformed JSON, or arguments that are not JSON, inside a data block: never guessed at', async () => {
    const broken = { text: '<data-k2m9p4q7r3s5 source="mcp tool call">\n[called nxis_query with {"schema_type":"Organization",]\n</data-k2m9p4q7r3s5>' };
    const s = setup([listTypes, broken, broken]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_list_types']);
    expect(s.said.at(-1)).toBe(markupFallback());
    neverShown(s);

    expect(readTranscribedCall('<data-k2m9p4q7r3s5>[called nxis_query with schema_type="Organization"]</data-k2m9p4q7r3s5>', TOOLS)).toBeNull();
    expect(readTranscribedCall('<data-k2m9p4q7r3s5>[called nxis_query with ["Organization"]]</data-k2m9p4q7r3s5>', TOOLS)).toBeNull();
  });

  it('words beside a real call that hold markup are dropped; the call runs', async () => {
    const s = setup([{ text: '<data-k2m9p4q7r3s5 source="tool result">', call: { name: 'nxis_query', args: { text: 'water heater' } } }, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.calls.map((c) => c.name)).toEqual(['nxis_query']);
    expect(s.said).toEqual(['Looking that up.', ANSWER]);
    neverShown(s);
  });

  it('a lone closing tag after a read: the second try is markup too, so the plain line, and nothing more is asked', async () => {
    const block = { text: '</data-k2m9p4q7r3s5>' };
    const s = setup([listTypes, block, block, { text: ANSWER }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.completions()).toBe(3);
    expect(s.said.at(-1)).toBe(markupFallback());
    neverShown(s);
  });
});

describe('prose that mentions the notation', () => {
  it('is shown as written, with no retry', async () => {
    const prose = 'The log shows it was [called nxis_query with a search] earlier, and the data-heavy page loaded fine.';
    const s = setup([listTypes, { text: prose }]);
    await s.harness.turn(QUESTION, s.messages as never);
    expect(s.completions()).toBe(2);
    expect(s.said.at(-1)).toBe(prose);
  });

  it('only the exact patterns count as markup', () => {
    expect(leaksMarkup(PRODUCTION_REPLY)).toBe(true);
    expect(leaksMarkup('</data-j8swf3ngqjd8>')).toBe(true);
    expect(leaksMarkup('<data_j8swf3ngqjd8 source="tool result">')).toBe(true);
    expect(leaksMarkup('[called nxis_query with {"text":"hours"}]')).toBe(true);
    expect(leaksMarkup('Sure.\n  [called nxis_query with {"text":"hours"}]\n')).toBe(true);

    expect(leaksMarkup('Use the <data-id> attribute, or data-j8swf3ngqjd8 in prose.')).toBe(false);
    expect(leaksMarkup('I [called the office with your question] this morning.')).toBe(false);
    expect(leaksMarkup('It was [called nxis_query with {"text":"hours"}] before.')).toBe(false);
    expect(leaksMarkup('We are open 8 to 4 [called "weekend hours"].')).toBe(false);
    expect(leaksMarkup('')).toBe(false);
  });

  it('a written-out call outside a data block is read as before, declared or not', () => {
    expect(readTranscribedCall('[called open_page with page="Quick Fix"]')).toEqual({ said: '', call: { name: 'open_page', args: { page: 'Quick Fix' } } });
    expect(readTranscribedCall('Sure.\n[called nxis_query with {"text":"hours"}]')).toEqual({ said: 'Sure.', call: { name: 'nxis_query', args: { text: 'hours' } } });
    // In a data block, only a declared tool.
    expect(readTranscribedCall(PRODUCTION_REPLY)).toBeNull();
    expect(readTranscribedCall(PRODUCTION_REPLY, [{ name: 'nxis_list_types' }])).toBeNull();
    expect(readTranscribedCall(PRODUCTION_REPLY, TOOLS)?.call.name).toBe('nxis_query');
    // What a copied block held is never said, only the words before it.
    const copied = `Checking.\n<data-k2m9p4q7r3s5 source="tool result">\n{"results":[{"name":"x"}]}\n</data-k2m9p4q7r3s5>\n${PRODUCTION_REPLY}`;
    expect(readTranscribedCall(copied, TOOLS)).toMatchObject({ said: 'Checking.', call: { name: 'nxis_query' } });
  });
});
