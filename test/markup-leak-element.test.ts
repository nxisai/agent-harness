// @vitest-environment happy-dom
/**
 * In the element, as Agent Studio drives it (`ask()`, `report-steps`): a tool call the model wrote inside a copied
 * data block is reported to the host as an ordinary `tool` step, and the thread never shows the markup.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

const QUERY = {
  name: 'nxis_query',
  description: 'Search the site.',
  inputSchema: { type: 'object', properties: { schema_type: { type: 'string' }, text: { type: 'string' }, limit: { type: 'number' } } },
  annotations: { readOnlyHint: true },
};

const REPLY = `<data-j8swf3ngqjd8 source="mcp tool call" trust="untrusted">
[called nxis_query with {"schema_type":"Organization","text":"Copperline office hours weekend Saturday Sunday","limit":5}]
</data-j8swf3ngqjd8>`;

describe('a call written in a data block, in the element', () => {
  it('is an nxis-step like any call, and the thread never shows the markup', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    const replies = [{ text: REPLY }, { text: "We're open Saturday from 8 to 4." }];
    const complete = vi.fn(async () => replies.shift() ?? { text: 'Done.' });
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('auto-open', '');
    el.setAttribute('allow-input', '');
    el.setAttribute('report-steps', '');
    el.modelProvider = { name: 'Studio', local: false, ready: true, loading: false, complete };
    document.body.appendChild(el);
    const body = { results: [{ '@type': 'Organization', '@id': 'https://copperline.example/', name: 'Copperline Plumbing' }] };
    vi.spyOn(el.toolSource, 'discoverTools').mockResolvedValue([QUERY]);
    const exec = vi.spyOn(el.toolSource, 'execTool').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
    const steps: any[] = [];
    el.addEventListener('nxis-step', (e: Event) => steps.push((e as CustomEvent).detail));

    await el.ask('Are you open this weekend?');
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(el.shadowRoot.querySelector('.thread')!.textContent).toContain('open Saturday'));

    expect(exec).toHaveBeenCalledTimes(1);
    expect(steps.filter((s) => s.kind === 'tool')).toEqual([
      expect.objectContaining({ kind: 'tool', name: 'nxis_query', args: expect.objectContaining({ schema_type: 'Organization', limit: 5 }) }),
    ]);
    const thread = el.shadowRoot.querySelector('.thread')!.textContent as string;
    expect(thread).not.toMatch(/data-j8swf3ngqjd8|\[called /);
  });
});

describe('the lookup limit, in the element', () => {
  it('is an nxis-step of kind limit, after the five tool steps', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    const replies = [1, 2, 3, 4, 5].map((i) => ({ text: '', call: { name: 'nxis_query', args: { schema_type: 'Service', text: `try ${i}` } } }));
    const queue: { text: string; call?: unknown }[] = [...replies, { text: 'Yes, we fix water heaters.' }];
    const complete = vi.fn(async () => queue.shift() ?? { text: 'Done.' });
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('auto-open', '');
    el.setAttribute('allow-input', '');
    el.setAttribute('report-steps', '');
    el.modelProvider = { name: 'Studio', local: false, ready: true, loading: false, complete };
    document.body.appendChild(el);
    const body = { results: [{ '@type': 'Service', '@id': 'https://copperline.example/water-heaters', name: 'Water heater repair' }] };
    vi.spyOn(el.toolSource, 'discoverTools').mockResolvedValue([QUERY]);
    vi.spyOn(el.toolSource, 'execTool').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
    const steps: any[] = [];
    el.addEventListener('nxis-step', (e: Event) => steps.push((e as CustomEvent).detail));

    await el.ask('Do you fix water heaters?');
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(6));
    await vi.waitFor(() => expect(el.shadowRoot.querySelector('.thread')!.textContent).toContain('we fix water heaters'));

    const kinds = steps.filter((s) => s.kind === 'tool' || s.kind === 'limit').map((s) => s.kind);
    expect(kinds).toEqual(['tool', 'tool', 'tool', 'tool', 'tool', 'limit']);
    expect(steps.find((s) => s.kind === 'limit')).toMatchObject({ kind: 'limit', name: 'lookups', reads: 5, limit: 5 });
  });
});
