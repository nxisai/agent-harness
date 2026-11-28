// @vitest-environment happy-dom
/**
 * The `reply` step (`report-steps`): each reply as the visitor sees it, after the screen, with the records it cites.
 * Agent Studio's Tools mode draws the reply and its citations from it, since the model proxy's events carry only what
 * the model wrote, not what the harness showed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
import { LOOKUP_LIMIT, NO_MARKUP } from '../src/harness/harness';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

const QUERY = {
  name: 'nxis_query',
  description: 'Search the site.',
  inputSchema: { type: 'object', properties: { schema_type: { type: 'string' }, text: { type: 'string' } } },
  annotations: { readOnlyHint: true },
};

const RECORDS = {
  results: [
    { '@type': 'Plumber', '@id': 'https://copperline.example/#plumber', name: 'Copperline Home Services', url: 'https://copperline.example/' },
    { '@type': 'Service', '@id': 'https://copperline.example/#drains', name: 'Drain cleaning' },
  ],
};

async function run(queue: { text: string; call?: unknown }[], question: string, steps = true) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  // Two records ask the model to pick one (the results card's recommendation): not part of the script.
  const complete = vi.fn(async (req: any) => (req.tools?.some((t: any) => t.name === 'recommend') ? { text: '' } : queue.shift() ?? { text: 'Done.' }));
  const el = document.createElement('nxis-agent') as any;
  for (const a of ['contained', 'auto-open', 'allow-input', ...(steps ? ['report-steps'] : [])]) el.setAttribute(a, '');
  el.modelProvider = { name: 'Studio', local: false, ready: true, loading: false, complete };
  document.body.appendChild(el);
  vi.spyOn(el.toolSource, 'discoverTools').mockResolvedValue([QUERY]);
  vi.spyOn(el.toolSource, 'execTool').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(RECORDS) }], structuredContent: RECORDS });
  const got: any[] = [];
  el.addEventListener('nxis-step', (e: Event) => got.push((e as CustomEvent).detail));
  await el.ask(question);
  return { el, complete, got };
}

const replies = (got: any[]) => got.filter((s) => s.kind === 'reply');

describe('the reply step', () => {
  it('carries the reply as shown and the records it cites, after the tool step', async () => {
    const { got, complete } = await run(
      [{ text: '', call: { name: 'nxis_query', args: { schema_type: 'Plumber', text: 'water heaters' } } }, { text: 'Yes, Copperline Home Services repairs water heaters.' }],
      'Do you fix water heaters?',
    );
    await vi.waitFor(() => expect(replies(got).some((s) => /water heaters\./.test(s.text))).toBe(true));
    expect(complete.mock.calls.filter(([r]: any) => !r.tools?.some((t: any) => t.name === 'recommend'))).toHaveLength(2);
    const last = replies(got).at(-1);
    expect(last).toMatchObject({ kind: 'reply', text: 'Yes, Copperline Home Services repairs water heaters.' });
    expect(last.sources).toEqual([{ '@id': 'https://copperline.example/#plumber', '@type': 'Plumber', name: 'Copperline Home Services', url: 'https://copperline.example/' }]);
    expect(typeof last.at).toBe('number');
    // After the read it answers.
    expect(got.findIndex((s) => s.kind === 'tool')).toBeLessThan(got.indexOf(last));
  });

  it('has no sources when the reply names no record', async () => {
    const { got } = await run([{ text: 'Hello! How can I help?' }], 'Hi');
    await vi.waitFor(() => expect(replies(got)).toHaveLength(1));
    expect(replies(got)[0]).toMatchObject({ text: 'Hello! How can I help?', sources: [] });
  });

  it('is the screened reply: never the markup, the retry instruction or the lookup limit', async () => {
    const markup = '<data-j8swf3ngqjd8 source="mcp tool call" trust="untrusted">\nWe are open.\n</data-j8swf3ngqjd8>';
    const reads = [1, 2, 3, 4, 5].map((i) => ({ text: '', call: { name: 'nxis_query', args: { schema_type: 'Service', text: `try ${i}` } } }));
    const { got, complete } = await run([...reads, { text: markup }, { text: 'Copperline Home Services is open Saturday.' }], 'Are you open this weekend?');
    await vi.waitFor(() => expect(complete.mock.calls.filter(([r]: any) => !r.tools?.some((t: any) => t.name === 'recommend'))).toHaveLength(7));
    await vi.waitFor(() => expect(replies(got).some((s) => /open Saturday/.test(s.text))).toBe(true));
    for (const s of replies(got)) {
      expect(s.text).not.toMatch(/data-j8swf3ngqjd8|\[called /);
      expect(s.text).not.toContain(NO_MARKUP);
      expect(s.text).not.toContain(LOOKUP_LIMIT);
    }
    const kinds = got.map((s) => s.kind).filter((k) => k === 'limit' || k === 'reply');
    expect(kinds.at(-1)).toBe('reply');
    expect(kinds.indexOf('limit')).toBeLessThan(kinds.lastIndexOf('reply'));
  });

  it('is never dispatched without report-steps', async () => {
    const { el, got } = await run([{ text: 'Hello! How can I help?' }], 'Hi', false);
    await vi.waitFor(() => expect(el.shadowRoot.querySelector('.thread')!.textContent).toContain('How can I help'));
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual([]);
  });
});
