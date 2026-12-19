/**
 * A profile is drawn as the person or organization it is about (profileOf), checked against the shared test records
 * (spec/profile-records.json) every renderer reads; its buttons are named for the person; and a recommendation's
 * reasons are the subject's.
 */
import { describe, expect, it } from 'vitest';
import { compact, idIndex, profileSubject } from '../src/harness/entity';
import { profileCtas, profileOf, subjectFacts, type ProfileContext } from '../src/harness/profile';
import { recordFacts } from '../src/harness/records';
import { actionCta } from '../src/harness/cta';
import { recommend } from '../src/harness/recommend';
import type { ModelProvider } from '../src/providers/types';
import SHARED from '../spec/profile-records.json';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The sha256 of spec/profile-records.json. Each renderer that keeps a verbatim copy pins the same value, so a change to
 * the shared records changes it everywhere, together.
 */
const SHARED_PROFILE_RECORDS_SHA256 = '5fc2d1a4c938f22f0961ba74565e04ac9fa0a8b2593e7f3831d2db97b408d8e4';

type Obj = Record<string, unknown>;
const NOW = new Date(SHARED.now);
const BUSINESS = SHARED.business as Obj;
const CASES = Object.fromEntries(SHARED.cases.map((c) => [c.id, c.record as Obj]));
const ctxFor = (...records: Obj[]): ProfileContext => {
  const all = [...records, BUSINESS].map((r) => compact(r));
  return { index: idIndex(all), records: all, siteName: 'Copperline Home Services', now: NOW };
};
const model = (id: string, ctx = ctxFor(CASES[id])) => profileOf(compact(CASES[id]), ctx)!;

describe('the shared test records', () => {
  it('has every case the stories list', () => {
    expect(SHARED.cases.map((c) => c.id)).toEqual([
      'person-everything',
      'person-name-only',
      'organization',
      'no-main-entity',
      'id-only-main-entity',
      'two-subjects',
      'http-image',
      'ungrounded-removed',
      'person-affiliation-employer',
      'person-affiliation-school',
      'person-works-for-over-affiliation',
    ]);
  });

  it('is the copy other renderers pin: update the checksum here and in each copy together', () => {
    const bytes = readFileSync(fileURLToPath(new URL('../spec/profile-records.json', import.meta.url)));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(SHARED_PROFILE_RECORDS_SHA256);
  });

  for (const c of SHARED.cases) {
    it(`${c.id}: name, shape, line and credential as every renderer draws them`, () => {
      const m = model(c.id);
      expect(m.name).toBe(c.expect.name);
      expect(m.shape).toBe(c.expect.shape);
      expect(m.line ?? null).toBe(c.expect.line);
      expect(m.credential ?? null).toBe(c.expect.credential);
      // The membership line, where a case gives it: a membership that names the employer is not shown.
      if ('member' in c.expect) expect(m.facts.find((f) => f.icon === 'briefcase')?.text ?? null).toBe(c.expect.member);
    });
  }
});

describe('profileSubject', () => {
  it('is the record itself for a Person or an Organization, and nothing for other records', () => {
    expect(profileSubject({ '@type': 'Person', name: 'Dana' })?.shape).toBe('person');
    expect(profileSubject({ '@type': 'Organization', name: 'Acme' })?.shape).toBe('org');
    expect(profileSubject({ '@type': 'Plumber', name: 'Acme' })).toBeUndefined();
    expect(profileSubject({ '@type': 'WebPage', name: 'Home' })).toBeUndefined();
  });

  it('finds a mainEntity given by @id among the results, and reads full IRIs', () => {
    const person = { '@id': 'https://copperline.example/team/marcus#person', '@type': 'https://schema.org/Person', name: 'Marcus Reyes' };
    const about = profileSubject(CASES['id-only-main-entity'], idIndex([person]));
    expect(about?.shape).toBe('person');
    expect(about?.subject.name).toBe('Marcus Reyes');
  });

  it('falls back to the page for a subject with no name', () => {
    expect(profileSubject({ '@type': 'ProfilePage', name: 'X', mainEntity: { '@type': 'Person' } })?.shape).toBe('page');
  });
});

describe('profileOf', () => {
  it('draws a person from everything they publish: the photo, tenure, three facts with icons, three https chips', () => {
    const m = model('person-everything');
    expect(m.image).toBe('https://copperline.example/team/dana-kim.jpg');
    expect(m.tenure).toBe('12 years with the team');
    expect(m.facts).toEqual([
      { icon: 'wrench', text: 'Tankless water heaters, Repiping, Gas lines, Water softeners' },
      { icon: 'badge', text: 'Master Plumber License, State of Oregon' },
      { icon: 'cap', text: 'Portland Community College' },
    ]);
    expect(m.links).toEqual([
      'https://www.linkedin.com/in/dana-kim-example',
      'https://www.angi.com/companylist/us/or/portland/copperline.htm',
      'https://www.yelp.com/biz/copperline-example',
    ]);
    expect(m.url).toBe('https://copperline.example/team/dana-kim');
  });

  it('never says "Updated", and has no tenure without a role start date', () => {
    for (const c of SHARED.cases) {
      const m = model(c.id);
      expect(JSON.stringify(m)).not.toMatch(/Updated|Verified/);
      if (c.id !== 'person-everything') expect(m.tenure).toBeUndefined();
    }
  });

  it('a membership of their own employer says nothing new; another one is a briefcase fact', () => {
    const dana = compact(CASES['person-everything']);
    const main = { ...(dana.mainEntity as Obj), knowsAbout: undefined };
    const m = profileOf({ ...dana, mainEntity: main }, ctxFor())!;
    expect(m.facts.map((f) => [f.icon, f.text])).toEqual([
      ['badge', 'Master Plumber License, State of Oregon'],
      ['cap', 'Portland Community College'],
      ['briefcase', 'Oregon Plumbing Contractors Association'],
    ]);
  });

  it('an http photo is no photo, and a person with nothing has no line, no facts and no chips', () => {
    expect(model('http-image').image).toBeUndefined();
    const sam = model('person-name-only');
    expect(sam).toMatchObject({ facts: [], links: [] });
    expect(sam.line).toBeUndefined();
  });

  it('an organization: a square tile, its logo, the line from the site business record, and no line without one', () => {
    const org = model('organization');
    expect(org.image).toBe('https://copperline.example/logo.png');
    const alone = profileOf(compact(CASES.organization), { now: NOW })!;
    expect(alone.line).toBeUndefined();
  });

  it('a page that names no one: its name without the site suffix, "Profile page", its description cut at 160', () => {
    const m = model('no-main-entity');
    expect(m.facts).toHaveLength(1);
    expect(m.facts[0].icon).toBe('user');
    expect(m.facts[0].text.length).toBeLessThanOrEqual(160);
    expect(m.facts[0].text.endsWith('…')).toBe(true);
    expect(m.links).toEqual([]);
  });

  it('the description only when nothing else says what they do or where they are', () => {
    expect(model('ungrounded-removed').facts).toEqual([]);
    expect(model('ungrounded-removed').links).toEqual(['https://www.linkedin.com/in/lee-park-example']);
    const bio = profileOf({ '@type': 'Person', name: 'Lee Park', description: 'Lee joined the team this year.' }, { now: NOW })!;
    expect(bio.facts).toEqual([{ icon: 'user', text: 'Lee joined the team this year.' }]);
  });
});

describe('profileCtas', () => {
  const ctasOf = (id: string, ctx = ctxFor(CASES[id])) => profileCtas(model(id, ctx), compact(CASES[id]), ctx);

  it("borrows the business's booking, named for the person when it carries a note, with their name in the message", () => {
    expect(ctasOf('person-everything')).toEqual({
      lead: { kind: 'ask', label: 'Book with Dana', message: 'Book an appointment with Dana Kim at Copperline Home Services' },
      secondary: { kind: 'open', label: 'Their page', url: 'https://copperline.example/team/dana-kim', intent: 'navigate' },
    });
  });

  it('"Book a visit" when the booking can carry neither a staff choice nor a note', () => {
    const plain = { ...BUSINESS, potentialAction: [{ '@type': 'ScheduleAction' }] };
    const all = [CASES['person-everything'], plain].map((r) => compact(r));
    const ctx = { index: idIndex(all), records: all, now: NOW };
    expect(profileCtas(profileOf(all[0], ctx)!, all[0], ctx)?.lead).toEqual({
      kind: 'ask',
      label: 'Book a visit',
      message: 'Book an appointment with Dana Kim at Copperline Home Services',
    });
    const staff = { ...BUSINESS, potentialAction: [{ '@type': 'ScheduleAction', 'technician-input': 'required' }] };
    const all2 = [CASES['person-everything'], staff].map((r) => compact(r));
    const ctx2 = { index: idIndex(all2), records: all2, now: NOW };
    expect(profileCtas(profileOf(all2[0], ctx2)!, all2[0], ctx2)?.lead).toMatchObject({ label: 'Book with Dana' });
  });

  it('a question, then CommunicateAction "Contact", when the business publishes no booking', () => {
    const ask = { ...BUSINESS, potentialAction: { '@type': 'AskAction' } };
    const talk = { ...BUSINESS, potentialAction: { '@type': 'CommunicateAction' } };
    for (const [biz, label, message] of [
      [ask, 'Ask Dana a question', 'Ask Dana Kim at Copperline Home Services a question'],
      [talk, 'Contact', 'Contact Dana Kim at Copperline Home Services'],
    ] as const) {
      const all = [CASES['person-everything'], biz].map((r) => compact(r));
      const ctx = { index: idIndex(all), records: all, now: NOW };
      expect(profileCtas(profileOf(all[0], ctx)!, all[0], ctx)?.lead).toEqual({ kind: 'ask', label, message });
    }
  });

  it("the person's own action wins over the business's", () => {
    const own = { '@type': 'Person', name: 'Dana Kim', url: 'https://copperline.example/team/dana-kim', worksFor: { name: 'Copperline Home Services' }, potentialAction: { '@type': 'ScheduleAction' } };
    const ctx = ctxFor(own);
    expect(profileCtas(profileOf(own, ctx)!, own, ctx)?.lead).toEqual({ kind: 'ask', label: 'Book with Dana', message: 'Book an appointment with Dana Kim' });
  });

  it('no action anywhere: "Their page" only', () => {
    expect(ctasOf('http-image', { now: NOW })).toEqual({ lead: { kind: 'open', label: 'Their page', url: 'https://copperline.example/team/priya', intent: 'navigate' } });
    expect(ctasOf('no-main-entity')).toEqual({ lead: { kind: 'open', label: 'Their page', url: 'https://copperline.example/team/coordinator', intent: 'navigate' } });
  });

  it("an organization gets the business's own button, as the business's card draws it", () => {
    // The map's order decides between the business's actions: AskAction ("Contact") before ScheduleAction.
    expect(ctasOf('organization')?.lead).toEqual({ kind: 'ask', ...actionCta(BUSINESS, 'Copperline Home Services') });
    const booking = { ...BUSINESS, potentialAction: { '@type': 'ScheduleAction' } };
    const all = [CASES.organization, booking].map((r) => compact(r));
    const ctx = { index: idIndex(all), records: all, now: NOW };
    expect(profileCtas(profileOf(all[0], ctx)!, all[0], ctx)?.lead).toEqual({ kind: 'ask', label: 'Book an appointment', message: 'Book an appointment at Copperline Home Services' });
  });
});

describe('a recommendation of a profile', () => {
  const records = [CASES['person-everything'], CASES['two-subjects']];

  it("reads the subject's facts, keeping the page's key", () => {
    const f = subjectFacts(records[0], NOW, ctxFor(...records));
    expect(f.name).toBe('Dana Kim');
    expect(f.key).toBe('https://copperline.example/team/dana-kim#page');
    expect(f.knows).toContain('Tankless water heaters');
    expect(f.role).toBe('Master plumber · Copperline Home Services');
    expect(recordFacts(records[0], NOW).name).toBe('About Dana Kim | Copperline Home Services');
  });

  const provider = (reason: string): ModelProvider =>
    ({
      id: 'fake',
      complete: async () => ({ text: '', call: { name: 'recommend', args: { pick: 1, lead: 'Dana Kim handles tankless installs.', reasons: [reason] } } }),
    }) as unknown as ModelProvider;

  it('keeps a reason the person backs only when profiles are on', async () => {
    const req = { provider: provider('Specializes in tankless water heaters'), goal: 'who would fix a tankless water heater?', records, now: NOW };
    expect(await recommend(req)).toBeNull();
    const pick = await recommend({ ...req, profiles: true });
    expect(pick).toMatchObject({ index: 0, reasons: ['Specializes in tankless water heaters'], lead: 'Dana Kim handles tankless installs.' });
  });
});
