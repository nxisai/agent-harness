// @vitest-environment happy-dom
/**
 * Profile cards in the element (`profiles="cards"`): a team member's ProfilePage is kept in results and drawn as the
 * person, with their photo, credential, facts with icons, link chips and a button named for them. Without the
 * attribute, cards draw exactly as they did.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
import SHARED from '../spec/profile-records.json';

type Obj = Record<string, unknown>;
const BUSINESS = SHARED.business as Obj;
const CASE = Object.fromEntries(SHARED.cases.map((c) => [c.id, c.record as Obj]));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

async function mount(attrs: Record<string, string>, records: Obj[]): Promise<any> {
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const el = document.createElement('nxis-agent') as any;
  el.setAttribute('preload', 'none');
  el.setAttribute('discover', 'false');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  // The profile cards' chunk starts loading as the element connects; the results here come at once.
  if (attrs.profiles === 'cards') await el._loadProfiles();
  const item = el._buildResultsItem({ name: 'nxis_query' }, { structuredContent: { results: records } });
  el._active().items.push(item);
  el._renderThread();
  return el;
}

const thread = (el: any): HTMLElement => el.shadowRoot.querySelector('.thread');
const names = (el: any) => [...thread(el).querySelectorAll('.ra-who strong')].map((s) => s.textContent);
/** The thread's markup without the ids drawn fresh each time. */
const markup = (el: any) => thread(el).innerHTML.replace(/\bra-(?:m|\d+)-[a-z0-9]{5}\b/g, 'ra-id');

describe('profiles="cards"', () => {
  const team = [CASE['person-everything'], CASE['two-subjects'], CASE['http-image'], BUSINESS];

  it('keeps team profiles in the results and names each by the person, never the page title', async () => {
    vi.useFakeTimers({ now: new Date(SHARED.now), toFake: ['Date'] });
    const el = await mount({ profiles: 'cards' }, team);
    expect(names(el)).toEqual(['Dana Kim', 'Marcus Reyes', 'Priya Shah', 'Copperline Home Services']);
    expect(thread(el).textContent).not.toMatch(/About Dana Kim \|/);
    expect(el._active().items.at(-1).cards.slice(0, 3).map((c: any) => c.type)).toEqual(['Team', 'Team', 'Team']);
  });

  it("draws the first person open: round https photo, job and employer, credential and tenure, facts with icons, chips, Book with Dana", async () => {
    vi.useFakeTimers({ now: new Date(SHARED.now), toFake: ['Date'] });
    const el = await mount({ profiles: 'cards' }, team);
    const first = thread(el).querySelector('.ra-item')!;
    const img = first.querySelector('img.ra-avatar')!;
    expect(img.getAttribute('src')).toBe('https://copperline.example/team/dana-kim.jpg');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(img.classList.contains('round')).toBe(true);
    expect(first.querySelector('.ra-byline')!.textContent).toBe('Master plumber · Copperline Home Services');
    expect(first.querySelector('.ra-meta')!.textContent).toBe('Licensed · 12 years with the team');
    expect(first.querySelectorAll('.ra-iconic li svg')).toHaveLength(3);
    const chips = [...first.querySelectorAll<HTMLAnchorElement>('a.ra-chip')];
    expect(chips.map((a) => a.textContent)).toEqual(['linkedin.com', 'angi.com', 'yelp.com']);
    for (const a of chips) {
      expect(a.getAttribute('href')).toMatch(/^https:\/\//);
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
    const buttons = [...first.querySelectorAll('.ra-actions .ra-btn')].map((b) => b.textContent);
    expect(buttons).toEqual(['Book with Dana', 'Their page']);
    expect(thread(el).textContent).not.toMatch(/Verified|Updated/);
  });

  it('a person with an http photo gets initials on a round tile', async () => {
    const el = await mount({ profiles: 'cards' }, team);
    const priya = [...thread(el).querySelectorAll('.ra-row')].find((r) => r.textContent?.includes('Priya Shah'))!;
    const tile = priya.querySelector('.ra-avatar')!;
    expect(tile.tagName).toBe('SPAN');
    expect(tile.textContent).toBe('PS');
    expect(tile.classList.contains('round')).toBe(true);
  });

  it('an organization draws a square tile with its type and town; a page that names no one, the person outline', async () => {
    const el = await mount({ profiles: 'cards' }, [CASE.organization, CASE['no-main-entity'], BUSINESS]);
    const rows = [...thread(el).querySelectorAll('.ra-row')];
    const org = rows.find((r) => r.textContent?.includes('Plumber · Portland'))!;
    expect(org.querySelector('.ra-avatar')!.classList.contains('round')).toBe(false);
    // A page that names no one is still plumbing beside the business: drawn only when nothing else came back.
    expect(rows.some((r) => r.textContent?.includes('Meet our service coordinator'))).toBe(false);
    document.body.innerHTML = '';
    // The site's name, from the page's own title, is what comes off the end of the profile page's.
    document.title = 'Home | Copperline Home Services';
    const alone = await mount({ profiles: 'cards' }, [CASE['no-main-entity']]);
    const page = thread(alone).querySelector('.ra-row')!;
    expect(page.querySelector('strong')!.textContent).toBe('Meet our service coordinator');
    expect(page.querySelector('.ra-nobody svg')).not.toBeNull();
    expect(page.querySelector('.ra-byline')!.textContent).toBe('Profile page');
  });

  it("a press on the person's button asks for them by name", async () => {
    const el = await mount({ profiles: 'cards' }, team);
    const send = vi.spyOn(el, '_onSend').mockImplementation(async () => {});
    const book = [...thread(el).querySelectorAll<HTMLButtonElement>('.ra-actions button')].find((b) => b.textContent === 'Book with Dana')!;
    book.click();
    expect(el._els.input.value).toBe('Book an appointment with Dana Kim at Copperline Home Services');
    expect(send).toHaveBeenCalled();
  });

  it('a member page with no job, employer or topics stays plumbing', async () => {
    const el = await mount({ profiles: 'cards' }, [CASE['ungrounded-removed'], BUSINESS]);
    expect(names(el)).toEqual(['Copperline Home Services']);
  });
});

describe('before the profile cards have loaded', () => {
  it('draws as without the attribute, and the saved cards draw as profiles once their chunk is here', async () => {
    vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    el.setAttribute('discover', 'false');
    el.setAttribute('profiles', 'cards');
    document.body.append(el);
    const early = el._buildResultsItem({ name: 'nxis_query' }, { structuredContent: { results: [CASE['person-everything'], BUSINESS] } });
    expect(early.cards.map((c: any) => c.title)).toEqual(['Copperline Home Services']);
    await el._loadProfiles();
    const item = el._buildResultsItem({ name: 'nxis_query' }, { structuredContent: { results: [CASE['person-everything'], BUSINESS] } });
    el._active().items.push(item);
    el._renderThread();
    expect(names(el)).toEqual(['Dana Kim', 'Copperline Home Services']);
    // A conversation saved with profile cards, drawn by an element whose chunk hasn't loaded: drawn again once it has.
    document.body.innerHTML = '';
    const again = document.createElement('nxis-agent') as any;
    again.setAttribute('preload', 'none');
    again.setAttribute('discover', 'false');
    document.body.append(again);
    again._active().items.push(JSON.parse(JSON.stringify(item)));
    again._renderThread();
    await again._loadProfiles();
    await new Promise((r) => setTimeout(r, 0));
    expect(thread(again).querySelectorAll('.ra-iconic li svg path').length).toBeGreaterThan(0);
  });
});

describe('without the attribute', () => {
  it('draws exactly as before: profile pages are plumbing beside the business', async () => {
    const mixed = await mount({}, [CASE['person-everything'], CASE['two-subjects'], BUSINESS]);
    const html = markup(mixed);
    document.body.innerHTML = '';
    const alone = await mount({}, [BUSINESS]);
    expect(html).toBe(markup(alone));
    expect(html).not.toMatch(/ra-chip|ra-cred|ra-iconic|\bround\b|ra-nobody/);
  });

  it('profile pages alone are named by their page titles, on square tiles, with no CommunicateAction button', async () => {
    const page = { ...CASE['http-image'], potentialAction: { '@type': 'CommunicateAction' } };
    const el = await mount({ profiles: 'off' }, [CASE['person-everything'], page]);
    expect(names(el)).toEqual(['About Dana Kim | Copperline Home Services', 'Priya Shah | Copperline Home Services']);
    expect(thread(el).querySelector('.round, .ra-chip')).toBeNull();
    expect(thread(el).textContent).not.toMatch(/Book with|Contact/);
  });
});
