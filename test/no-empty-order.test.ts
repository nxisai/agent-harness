// @vitest-environment happy-dom
/**
 * A pass form never proposes an order of nothing.
 *
 * Every copy of the pass form starts each tier's quantity at 0. One site tool covers the form on every event page,
 * and a call that names only the event used to resolve to every tier at 0: the card offered to send an order for
 * nothing, sold-out tiers included. Now a tier the event's offers say is sold out is left out, the one tier left is
 * proposed as 1, several are asked about, and the card can't be sent while every quantity is 0.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSiteActionTools, setPageTitles } from '../src/harness/tools/action-tools';
import { parseAction } from '../src/harness/tools/site-actions';
import { LocalModelContext } from '../src/harness/tools/local-context';
import { forgetOffers, planOrder, rememberOffers, unavailableQuantities } from '../src/harness/tools/order';
import { AgentHarness } from '../src/harness/harness';
import { actionCard, fieldsFromSlots, missingFields, type ActionHandlers, type ActionItem } from '../src/ui/action-card';
import { resolveSlots } from '../src/harness/slots';
import { setVisitorPage } from '../src/harness/visitor';
import '../src/ui/agent';
import type { NxisAction } from '../src/webmcp-contract';
import type { JsonSchema, ModelContextToolInfo } from '../src/types';

const ORIGIN = 'https://wrenfield.example';
const S = 'https://schema.org/';
const N = 'https://nxis.ai/ns#';

/** One tier: its field, its label on the page, its offer's name, and whether it is sold out. */
type Tier = [tier: string, label: string, offer: string, soldOut: boolean];

const SIDE_ROOM = 'side-room-austin-2027-03-05';
const SIDE_ROOM_TITLE = 'Side Room Austin, Mar 5, 2027';
const SIDE_ROOM_TIERS: Tier[] = [
  ['general', 'General Admission passes', 'General Admission', true],
  ['plus', 'Plus passes', 'Plus', false],
];

/** Thirty-odd events with tiers of their own, as the site has: one tool covers every one. */
const OTHERS: [event: string, tiers: Tier[]][] = [
  ...Array.from({ length: 16 }, (_, i): [string, Tier[]] => [`low-light-city-${i + 1}-2027-04-${String(i + 1).padStart(2, '0')}`, [['general', 'General passes', 'General', false], ['front-rows', 'Front Rows passes', 'Front Rows', false]]]),
  ...Array.from({ length: 16 }, (_, i): [string, Tier[]] => [`field-days-town-${i + 1}-2027`, [['weekend', 'Weekend passes', 'Weekend Pass', false], ['livestream', 'Livestream passes', 'Livestream', false]]]),
];

const pageOf = (event: string) => `${ORIGIN}/events/${event}/`;
const actionId = (event: string) => `urn:nxis:action:${event}`;

function passRecord(event: string, tiers: Tier[]): Record<string, unknown> {
  return {
    '@type': `${S}InteractAction`,
    '@id': actionId(event),
    [`${S}name`]: 'pass-form',
    [`${S}target`]: {
      '@type': `${S}EntryPoint`,
      [`${S}httpMethod`]: 'POST',
      [`${N}observedUrl`]: `${ORIGIN}/api/checkout`,
      [`${N}targetKind`]: 'selfPage',
      [`${N}pageUrl`]: pageOf(event),
    },
    [`${N}input`]: tiers.map(([tier, label]) => ({
      '@type': `${S}PropertyValueSpecification`,
      [`${S}valueName`]: `qty_${tier}`,
      [`${S}description`]: `Number of ${label}`,
      [`${N}valueType`]: 'integer',
      [`${S}minValue`]: 0,
      [`${S}maxValue`]: 8,
      [`${S}defaultValue`]: '0',
    })),
    [`${N}fixedInput`]: { [`${S}valueName`]: 'event', [`${S}readonlyValue`]: true, [`${S}defaultValue`]: event },
  };
}

/** The event as its page and its record describe it: its passes, each with its availability. */
function eventRecord(event: string, tiers: Tier[]): Record<string, unknown> {
  return {
    '@type': 'MusicEvent',
    '@id': `${pageOf(event)}#event`,
    name: 'Side Room Austin: an evening',
    url: pageOf(event),
    offers: tiers.map(([tier, , offer, soldOut], i) => ({
      '@type': 'Offer',
      name: offer,
      price: 32 + i * 26,
      priceCurrency: 'USD',
      url: `${pageOf(event)}#pass-${tier}`,
      availability: soldOut ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
    })),
    potentialAction: { '@type': 'InteractAction', '@id': actionId(event) },
  };
}

const actions = (tiers: Tier[] = SIDE_ROOM_TIERS): NxisAction[] =>
  [[SIDE_ROOM, tiers] as [string, Tier[]], ...OTHERS].map(([e, t]) => parseAction(passRecord(e, t))!);

const titles = () =>
  setPageTitles([{ url: pageOf(SIDE_ROOM), name: `${SIDE_ROOM_TITLE} | Wrenfield` }, ...OTHERS.map(([e]) => ({ url: pageOf(e), name: `${e} | Wrenfield` }))]);

/** The event page's own JSON-LD, as the open page carries it. */
function onEventPage(tiers: Tier[] = SIDE_ROOM_TIERS): void {
  const script = document.createElement('script');
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify({ '@context': 'https://schema.org', ...eventRecord(SIDE_ROOM, tiers) });
  document.head.append(script);
  setVisitorPage(pageOf(SIDE_ROOM));
}

afterEach(() => {
  setPageTitles([]);
  forgetOffers();
  setVisitorPage(undefined);
  document.head.querySelectorAll('script[type="application/ld+json"]').forEach((s) => s.remove());
  vi.restoreAllMocks();
});

type Reply = { text: string; call?: { name: string; args: Record<string, unknown> } };

/** One turn of the harness with the site tool, on a page; what the visitor was shown. */
async function turn(replies: Reply[], href: string) {
  titles();
  const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href, storage: null, navigate() {} });
  const tool: ModelContextToolInfo = t.definition;
  const errors: string[] = [];
  const confirms: { slots: { name: string }[]; values: Record<string, unknown>; schema?: JsonSchema }[] = [];
  const asks: { plan: { steps: { slots: { name: string }[] }[] }; resolution: { values: Record<string, unknown> } }[] = [];
  const bubble = { thinking() {}, update() {}, finalize() {} };
  const renderer = {
    streaming: () => bubble,
    message() {},
    status() {},
    results() {},
    detail() {},
    step() {},
    toolError: (_t: unknown, m: string) => errors.push(m),
    confirm: (req: (typeof confirms)[number]) => confirms.push(req),
    ask: (req: (typeof asks)[number]) => asks.push(req),
    inlinePrompts: true,
  };
  let n = 0;
  const provider = { ready: true, load: async () => {}, complete: async () => replies[Math.min(n++, replies.length - 1)] };
  const toolSource = { discoverTools: async () => [tool], execTool: vi.fn() };
  const harness = new AgentHarness({ provider, toolSource, renderer, recommend: false } as never);
  await harness.turn('Get tickets', [] as never);
  return { errors, confirms, asks, tool, toolSource };
}

const call = (args: Record<string, unknown>): Reply => ({ text: '', call: { name: 'pass_form_anywhere', args: { event: SIDE_ROOM_TITLE, ...args } } });

describe('one tier sold out, one available', () => {
  it('proposes 1 of the available tier, and leaves the sold-out one off the card (on the event page)', async () => {
    onEventPage();
    const { confirms, asks, errors } = await turn([call({})], pageOf(SIDE_ROOM));
    expect(errors).toEqual([]);
    expect(asks).toHaveLength(0);
    expect(confirms).toHaveLength(1);
    expect(confirms[0].values).toEqual({ event: SIDE_ROOM_TITLE, qty_plus: 1 });
    expect(confirms[0].slots.map((s) => s.name).sort()).toEqual(['event', 'qty_plus']);
    // The schema the card is drawn from: this event's form, without the sold-out tier.
    expect(Object.keys(confirms[0].schema!.properties!).sort()).toEqual(['event', 'qty_plus']);
  });

  it('reads availability from the event record a search returned, from another page', async () => {
    rememberOffers([eventRecord(SIDE_ROOM, SIDE_ROOM_TIERS)]);
    const { confirms } = await turn([call({ qty_general: 0, qty_plus: 0 })], `${ORIGIN}/`);
    expect(confirms).toHaveLength(1);
    expect(confirms[0].values).toEqual({ event: SIDE_ROOM_TITLE, qty_plus: 1 });
  });

  it('turns down the sold-out tier, saying what is available', async () => {
    onEventPage();
    const { confirms, errors } = await turn([call({ qty_general: 2 })], pageOf(SIDE_ROOM));
    expect(confirms).toHaveLength(0);
    expect(errors[0]).toBe('Sold out: General Admission passes. Still available: Plus passes.');
  });

  it('says so when every tier is sold out', async () => {
    onEventPage(SIDE_ROOM_TIERS.map(([a, b, c]) => [a, b, c, true] as Tier));
    const { confirms, errors } = await turn([call({})], pageOf(SIDE_ROOM));
    expect(confirms).toHaveLength(0);
    expect(errors[0]).toBe('Sorry, these are sold out.');
  });
});

describe('several tiers available', () => {
  const BOTH: Tier[] = SIDE_ROOM_TIERS.map(([a, b, c]) => [a, b, c, false] as Tier);

  it('asks which, with no quantity proposed', async () => {
    onEventPage(BOTH);
    const { confirms, asks } = await turn([call({ qty_general: 0, qty_plus: 0 })], pageOf(SIDE_ROOM));
    expect(confirms).toHaveLength(0);
    expect(asks).toHaveLength(1);
    expect(asks[0].plan.steps.flatMap((s) => s.slots.map((sl) => sl.name)).sort()).toEqual(['qty_general', 'qty_plus']);
    expect(asks[0].resolution.values).toEqual({ event: SIDE_ROOM_TITLE });
  });

  it("uses the visitor's stated choice", async () => {
    onEventPage(BOTH);
    const { confirms, asks } = await turn([call({ qty_plus: 2 })], pageOf(SIDE_ROOM));
    expect(asks).toHaveLength(0);
    expect(confirms[0].values).toEqual({ event: SIDE_ROOM_TITLE, qty_plus: 2 });
  });
});

describe('the plan', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      qty_general: { type: 'integer', description: 'Number of General Admission passes', minimum: 0, default: 0 },
      qty_plus: { type: 'integer', description: 'Number of Plus passes', minimum: 0, default: 0 },
      email: { type: 'string' },
    },
  };

  it('leaves alone a form with no quantities', () => {
    expect(planOrder({ type: 'object', properties: { email: { type: 'string' } } }, {}, [])).toBeNull();
  });

  it('counts a tier capped at 0 by the form as unavailable', () => {
    const capped = { ...schema, properties: { ...schema.properties, qty_general: { ...schema.properties!.qty_general, maximum: 0 } } };
    expect(unavailableQuantities(capped, {})).toEqual(['qty_general']);
    expect(planOrder(capped, {}, ['qty_general'])!.propose).toEqual({ qty_plus: 1 });
  });

  it("counts a tier disabled on the open page's form as unavailable", () => {
    document.body.innerHTML = '<form><input name="qty_general" type="number" disabled><input name="qty_plus" type="number"></form>';
    expect(unavailableQuantities(schema, { onPage: true })).toEqual(['qty_general']);
    document.body.innerHTML = '';
  });
});

describe('the card', () => {
  const handlers: ActionHandlers = { continue: vi.fn(), change() {}, send: vi.fn(), decline() {} };
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      qty_general: { type: 'integer', description: 'Number of General Admission passes', minimum: 0 },
      qty_plus: { type: 'integer', description: 'Number of Plus passes', minimum: 0 },
    },
  };
  const item = (values: Record<string, unknown>, stage: ActionItem['stage']): ActionItem => ({
    kind: 'action',
    id: 'j1',
    tool: 'pass_form_anywhere',
    variant: 'form',
    noun: 'form',
    identity: { name: SIDE_ROOM_TITLE },
    fields: fieldsFromSlots(resolveSlots(schema, { modelArgs: values }).all, values),
    stage,
    sentence: `Get passes for ${SIDE_ROOM_TITLE}.`,
    sendLabel: 'Send',
  });

  it('asks for at least one while every quantity is 0', () => {
    const it0 = item({ qty_general: 0, qty_plus: 0 }, 'collect');
    expect(missingFields(it0).map((f) => f.name)).toEqual(['qty_general', 'qty_plus']);
    const el = actionCard(it0, handlers, () => {});
    const primary = el.querySelector('.ac-btn.primary') as HTMLButtonElement;
    expect(primary.disabled).toBe(true);
    expect(primary.textContent).toBe('Choose at least one');
    expect(el.textContent).not.toContain('(optional)');
    expect(missingFields(item({ qty_general: 0, qty_plus: 1 }, 'collect'))).toEqual([]);
  });

  it('refuses Send while every quantity is 0', () => {
    const el = actionCard(item({ qty_general: 0, qty_plus: 0 }, 'review'), handlers, () => {});
    const primary = el.querySelector('.ac-btn.primary') as HTMLButtonElement;
    expect(primary.disabled).toBe(true);
    primary.click();
    expect(handlers.send).not.toHaveBeenCalled();
    const ok = actionCard(item({ qty_plus: 1 }, 'review'), handlers, () => {});
    expect((ok.querySelector('.ac-btn.primary') as HTMLButtonElement).disabled).toBe(false);
  });

  it("is drawn from the schema the harness resolved, not the tool's every field", () => {
    titles();
    vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    el.setAttribute('discover', 'false');
    document.body.append(el);
    el._newConversation(false);
    const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href: `${ORIGIN}/` });
    const own: JsonSchema = { type: 'object', properties: { event: { type: 'string' }, qty_plus: { type: 'integer', minimum: 0 } } };
    el._cardConfirm({ tool: t.definition, slots: [], values: { event: SIDE_ROOM_TITLE, qty_plus: 1 }, schema: own, onSubmit() {}, onCancel() {}, onEdit() {} });
    const names = el._live.item.fields.map((f: { name: string }) => f.name);
    expect(names.sort()).toEqual(['event', 'qty_plus']);
    el.remove();
  });
});

describe('the tool itself', () => {
  it('turns down a call that orders nothing', async () => {
    titles();
    const mc = new LocalModelContext();
    const page = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    await mc.registerTool({ name: 'pass_form', description: 'pass form', inputSchema: { type: 'object' }, annotations: { 'ai.nxis/actionId': actionId(SIDE_ROOM) }, execute: page });
    const [t] = buildSiteActionTools(actions(), mc, { href: pageOf(SIDE_ROOM) });
    const res = await t.definition.execute({ event: SIDE_ROOM_TITLE, qty_general: 0, qty_plus: 0 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe('Choose at least one to order.');
    expect(page).not.toHaveBeenCalled();
    await t.definition.execute({ event: SIDE_ROOM_TITLE, qty_plus: 1 });
    expect(page).toHaveBeenCalledWith({ qty_plus: 1 }, expect.anything());
  });
});
