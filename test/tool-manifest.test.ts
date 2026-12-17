// @vitest-environment happy-dom
/**
 * A tool manifest, so a turn waits for tools that load late.
 *
 * The handoff tools register after the site's own, once the relay's targets are read, and a handoff config can
 * arrive after the visitor's first message. With a manifest, every tool it names is offered from the first turn; a
 * call to one still loading waits for it (with a status line), then runs as usual, the handoff still waiting for the
 * visitor's Send. A tool that never loads is reported to the model as not available right now.
 *
 * Covered: the handoff config set six seconds after the first message, with and without a manifest; a manifest tool
 * that never registers, and a shorter `tool-wait`; a cached manifest replaced by one with another version; a
 * handoff-only manifest beside site tools that load normally (no mismatch, the kept manifest untouched); site tools
 * learned on one visit and offered on the next; a learned site tool that doesn't come back; a manifest that differs
 * from what loaded; the header's count; reading a manifest leniently; storage that throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
// Loaded up front: the turn's dynamic import() of it then settles while fake timers run.
import '../src/guardrails/index';
import { toolOrigins } from '../src/harness/policy';
import { loadManifest, mergeManifests, pendingToolInfo, readManifest, storeManifest } from '../src/harness/tools/manifest';
import { TALK_TO_A_PERSON_TOOL, TRANSFER_TO_AGENT_TOOL } from '../src/handoff/index';
import type { Completion, CompletionRequest } from '../src/providers/types';
import type { ModelContextTool } from '../src/types';

/** The page's registry, settling at once (the spec's own queues a task, which fake timers would hold). */
class Registry extends EventTarget {
  tools: ModelContextTool[] = [];
  async getTools() {
    return this.tools.map(({ execute: _e, ...info }) => info);
  }
  async registerTool(t: ModelContextTool) {
    if (this.tools.some((x) => x.name === t.name)) throw new Error(`duplicate ${t.name}`);
    this.tools.push(t);
    this.dispatchEvent(new Event('toolchange'));
  }
  async executeTool(t: { name: string } | string, input: unknown) {
    const name = typeof t === 'string' ? t : t.name;
    return this.tools.find((x) => x.name === name)!.execute(input as never, undefined as never);
  }
}

const RELAY = 'https://relay.example/handoff';
const KEY = `nxis-tools:${location.origin}`;
const LEARNED = `nxis-tools-learned:${location.origin}`;
const SITE = ['nxis_query', 'nxis_get', 'nxis_list_types', 'open_page', 'page_links', 'quote_form_anywhere'];
const HANDOFF_ONLY = {
  version: 'h1',
  sources: ['handoff'],
  tools: [
    { name: TALK_TO_A_PERSON_TOOL, source: 'handoff', targets: ['team'] },
    { name: TRANSFER_TO_AGENT_TOOL, source: 'handoff', targets: ['support'] },
  ],
};

let mc: Registry;
let requests: CompletionRequest[];
let relayFetch: ReturnType<typeof vi.fn>;
let info: ReturnType<typeof vi.spyOn>;

/** The relay: a person desk and a support agent, both available. */
function relay(targets = [
  { name: 'team', kind: 'person', label: 'Our team', available: true },
  { name: 'support', kind: 'agent', label: 'Support', available: true },
]) {
  relayFetch = vi.fn(async (u: unknown, init?: RequestInit) => {
    if (String(u) === RELAY && (!init?.method || init.method === 'GET')) return new Response(JSON.stringify({ targets }), { headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404 });
  });
  return relayFetch as unknown as typeof fetch;
}

/** The page's handoff config, named targets on the relay. */
const handoff = () => ({ relay: RELAY, targets: { team: { kind: 'person', label: 'Our team' }, support: { kind: 'agent', label: 'Support' } }, fetchImpl: relay() });

async function registerSite(names = SITE): Promise<void> {
  for (const name of names) {
    toolOrigins.set(name, 'site');
    await mc.registerTool({
      name,
      description: `The site's ${name}.`,
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => ({ content: [{ type: 'text', text: '[]' }] }),
    } as never);
  }
}

/** A provider answering from a list, recording each request. */
function provider(replies: (Completion | ((req: CompletionRequest) => Completion))[]) {
  let n = 0;
  return {
    name: 'Stub',
    local: false,
    ready: true,
    loading: false,
    load: async () => {},
    complete: vi.fn(async (req: CompletionRequest) => {
      requests.push({ ...req, messages: req.messages.map((m) => ({ ...m })) });
      const r = replies[Math.min(n++, replies.length - 1)];
      return typeof r === 'function' ? r(req) : r;
    }),
  };
}

const askForPerson: Completion = {
  text: '',
  call: { name: TALK_TO_A_PERSON_TOOL, args: { target: 'team', reason: 'Wants a person', summary: 'The visitor asked to talk to someone.' } },
};

function mount(opts: { manifest?: unknown; replies?: Parameters<typeof provider>[0]; wait?: number } = {}): any {
  const el = document.createElement('nxis-agent') as any;
  el.setAttribute('preload', 'none');
  el.setAttribute('discover', 'false');
  if (opts.wait) el.setAttribute('tool-wait', String(opts.wait));
  el.modelProvider = provider(opts.replies ?? [askForPerson]);
  if (opts.manifest) el.toolManifest = opts.manifest;
  document.body.append(el);
  return el;
}

const offered = (i = 0) => (requests[i]?.tools ?? []).map((t) => t.name);
const text = (el: any) => (el.shadowRoot as ShadowRoot).textContent ?? '';
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  localStorage.clear();
  sessionStorage.clear();
  requests = [];
  mc = new Registry();
  (document as any).modelContext = mc;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  delete (document as any).modelContext;
  toolOrigins.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a handoff config set six seconds after the first message', () => {
  it('with a manifest: the first turn offers the handoff tool, the call waits for it, and the visitor still presses Send', async () => {
    await registerSite();
    const el = mount({ manifest: HANDOFF_ONLY });
    await tick(50);
    const sent = el.ask('Can I talk to a person?');
    await tick(3000);
    // Offered from the first turn, and the call is waiting, said in the thread.
    expect(offered()).toContain(TALK_TO_A_PERSON_TOOL);
    expect(offered()).toContain(TRANSFER_TO_AGENT_TOOL);
    expect(text(el)).toContain('Getting the support desk ready…');
    expect(el._live).toBeFalsy();

    await tick(3000);
    el.handoff = handoff();
    await tick(1000);
    await sent;

    // The registered tool, put up for the visitor's Send: nothing has gone to the relay but the target list.
    expect(el._live?.tool.name).toBe(TALK_TO_A_PERSON_TOOL);
    expect(el._live?.sent).toBe(false);
    expect(relayFetch.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
    expect(text(el)).not.toContain('Getting the support desk ready…');
    // One model request: the call waited, it was not asked again.
    expect(requests).toHaveLength(1);
  });

  it('without a manifest: as before, the first turn has no handoff tool and nothing waits', async () => {
    await registerSite();
    const el = mount({ replies: [{ text: 'Here is how to reach the team.' }] });
    await tick(50);
    const sent = el.ask('Can I talk to a person?');
    await tick(100);
    await sent;
    expect(requests).toHaveLength(1);
    expect(offered()).not.toContain(TALK_TO_A_PERSON_TOOL);
    expect(offered()).not.toContain(TRANSFER_TO_AGENT_TOOL);
    expect(offered().sort()).toEqual([...SITE].sort());

    await tick(6000);
    el.handoff = handoff();
    await tick(1000);
    // Registered for the next turn, as today.
    expect((await mc.getTools()).map((t) => t.name)).toContain(TALK_TO_A_PERSON_TOOL);
    expect(el.toolManifest).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(LEARNED)).toBeNull();
    expect(el._live).toBeFalsy();
  });
});

describe('a manifest tool that never registers', () => {
  it('waits fifteen seconds, then the model reads that it is not available right now and says so', async () => {
    await registerSite();
    const el = mount({ manifest: HANDOFF_ONLY, replies: [askForPerson, { text: "Our team can't be reached right now. Please try again in a moment." }] });
    await tick(50);
    const sent = el.ask('Can I talk to a person?');
    await tick(14_000);
    expect(requests).toHaveLength(1);
    expect(text(el)).toContain('Getting the support desk ready…');
    await tick(1_500);
    await sent;

    expect(requests).toHaveLength(2);
    const told = requests[1].messages.at(-1)!;
    // As the guardrails send it: the harness's line, then the reason as data.
    expect(told.content.startsWith(`[${TALK_TO_A_PERSON_TOOL} did not go through]`)).toBe(true);
    expect(told.content).toContain('not available right now');
    expect(told.content).toContain("Never say it doesn't exist");
    expect(text(el)).toContain("can't be reached right now");
    expect(text(el)).not.toContain('Getting the support desk ready…');
    expect(el._live).toBeFalsy();
  });

  it('waits only as long as tool-wait says', async () => {
    await registerSite();
    const el = mount({ manifest: HANDOFF_ONLY, wait: 2000, replies: [askForPerson, { text: 'Not right now, sorry.' }] });
    expect(el.toolWait).toBe(2000);
    await tick(50);
    const sent = el.ask('Can I talk to a person?');
    await tick(2_500);
    await sent;
    expect(requests).toHaveLength(2);
  });
});

describe('the kept manifest', () => {
  it('a cached manifest is used until one with another version arrives, which replaces it', async () => {
    storeManifest(KEY, { version: 'v1', tools: [{ name: 'old_tool', source: 'site' }] });
    const first = mount();
    expect(first.toolManifest?.version).toBe('v1');
    expect(first._pendingTools([]).map((t: any) => t.name)).toEqual(['old_tool']);

    const el = mount({ manifest: { ...HANDOFF_ONLY, version: 'v2' } });
    expect(el.toolManifest.version).toBe('v2');
    expect(el._pendingTools([]).map((t: any) => t.name)).toEqual([TALK_TO_A_PERSON_TOOL, TRANSFER_TO_AGENT_TOOL]);
    expect(loadManifest(KEY)?.version).toBe('v2');
  });

  it('a handoff-only manifest beside site tools that load normally: no mismatch, and the kept manifest is untouched', async () => {
    await registerSite();
    mount({ manifest: HANDOFF_ONLY });
    const el = document.querySelector('nxis-agent') as any;
    el.handoff = handoff();
    await tick(2000);
    await el._settling;
    const kept = localStorage.getItem(KEY);
    expect(JSON.parse(kept!)).toEqual(HANDOFF_ONLY);
    expect(info.mock.calls.some(([m]) => String(m).includes('tool manifest'))).toBe(false);
    // What registered is learned for the next visit: the site tools and the handoff tools, sources and targets.
    const learned = loadManifest(LEARNED)!;
    expect(learned.tools.map((t) => t.name).sort()).toEqual([...SITE, TALK_TO_A_PERSON_TOOL, TRANSFER_TO_AGENT_TOOL].sort());
    expect(learned.tools.find((t) => t.name === TALK_TO_A_PERSON_TOOL)).toEqual({ name: TALK_TO_A_PERSON_TOOL, source: 'handoff', targets: ['team'] });
    expect(learned.tools.find((t) => t.name === 'nxis_query')?.source).toBe('site');

    // A second visit: nothing changes, so nothing is written.
    const setItem = vi.spyOn(localStorage, 'setItem');
    document.body.innerHTML = '';
    mc = new Registry();
    (document as any).modelContext = mc;
    await registerSite();
    const again = mount({ manifest: HANDOFF_ONLY });
    again.handoff = handoff();
    await tick(2000);
    await again._settling;
    expect(setItem.mock.calls.filter(([k]) => String(k).startsWith('nxis-tools'))).toEqual([]);
  });

  it('site tools learned on one visit are offered on the next before they register, and the call waits for them', async () => {
    storeManifest(LEARNED, { version: 'learned', tools: [...SITE.map((name) => ({ name, source: 'site' })), { name: TALK_TO_A_PERSON_TOOL, source: 'handoff' }] });
    await registerSite(SITE.slice(0, 5));
    const el = mount({
      manifest: HANDOFF_ONLY,
      replies: [{ text: '', call: { name: 'quote_form_anywhere', args: {} } }, { text: 'Here is the quote form.' }],
    });
    // The config covers handoff: its tools, not the learned one; the learned site tool is pending.
    expect(el._pendingTools(await mc.getTools()).map((t: any) => t.name)).toEqual([TALK_TO_A_PERSON_TOOL, TRANSFER_TO_AGENT_TOOL, 'quote_form_anywhere']);
    await tick(50);
    const sent = el.ask('I want a quote');
    await tick(2000);
    expect(offered()).toContain('quote_form_anywhere');
    expect(text(el)).toContain('Getting quote form ready…');
    await registerSite(['quote_form_anywhere']);
    await tick(1000);
    await sent;
    expect(text(el)).not.toContain('Getting quote form ready…');
    expect(requests.at(-1)!.messages.some((m) => m.content.startsWith('[quote_form_anywhere returned]'))).toBe(true);
  });

  it("a learned site tool that doesn't come back is not available right now when called, and is dropped after the wait", async () => {
    storeManifest(LEARNED, { version: 'learned', tools: [...SITE, 'gone_tool'].map((name) => ({ name, source: 'site' })) });
    await registerSite();
    const el = mount({
      manifest: HANDOFF_ONLY,
      replies: [{ text: '', call: { name: 'gone_tool', args: {} } }, { text: "That isn't available right now. Please try again in a moment." }],
    });
    el.handoff = handoff();
    await tick(50);
    const sent = el.ask('Use the gone tool');
    await tick(15_500);
    await sent;
    expect(offered()).toContain('gone_tool');
    expect(requests[1].messages.at(-1)!.content).toContain('not available right now');
    expect(text(el)).toContain("isn't available right now");

    await el._settling;
    expect(loadManifest(LEARNED)!.tools.map((t) => t.name)).not.toContain('gone_tool');
    expect(el._pendingTools(await mc.getTools())).toEqual([]);
    expect(el.shadowRoot.querySelector('.tools-btn').getAttribute('aria-label')).toBe(`Tools on this page, ${SITE.length + 2}`);
  });

  it('a manifest that differs from what loaded, for its own sources, is replaced and said once', async () => {
    await registerSite();
    const el = mount({ manifest: { version: 'h2', tools: [{ name: TALK_TO_A_PERSON_TOOL, source: 'handoff', targets: ['team'] }] } });
    el.handoff = handoff();
    await tick(2000);
    await el._settling;
    const said = info.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('tool manifest'));
    expect(said).toEqual([`[nxis] tool manifest h2 differs from the tools that loaded; added: ${TRANSFER_TO_AGENT_TOOL}`]);
    expect(loadManifest(KEY)!.tools.map((t) => t.name)).toEqual([TALK_TO_A_PERSON_TOOL, TRANSFER_TO_AGENT_TOOL]);
    expect(loadManifest(KEY)!.version).toBe('h2');
  });
});

describe("the header's count", () => {
  it('says how many are loading, and drops it once they have', async () => {
    await registerSite();
    const el = mount({ manifest: HANDOFF_ONLY });
    await tick(50);
    await el._refreshToolCount();
    const btn = el.shadowRoot.querySelector('.tools-btn');
    const count = el.shadowRoot.querySelector('.tools-count');
    expect(count.textContent).toBe('8');
    expect(count.classList.contains('loading')).toBe(true);
    expect(btn.getAttribute('aria-label')).toBe('Tools on this page, 8 tools, 2 loading');
    expect(btn.title).toBe('8 tools, 2 loading');

    el.handoff = handoff();
    await tick(1000);
    await el._refreshToolCount();
    expect(count.textContent).toBe('8');
    expect(count.classList.contains('loading')).toBe(false);
    expect(btn.getAttribute('aria-label')).toBe('Tools on this page, 8');
    expect(btn.hasAttribute('title')).toBe(false);
  });

  it('without a manifest, the count is as before', async () => {
    await registerSite();
    const el = mount();
    await tick(50);
    await el._refreshToolCount();
    expect(el.shadowRoot.querySelector('.tools-count').textContent).toBe('6');
    expect(el.shadowRoot.querySelector('.tools-btn').getAttribute('aria-label')).toBe('Tools on this page, 6');
  });
});

describe('reading a manifest', () => {
  it('keeps what it understands and ignores the rest', () => {
    const m = readManifest({ version: 7, extra: true, tools: [{ name: 'a', source: 'site', more: 1 }, { name: TALK_TO_A_PERSON_TOOL, targets: ['team', 3] }, { nope: 1 }, { name: 'a' }] });
    expect(m).toEqual({ version: '7', tools: [{ name: 'a', source: 'site' }, { name: TALK_TO_A_PERSON_TOOL, source: 'handoff', targets: ['team'] }] });
    expect(readManifest(null)).toBeNull();
    expect(readManifest({ version: '1' })).toBeNull();
  });

  it('the config wins for the sources it declares; learned tools fill in the rest', () => {
    const merged = mergeManifests(
      { version: '1', sources: ['handoff'], tools: [{ name: TALK_TO_A_PERSON_TOOL, source: 'handoff' }] },
      { version: 'learned', tools: [{ name: TRANSFER_TO_AGENT_TOOL, source: 'handoff' }, { name: 'nxis_query', source: 'site' }] },
    );
    expect(merged.map((t) => t.name)).toEqual([TALK_TO_A_PERSON_TOOL, 'nxis_query']);
  });

  it("describes a pending handoff tool from the manifest's targets, and says it is loading", () => {
    const t = pendingToolInfo({ name: TALK_TO_A_PERSON_TOOL, source: 'handoff', targets: ['team'] });
    expect((t.inputSchema as any).properties.target.enum).toEqual(['team']);
    expect(t.description).toContain('still loading');
    expect(t.annotations?.consequentialHint).toBe(true);
    const bare = pendingToolInfo({ name: TRANSFER_TO_AGENT_TOOL, source: 'handoff' });
    expect((bare.inputSchema as any).properties.target.enum).toBeUndefined();
  });

  it('storage that throws keeps nothing and breaks nothing', () => {
    const denied = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied, clear: denied });
    expect(() => storeManifest(KEY, HANDOFF_ONLY)).not.toThrow();
    expect(loadManifest(KEY)).toBeNull();
    const el = mount({ manifest: HANDOFF_ONLY });
    expect(el.toolManifest.version).toBe('h1');
  });
});
