// @vitest-environment happy-dom
/**
 * The card for a site tool covering many forms shows the chosen form's own fields, under the form's own labels,
 * and never a hidden field or a honeypot.
 *
 * One `pass_form_anywhere` covers the pass form on every event page, and its schema is the union of every event's
 * tiers. The card used to list that union ("Qty seat pairing", "Qty livestream"…) under humanized names, and the
 * form's hidden anti-spam `website` as "Website (optional)", which a visitor or the model could fill and get a real
 * order thrown away as spam.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSiteActionTools, inputsOf, setPageTitles, siteCallFit } from '../src/harness/tools/action-tools';
import { parseAction } from '../src/harness/tools/site-actions';
import { LocalModelContext } from '../src/harness/tools/local-context';
import { hiddenOnPage, isHiddenField } from '../src/harness/tools/hidden-fields';
import { toolSchema } from '../src/harness/tools/schema';
import { toolOrigins } from '../src/harness/policy';
import { AgentHarness } from '../src/harness/harness';
import { actionCard, fieldsFromSlots, type ActionHandlers, type ActionItem } from '../src/ui/action-card';
import { resolveSlots } from '../src/harness/slots';
import { setVisitorPage } from '../src/harness/visitor';
import '../src/ui/agent';
import type { NxisAction } from '../src/webmcp-contract';
import type { JsonSchema, ModelContextToolInfo } from '../src/types';

const ORIGIN = 'https://wrenfield.example';
const S = 'https://schema.org/';
const N = 'https://nxis.ai/ns#';

/** One tier: its field and its label on the page. */
type Tier = [tier: string, label: string];

const SIDE_ROOM = 'side-room-austin-2027-03-05';
const SIDE_ROOM_TITLE = 'Side Room Austin, Mar 5, 2027';
const SIDE_ROOM_TIERS: Tier[] = [
  ['general', 'General Admission passes'],
  ['plus', 'Plus passes'],
];
const OTHER_TIERS: Tier[][] = [
  [['seat', 'Seats'], ['seat-pairing', 'Seat Pairing passes']],
  [['weekend', 'Weekend passes'], ['weekend-plus', 'Weekend Plus passes'], ['student', 'Student passes']],
  [['livestream', 'Livestream passes'], ['workshop-seat', 'Workshop Seats']],
  [['front-rows', 'Front Rows passes'], ['general', 'General passes']],
];
/** 32 other events, so one tool covers 33 forms. */
const OTHERS: [string, Tier[]][] = Array.from({ length: 32 }, (_, i) => [`event-${i + 1}-2027-05-${String((i % 28) + 1).padStart(2, '0')}`, OTHER_TIERS[i % 4]]);

const pageOf = (event: string) => `${ORIGIN}/events/${event}/`;

/** The pass form's record: a `website` honeypot with no label, then one quantity per tier, each starting at 0. */
function passRecord(event: string, tiers: Tier[]): Record<string, unknown> {
  return {
    '@type': `${S}InteractAction`,
    '@id': `urn:nxis:action:${event}`,
    [`${S}name`]: 'pass-form',
    [`${S}target`]: {
      '@type': `${S}EntryPoint`,
      [`${S}httpMethod`]: 'POST',
      [`${N}observedUrl`]: `${ORIGIN}/api/checkout`,
      [`${N}targetKind`]: 'selfPage',
      [`${N}pageUrl`]: pageOf(event),
    },
    [`${N}input`]: [
      { [`${S}valueName`]: 'website', [`${N}valueType`]: 'string' },
      ...tiers.map(([tier, label]) => ({
        [`${S}valueName`]: `qty_${tier}`,
        [`${S}description`]: `Number of ${label}`,
        [`${N}valueType`]: 'integer',
        [`${S}minValue`]: 0,
        [`${S}maxValue`]: 8,
        [`${S}defaultValue`]: '0',
      })),
    ],
    [`${N}fixedInput`]: { [`${S}valueName`]: 'event', [`${S}readonlyValue`]: true, [`${S}defaultValue`]: event },
  };
}

const actions = (): NxisAction[] => [[SIDE_ROOM, SIDE_ROOM_TIERS] as [string, Tier[]], ...OTHERS].map(([e, t]) => parseAction(passRecord(e, t))!);
const titles = () => setPageTitles([{ url: pageOf(SIDE_ROOM), name: `${SIDE_ROOM_TITLE} | Wrenfield` }]);

/** The event page's form, with its honeypot hidden the way `how` says. */
function eventPageForm(how: string): void {
  document.body.innerHTML = `
    <form id="pass-form" method="post" action="/api/checkout">
      <input type="hidden" name="event" value="${SIDE_ROOM}">
      ${how}
      <label>Number of General Admission passes <input type="number" name="qty_general" min="0" max="8" value="0"></label>
      <label>Number of Plus passes <input type="number" name="qty_plus" min="0" max="8" value="0"></label>
    </form>`;
}

afterEach(() => {
  setPageTitles([]);
  setVisitorPage(undefined);
  toolOrigins.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const OTHER_FIELDS = /qty_seat|qty_weekend|qty_student|qty_livestream|qty_workshop|qty_front/;

describe("the site tool's schema", () => {
  it('never has the honeypot, for the model or the card', () => {
    const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href: `${ORIGIN}/` });
    expect(t.actions).toHaveLength(33);
    expect(Object.keys(t.definition.inputSchema!.properties!)).not.toContain('website');
    expect(Object.keys(toolSchema(t.definition).properties!)).not.toContain('website');
  });

  it("narrows a chosen call to that event's own fields", () => {
    titles();
    const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href: `${ORIGIN}/` });
    const fit = siteCallFit(t.definition, { event: SIDE_ROOM_TITLE })!;
    expect(Object.keys(fit.schema.properties!).sort()).toEqual(['event', 'qty_general', 'qty_plus']);
    expect(fit.schema.properties!.qty_plus.description).toBe('Number of Plus passes');
  });

  it('asks a call that has not chosen only which event', () => {
    const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href: `${ORIGIN}/` });
    expect(Object.keys(siteCallFit(t.definition, {})!.schema.properties!)).toEqual(['event']);
  });

  it('never carries a honeypot to the page, even when the call fills it', async () => {
    titles();
    const mc = new LocalModelContext();
    const page = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    await mc.registerTool({ name: 'pass_form', description: 'pass form', inputSchema: { type: 'object' }, annotations: { 'ai.nxis/actionId': `urn:nxis:action:${SIDE_ROOM}` }, execute: page });
    const [t] = buildSiteActionTools(actions(), mc, { href: pageOf(SIDE_ROOM) });
    const res = await t.definition.execute({ event: SIDE_ROOM_TITLE, qty_plus: 1, website: 'https://spam.example' });
    expect(res.isError).toBeFalsy();
    expect(page).toHaveBeenCalledWith({ qty_plus: 1 }, expect.anything());
  });
});

type Reply = { text: string; call?: { name: string; args: Record<string, unknown> } };

async function turn(replies: Reply[]) {
  titles();
  const [t] = buildSiteActionTools(actions(), new LocalModelContext(), { href: `${ORIGIN}/`, storage: null, navigate() {} });
  const tool: ModelContextToolInfo = t.definition;
  const errors: string[] = [];
  const confirms: { tool: ModelContextToolInfo; slots: { name: string }[]; values: Record<string, unknown>; schema?: JsonSchema }[] = [];
  const asks: { resolution: { all: { name: string }[] } }[] = [];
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
  const harness = new AgentHarness({ provider, toolSource: { discoverTools: async () => [tool], execTool: vi.fn() }, renderer, recommend: false } as never);
  await harness.turn('Get tickets', [] as never);
  return { errors, confirms, asks };
}

describe('the card', () => {
  const agent = (): any => {
    vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    el.setAttribute('discover', 'false');
    document.body.append(el);
    el._newConversation(false);
    return el;
  };
  const handlers: ActionHandlers = { continue() {}, change() {}, send() {}, decline() {} };

  it("lists only the chosen event's fields, under the form's labels, and no honeypot, after Change", async () => {
    const { confirms, errors } = await turn([{ text: '', call: { name: 'pass_form_anywhere', args: { event: SIDE_ROOM_TITLE, qty_plus: 1, website: 'https://spam.example' } } }]);
    expect(errors).toEqual([]);
    expect(confirms).toHaveLength(1);
    expect(confirms[0].values).toEqual({ event: SIDE_ROOM_TITLE, qty_plus: 1 });

    const el = agent();
    el._cardConfirm({ ...confirms[0], onSubmit() {}, onCancel() {}, onEdit() {} });
    const item: ActionItem = el._live.item;
    expect(item.fields.map((f) => f.name).sort()).toEqual(['event', 'qty_general', 'qty_plus']);
    // Change: what isn't filled is listed under "Still needed".
    el._actionHandlers().change();
    const card = actionCard(item, handlers, () => {});
    const text = card.textContent!;
    expect(text).toContain('Number of Plus passes');
    expect(text).toContain('Number of General Admission passes');
    expect(text).not.toMatch(/Website|Qty /);
    expect(item.fields.map((f) => f.name).join(' ')).not.toMatch(OTHER_FIELDS);
    el.remove();
  });

  it('asks a call with no event only for the event', async () => {
    const { asks } = await turn([{ text: '', call: { name: 'pass_form_anywhere', args: { qty_plus: 1 } } }]);
    expect(asks).toHaveLength(1);
    expect(asks[0].resolution.all.map((s) => s.name)).toEqual(['event']);
  });

  it("labels a field with the form's own label, and falls back to its name for a sentence", () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        qty_plus: { type: 'integer', description: 'Number of Plus passes' },
        notes: { type: 'string', description: 'Tell us anything else. We read every note.' },
      },
    };
    const fields = fieldsFromSlots(resolveSlots(schema, {}).all, {});
    expect(fields.map((f) => f.label)).toEqual(['Number of Plus passes', 'Notes']);
  });
});

describe('a hidden field on the page', () => {
  const HIDINGS: [string, string][] = [
    ['a hidden input', '<input type="hidden" name="website">'],
    ['aria-hidden', '<div aria-hidden="true"><label>Website <input name="website"></label></div>'],
    ['tabindex=-1', '<label>Website <input name="website" tabindex="-1" autocomplete="off"></label>'],
    ['off-screen', '<div style="position:absolute;left:-9999px"><label>Website <input name="website"></label></div>'],
    ['visually hidden', '<div class="visually-hidden"><label>Website <input name="website"></label></div>'],
    ['display: none', '<p style="display:none"><label>Website <input name="website"></label></p>'],
  ];

  for (const [how, html] of HIDINGS) {
    it(`is left out when hidden by ${how}`, () => {
      eventPageForm(html);
      expect(isHiddenField('website', { description: 'Website' }, true)).toBe(true);
    });
  }

  it('is kept when the page shows it with a label of its own', () => {
    eventPageForm('<label>Your website <input name="website"></label>');
    expect(isHiddenField('website', { description: 'Your website' }, true)).toBe(false);
    // Off its page the record's label says it is a real field.
    expect(isHiddenField('website', { description: 'Your website' })).toBe(false);
  });

  it("keeps an ordinary field in a step of the form that isn't shown yet", () => {
    document.body.innerHTML = '<form><section hidden><div><label>Email <input name="email"></label></div></section></form>';
    expect(hiddenOnPage(document.querySelector('[name="email"]')!)).toBe(false);
  });

  it('always leaves out a field named only as a honeypot', () => {
    expect(isHiddenField('hp')).toBe(true);
    expect(isHiddenField('honeypot')).toBe(true);
    expect(isHiddenField('url')).toBe(true);
    expect(isHiddenField('email')).toBe(false);
  });

  it("drops it from the page's own form tool the agent is offered, but not a remote server's `url`", async () => {
    eventPageForm('<div aria-hidden="true"><input name="website" tabindex="-1"></div>');
    const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    const page = { name: 'pass_form', description: 'pass form', inputSchema: { type: 'object', properties: { website: { type: 'string', description: 'Website' }, qty_plus: { type: 'integer' } } }, execute };
    toolOrigins.set('open_link', 'mcp');
    const remote = { name: 'open_link', description: 'open a link', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, execute };
    const mc = new LocalModelContext();
    await mc.registerTool(page as never);
    await mc.registerTool(remote as never);
    const harness = new AgentHarness({ provider: { ready: true }, toolSource: { modelContext: () => mc, discoverTools: async () => mc.getTools() }, renderer: {}, recommend: false } as never);
    const offered = await harness.offeredTools();
    const schemaOf = (name: string) => Object.keys(toolSchema(offered.find((t) => t.name === name)!).properties!);
    expect(schemaOf('pass_form')).toEqual(['qty_plus']);
    expect(schemaOf('open_link')).toEqual(['url']);
  });

  it("leaves it out of the site tool's fields on its page", () => {
    eventPageForm('<label class="screen-reader-text">Website <input name="website"></label>');
    const action = actions()[0];
    expect(inputsOf(action, pageOf(SIDE_ROOM)).map((i) => i.valueName)).toEqual(['qty_general', 'qty_plus']);
  });
});
