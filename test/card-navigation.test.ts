// @vitest-environment happy-dom
/**
 * Every link a card draws opens past the guardrails' navigation check, as a link in the reply does: a cited video's
 * Watch and a profile's "Their page", a search result's buttons (Listen, Read, "Their page", a picture's License), an
 * event's buttons, the legacy cards' "Open page" and the player's page link. A refused link is not counted, kept or
 * followed; another origin is confirmed first; a phone number is never asked about.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
import type { CardRecord, HandoffAnswer } from '../src/handoff/index';
import type { GuardrailDecision } from '../src/guardrails/index';
import { citeViews } from '../src/ui/remote-answer';
import { citeCards, resultsAnswer, type AnswerCard, type AnswerHandlers } from '../src/ui/result-pick';
import { answerEvents, type EventHost } from '../src/ui/event-cards';
import { openWay } from '../src/harness/tools/open-target';
import { samePage } from '../src/harness/tools/site-actions';
import { handoffUrl } from '../src/harness/tools/inbound';
import { compact } from '../src/harness/entity';
import { MediaController } from '../src/media/index';
import type { MediaModel } from '../src/harness/playable';
import { installFakeMedia, type FakeMedia } from './helpers/fake-media';
import F from './fixtures/wrenfield-records.json';

const ORIGIN = new URL(location.href).origin;
const PEOPLE = 'https://people.example';

const video: CardRecord = { '@id': `${ORIGIN}/videos/x200#video`, '@type': 'VideoObject', name: 'Replacing the X200 filter', url: 'https://www.youtube.com/watch?v=x200' };
const profile: CardRecord = { '@id': `${PEOPLE}/ada#person`, '@type': 'ProfilePage', name: 'Ada Example', url: `${PEOPLE}/ada` };
const answer: HandoffAnswer = { answerId: 'a-1', cards: [video, profile] };

/** A click as a visitor makes one: whether the card let the browser follow it. */
function click(a: Element): boolean {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 });
  let followed = false;
  // Last in line, so it sees what the card decided; then stops happy-dom from following it.
  const last = (ev: Event) => {
    followed = !ev.defaultPrevented;
    ev.preventDefault();
  };
  document.addEventListener('click', last);
  a.dispatchEvent(e);
  document.removeEventListener('click', last);
  return followed;
}

const handlersWith = (allow: (url: string) => boolean) => {
  const h = { ask: vi.fn(), visit: vi.fn(), opened: vi.fn(), allow: vi.fn(allow) };
  return h satisfies AnswerHandlers;
};

const links = (root: ParentNode) => [...root.querySelectorAll<HTMLAnchorElement>('a.ra-btn')];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('a cited video and a profile', () => {
  it('open only past the check: refused, nothing is counted, kept or followed', () => {
    const handlers = handlersWith(() => false);
    const box = citeCards(citeViews(answer, new Set(), { origins: [PEOPLE] }), handlers);
    document.body.append(box);
    const [watch, theirs] = links(box);
    expect(watch.textContent).toContain('Watch');
    expect(theirs.textContent).toBe('Their page');
    expect(click(watch)).toBe(false);
    expect(click(theirs)).toBe(false);
    expect(handlers.allow.mock.calls.map(([u]) => u)).toEqual([watch.getAttribute('href'), `${PEOPLE}/ada`]);
    expect(handlers.opened).not.toHaveBeenCalled();
    expect(handlers.visit).not.toHaveBeenCalled();
  });

  it('allowed, they open as before', () => {
    const handlers = handlersWith(() => true);
    const box = citeCards(citeViews(answer, new Set(), { origins: [PEOPLE] }), handlers);
    document.body.append(box);
    const [watch, theirs] = links(box);
    expect(click(watch)).toBe(true);
    expect(click(theirs)).toBe(true);
    expect(handlers.opened).toHaveBeenCalledTimes(2);
  });
});

describe('a search result’s buttons', () => {
  const business: AnswerCard = { title: 'Hatzel & Sons Plumbing', facts: [], phone: '(248) 555-0100', page: { url: 'https://elsewhere.example/hatzel', label: 'Hatzel' } };
  const article: AnswerCard = { title: 'Frozen pipes', facts: [], archetype: 'readable', page: { url: 'https://elsewhere.example/pipes', label: 'Frozen pipes' } };
  const episode: AnswerCard = {
    title: 'The drawer that sticks',
    facts: [],
    ctas: { lead: { kind: 'open', label: 'Listen', url: 'https://elsewhere.example/ep2', intent: 'consume', actionType: 'ListenAction' } },
  };
  const picture: AnswerCard = { title: 'Harbor at dusk', facts: [], figure: { caption: 'Harbor', licensePage: 'https://elsewhere.example/license', page: 'https://elsewhere.example/harbor' } };

  it.each([
    ['a business’s "Their page"', business, 'Their page'],
    ['an article’s Read', article, 'Read'],
    ['an episode’s Listen', episode, 'Listen'],
    ['a picture’s License', picture, 'License'],
    ['a picture’s "Their page"', picture, 'Their page'],
  ])('%s is refused when the check says no', (_what, card, label) => {
    const handlers = handlersWith(() => false);
    const el = resultsAnswer([card], undefined, handlers);
    document.body.append(el);
    const a = links(el).find((x) => x.textContent?.endsWith(label))!;
    expect(a).toBeTruthy();
    expect(click(a)).toBe(false);
    expect(handlers.allow).toHaveBeenCalledWith(a.getAttribute('href'));
    expect(handlers.opened).not.toHaveBeenCalled();
    expect(handlers.visit).not.toHaveBeenCalled();
  });

  it('Call is a phone number, not a navigation: never asked about', () => {
    const handlers = handlersWith(() => false);
    const el = resultsAnswer([business], undefined, handlers);
    document.body.append(el);
    const call = links(el).find((x) => x.getAttribute('href')?.startsWith('tel:'))!;
    expect(click(call)).toBe(true);
    expect(handlers.allow).not.toHaveBeenCalled();
  });
});

describe('an event’s buttons', () => {
  const P = F.page as unknown as Record<string, Record<string, unknown>>;
  const CAL = 'https://calendar.example/ics/';
  // A page of the events site: its ticket forms are this site's.
  const HERE = 'https://wrenfield.example/events/';
  const host = (): EventHost & { went: string[] } => {
    const went: string[] = [];
    return {
      went,
      openForm() {},
      go: (url) => void went.push(url),
      beside() {},
      openWay: (url) => openWay(url, HERE),
      samePage,
      handoffUrl,
      report() {},
      remember() {},
      here: () => HERE,
    };
  };

  it('Directions is checked; the server’s own calendar file and a form handed to its page are not', () => {
    const h = host();
    const handlers = handlersWith(() => false);
    const ev = answerEvents(document, [{ title: 'Field Days Denver', facts: [] }], [compact(P.festival)], undefined, CAL, h);
    const el = resultsAnswer(ev.cards, ev.pick, { ...handlers, ...ev.handlers });
    document.body.append(el);
    const by = (label: string) => links(el).find((a) => a.textContent?.startsWith(label))!;
    // Directions: another site, refused.
    expect(click(by('Directions'))).toBe(false);
    expect(handlers.allow).toHaveBeenCalledWith(by('Directions').getAttribute('href'));
    // Add to calendar, built by the site's own server: opened beside the page without asking.
    handlers.allow.mockClear();
    expect(click(by('Add to calendar'))).toBe(true);
    expect(handlers.allow).not.toHaveBeenCalled();
    // Get tickets on the site's form is handed to its page through the element's checked path, and not followed.
    expect(click(by('Get tickets'))).toBe(false);
    expect(h.went).toHaveLength(1);
    expect(handlers.allow).not.toHaveBeenCalled();
  });

  it('Get tickets on a form elsewhere that the tap can’t take is a link like any other: checked', () => {
    const h = { ...host(), here: () => 'https://other.example/', openWay: (url: string) => openWay(url, 'https://other.example/') };
    const handlers = handlersWith(() => false);
    const ev = answerEvents(document, [{ title: 'Field Days Denver', facts: [] }], [compact(P.festival)], undefined, CAL, h);
    const el = resultsAnswer(ev.cards, ev.pick, { ...handlers, ...ev.handlers });
    document.body.append(el);
    const tickets = links(el).find((a) => a.textContent?.startsWith('Get tickets'))!;
    expect(click(tickets)).toBe(false);
    expect(handlers.allow).toHaveBeenCalledWith(tickets.getAttribute('href'));
    expect(h.went).toHaveLength(0);
  });
});

describe('the player’s page link', () => {
  let fake: FakeMedia;
  beforeEach(() => void (fake = installFakeMedia()));
  afterEach(() => fake.restore());

  const item: MediaModel = {
    id: 'urn:tide', kind: 'video', access: 'free', title: 'The tide comes in',
    sources: [{ src: 'https://media.example/videos/tide.mp4', type: 'video/mp4' }], page: 'https://media.example/videos/tide.html',
  };

  it('opens only past the check', () => {
    const shell = document.createElement('div');
    document.body.append(shell);
    const root = shell.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="statusline"></div>';
    const allow = vi.fn(() => false);
    const c = new MediaController({ root, before: root.querySelector('.statusline')!, allow });
    c.play(item);
    expect(click(c.dock.page)).toBe(false);
    expect(allow).toHaveBeenCalledWith(item.page);
    allow.mockReturnValue(true);
    expect(click(c.dock.page)).toBe(true);
  });
});

describe('in the element', () => {
  function mount(): any {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    el.setAttribute('discover', 'false');
    el.setAttribute('link-origins', PEOPLE);
    document.body.append(el);
    return el;
  }

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('a video’s Watch elsewhere asks first, as a link in the reply does, and is reported as an nxis-guardrail decision', async () => {
    const el = mount();
    el.open();
    await el._guard();
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    const heard: GuardrailDecision[] = [];
    el.addEventListener('nxis-guardrail', (e: CustomEvent) => heard.push(e.detail));
    const box = citeCards(citeViews(answer, new Set(), el._linkPolicy()), el._citeHandlers());
    el.shadowRoot.append(box);
    const [watch, theirs] = links(box);

    expect(click(watch)).toBe(false);
    expect(ask).toHaveBeenCalledWith("Open www.youtube.com? It's another site, not this one.");
    expect(heard.at(-1)).toEqual({ stage: 'output', rule: 'output/navigation', action: 'confirm', severity: 'info' });
    ask.mockReturnValue(true);
    expect(click(watch)).toBe(true);
    // A link-origins origin opens at once.
    ask.mockClear();
    expect(click(theirs)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('a profile the guardrails narrow out of link-origins asks first', async () => {
    const el = mount();
    el.guardrails = { output: { onlyOrigins: [] } };
    el.open();
    await el._guard();
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    const box = citeCards(citeViews(answer, new Set(), el._linkPolicy()), el._citeHandlers());
    el.shadowRoot.append(box);
    expect(click(links(box)[1])).toBe(false);
    expect(ask).toHaveBeenCalledWith("Open people.example? It's another site, not this one.");
  });

  it('a search result’s "Their page" and the legacy cards’ "Open page" are checked; before the guardrails load, nothing opens', async () => {
    const el = mount();
    const item = { kind: 'results', note: '1 result', cards: [{ title: 'Elsewhere', rows: [], page: { url: 'https://elsewhere.example/x', label: 'Elsewhere' } }] };
    // Not loaded yet: refused, fail closed.
    const early = el._resultsElLegacy(item);
    el.shadowRoot.append(early);
    expect(click(early.querySelector('a.rc-open'))).toBe(false);

    el.open();
    await el._guard();
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    const legacy = el._resultsElLegacy(item);
    el.shadowRoot.append(legacy);
    expect(click(legacy.querySelector('a.rc-open'))).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    // A javascript: address never opens, and is never asked about.
    const bad = el._resultsElLegacy({ ...item, cards: [{ ...item.cards[0], page: { url: 'javascript:alert(1)', label: 'x' } }] });
    el.shadowRoot.append(bad);
    expect(click(bad.querySelector('a.rc-open'))).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('a profile card’s link chips (profiles="cards")', () => {
  const dana: AnswerCard = {
    title: 'Dana Kim',
    facts: ['Tankless water heaters'],
    icons: ['wrench'],
    shape: 'person',
    links: ['https://www.linkedin.com/in/dana-kim-example', 'http://insecure.example/dana', 'https://angi.example/copperline'],
  };

  it('open only past the check, in a new tab with no opener or referrer, and never an http address', () => {
    const handlers = handlersWith(() => false);
    const box = resultsAnswer([dana], undefined, handlers);
    document.body.append(box);
    const chips = [...box.querySelectorAll<HTMLAnchorElement>('a.ra-chip')];
    expect(chips.map((a) => a.textContent)).toEqual(['linkedin.com', 'angi.example']);
    expect(chips.map((a) => [a.target, a.rel])).toEqual([
      ['_blank', 'noopener noreferrer'],
      ['_blank', 'noopener noreferrer'],
    ]);
    expect(click(chips[0])).toBe(false);
    expect(handlers.allow).toHaveBeenCalledWith('https://www.linkedin.com/in/dana-kim-example');
  });

  it('allowed, they open', () => {
    const box = resultsAnswer([dana], undefined, handlersWith(() => true));
    document.body.append(box);
    expect(click(box.querySelector('a.ra-chip')!)).toBe(true);
  });
});
