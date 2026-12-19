/**
 * A profile as its card draws it: the person or organization a ProfilePage is about, not the page.
 *
 * {@link profileOf} finds the subject ({@link profileSubject}: the page's `mainEntity`, or the record itself) and maps
 * it to the card's parts, in a fixed order: the name, the line under it, the tile, a meta line (the credential's
 * category and how long they have been with the team), up to three facts with their icons, link chips for where
 * else they are, and two buttons. Every part comes from the record; nothing is inferred to fill a gap, and the
 * credential is the site's own claim, worded by its category, never "Verified".
 *
 * Drawn only with `profiles="cards"` on the element; without it, cards are as they were.
 *
 * @module
 */
import { archetype, compact, nameOf, profileSubject, prop, readableType, typesOf, type ProfileShape } from './entity.js';
import { actionCta, theirPage, type CardAction, type CardCtas } from './cta.js';
import { recordFacts, type RecordFacts } from './records.js';

type Obj = Record<string, unknown>;

/** A profile fact's icon: what they do, a credential, where they trained, what they belong to, the person outline. */
export type ProfileIcon = 'wrench' | 'badge' | 'cap' | 'briefcase' | 'user';

/** One fact line on a profile card. */
export interface ProfileFact {
  icon: ProfileIcon;
  text: string;
}

/** A profile, as its card draws it. */
export interface ProfileModel {
  shape: ProfileShape;
  /** The person or organization drawn; the page itself when it names no one. */
  subject: Obj;
  name: string;
  /** "Master plumber · Hatzel & Sons Plumbing", "Plumber · Portland", "Profile page". */
  line?: string;
  /** Their photo (or an organization's logo), https only. */
  image?: string;
  /** "Licensed", "Certified", or a degree's name: from the first credential's category. */
  credential?: string;
  /** "12 years with the team": only from a role's `startDate`. */
  tenure?: string;
  /** Up to three. */
  facts: ProfileFact[];
  /** Where else they are (`sameAs`): https URLs, up to three. */
  links: string[];
  /** Their page: the subject's `url`, else the page's. */
  url?: string;
}

/** What {@link profileOf} reads beside the record. */
export interface ProfileContext {
  /** Every record of the result, by `@id`: a `mainEntity` given by reference, the business a person works for. */
  index?: ReadonlyMap<string, Obj>;
  /** Every record of the result, for the site's business record. */
  records?: readonly Obj[];
  /** The site's own name, taken off a page title that ends with it. */
  siteName?: string;
  /** For tenure. */
  now?: Date;
}

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const https = (v: unknown): string | undefined => {
  const u = str(v);
  return u && /^https:\/\/[^\s/]+/i.test(u) ? u : undefined;
};
/** Names of a value that is a name, a Thing, or a list of either. */
const names = (v: unknown): string[] => list(v).map((x) => (typeof x === 'string' ? str(x) : nameOf(x))).filter((x): x is string => !!x);
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** A picture's https address: a URL, or an ImageObject's `url` or `contentUrl`. */
const imageUrl = (v: unknown): string | undefined => {
  for (const x of list(v)) {
    const u = https(typeof x === 'string' ? x : prop(x, 'url') ?? prop(x, 'contentUrl'));
    if (u) return u;
  }
  return undefined;
};

/** An address's host as a person reads it: "linkedin.com". */
export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** A school is never the employer. */
const SCHOOL = /(School|CollegeOrUniversity|EducationalOrganization)$/;

/**
 * The organizations a person works for, each with the role around it when there is one. With no `worksFor` at all,
 * the affiliations that name an organization that is not a school, as a Person written from its schema.org properties often puts its employer
 * there. Every renderer of spec/profile-records.json reads them in the same order.
 */
function employers(subject: Obj): { org: Obj | string; role?: Obj }[] {
  const works = list(subject.worksFor).filter(Boolean);
  if (!works.length) {
    return list(subject.affiliation).flatMap((a): { org: Obj | string }[] =>
      (typeof a === 'string' && str(a)) || (isObj(a) && !!str(a.name) && !typesOf(a).some((t) => SCHOOL.test(t))) ? [{ org: a as Obj | string }] : [],
    );
  }
  return works.flatMap((w): { org: Obj | string; role?: Obj }[] => {
    if (typeof w === 'string') return str(w) ? [{ org: w }] : [];
    if (!isObj(w)) return [];
    // An OrganizationRole holds the organization in its own `worksFor`.
    const inner = list(w.worksFor)[0];
    if (typesOf(w).some((t) => /Role$/.test(t)) || (inner !== undefined && !w.name)) {
      return inner !== undefined && (isObj(inner) || typeof inner === 'string') ? [{ org: inner, role: w }] : [];
    }
    return [{ org: w }];
  });
}

/** The words a credential's category gives the badge: "Licensed", "Certified", a degree's own name; else none. */
function credentialWord(cred: unknown): string | undefined {
  if (!isObj(cred)) return undefined;
  const cat = list(prop(cred, 'credentialCategory'))
    .map((c) => (typeof c === 'string' ? c : str(prop(c, 'name')) ?? str(prop(c, 'termCode')) ?? ''))
    .join(' ')
    .toLowerCase();
  if (/licen[cs]/.test(cat)) return 'Licensed';
  if (/certif/.test(cat)) return 'Certified';
  if (/degree|diploma/.test(cat)) return str(prop(cred, 'name'));
  return undefined;
}

/** "12 years with the team", from a role's `startDate`; nothing under a year, or with no date. */
function tenureOf(subject: Obj, now: Date): string | undefined {
  for (const { role } of employers(subject)) {
    const start = role && str(prop(role, 'startDate'));
    const t = start ? Date.parse(start.length === 4 ? `${start}-01-01` : start) : NaN;
    if (!Number.isFinite(t)) continue;
    const years = Math.floor((now.getTime() - t) / (365.25 * 24 * 3600 * 1000));
    if (years >= 1) return `${years} year${years === 1 ? '' : 's'} with the team`;
  }
  return undefined;
}

const SPECIFIC = (t: string): boolean => !/^(Organization|LocalBusiness|Thing|Corporation)$/.test(t);

/** The site's own business record for an organization: the record of the same `@id` or `url`. */
function businessFor(subject: Obj, records: readonly Obj[]): Obj | undefined {
  const id = str(subject['@id']);
  const url = str(subject.url);
  const bare = (u?: string) => u?.replace(/[#?].*$/, '').replace(/\/$/, '');
  return records.find(
    (r) => r !== subject && !typesOf(r).some((t) => /Page$/.test(t)) && ((id && str(r['@id']) === id) || (url && bare(str(r.url)) === bare(url))),
  );
}

/** An organization's line: its type in words when more specific than Organization, then its town. */
function orgLine(subject: Obj, business: Obj | undefined): string | undefined {
  const typeIn = (o?: Obj) => typesOf(o).find(SPECIFIC);
  const town = (o?: Obj) => str(prop(prop(o, 'address'), 'addressLocality'));
  const kind = readableType(typeIn(subject) ?? typeIn(business));
  return [kind, town(subject) ?? town(business)].filter(Boolean).join(' · ') || undefined;
}

/** A page's name with the site's own name taken off its end: "About Dana | Hatzel & Sons Plumbing" → "About Dana". */
function pageName(page: Obj, siteNames: string[]): string {
  const name = str(page.name) ?? str(page.headline) ?? 'Profile';
  const m = /^(.*\S)\s+[|\-–—]\s+(.+)$/.exec(name);
  return m && siteNames.some((s) => s.toLowerCase() === m[2].trim().toLowerCase()) ? m[1] : name;
}

/** Up to three fact lines, in order: what they do, then proof (credentials, schooling, memberships). */
function factsOf(subject: Obj, employer: string | undefined): ProfileFact[] {
  const facts: ProfileFact[] = [];
  const knows = names(subject.knowsAbout);
  if (knows.length) facts.push({ icon: 'wrench', text: knows.slice(0, 4).join(', ') });
  const creds = names(subject.hasCredential);
  if (creds.length) facts.push({ icon: 'badge', text: creds.join(', ') });
  const alumni = names(subject.alumniOf);
  if (alumni.length) facts.push({ icon: 'cap', text: alumni.join(', ') });
  // Membership of the business they work for says nothing new.
  const member = names(subject.memberOf).filter((n) => n.toLowerCase() !== employer?.toLowerCase());
  if (member.length) facts.push({ icon: 'briefcase', text: member.join(', ') });
  return facts.slice(0, 3);
}

/**
 * The card for a profile record, or undefined for a record that is no profile (see {@link profileSubject}).
 *
 * @param record - The record, compact (see {@link compact}).
 */
export function profileOf(record: Obj, ctx: ProfileContext = {}): ProfileModel | undefined {
  const about = profileSubject(record, ctx.index);
  if (!about) return undefined;
  const { shape, page } = about;
  const subject = compact(about.subject);
  const records = ctx.records ?? [];
  const links = list(subject.sameAs)
    .map(https)
    .filter((u): u is string => !!u)
    .filter((u, i, all) => all.findIndex((x) => hostOf(x) === hostOf(u)) === i)
    .slice(0, 3);
  const url = [subject.url, page?.url].map((u) => str(u)).find((u) => u && /^https?:\/\//i.test(u));
  const desc = str(subject.description);

  if (shape === 'page') {
    const business = records.find((r) => archetype(r) === 'place');
    const siteNames = [ctx.siteName, nameOf(prop(page, 'isPartOf')), nameOf(prop(page, 'publisher')), str(business?.name)].filter((s): s is string => !!s);
    return {
      shape,
      subject,
      name: pageName(subject, siteNames),
      line: 'Profile page',
      facts: desc ? [{ icon: 'user', text: clip(desc, 160) }] : [],
      links: [],
      ...(url ? { url } : {}),
    };
  }

  const name = str(subject.name)!;
  const jobs = employers(subject);
  const employer = jobs.map((j) => (typeof j.org === 'string' ? str(j.org) : nameOf(j.org))).find(Boolean);
  const job = str(subject.jobTitle) ?? jobs.map((j) => str(prop(j.role, 'roleName'))).find(Boolean);
  const line = shape === 'person' ? [job, employer].filter(Boolean).join(' · ') || undefined : orgLine(subject, businessFor(subject, records));
  const image = imageUrl(subject.image) ?? (shape === 'org' ? imageUrl(subject.logo) : undefined);
  const credential = credentialWord(list(subject.hasCredential)[0]);
  const tenure = shape === 'person' ? tenureOf(subject, ctx.now ?? new Date()) : undefined;
  let facts = factsOf(subject, employer);
  // The description only when nothing else says what they do or backs it.
  if (!facts.length && !links.length && desc) facts = [{ icon: 'user', text: clip(desc, 160) }];
  return {
    shape,
    subject,
    name,
    ...(line ? { line } : {}),
    ...(image ? { image } : {}),
    ...(credential ? { credential } : {}),
    ...(tenure ? { tenure } : {}),
    facts,
    links,
    ...(url ? { url } : {}),
  };
}

// ── Actions ─────────────────────────────────────────────────────────────────

const actionType = (a: Obj): string => String(list(a['@type'])[0] ?? '').replace(/^.*[/#:]/, '');
const actionsOf = (o: Obj | undefined): Obj[] => list(o?.potentialAction).filter(isObj);

/** The input names an action declares: its fields (`nxis:input`) and schema.org's `*-input` annotations. */
function inputNames(a: Obj): string[] {
  const fields = list(a['nxis:input'] ?? a['https://nxis.ai/ns#input'] ?? a.input)
    .map((f) => (isObj(f) ? str(prop(f, 'valueName')) : undefined))
    .filter((n): n is string => !!n);
  return [...fields, ...Object.keys(a).filter((k) => /-input$/.test(k))].map((n) => n.toLowerCase().replace(/[^a-z]+/g, ' '));
}

const STAFF = /\b(staff|stylist|technician|tech|provider|practitioner|employee|team member|specialist|therapist|barber|person|with)\b/;
const NOTE = /\b(note|notes|message|comment|comments|details|instructions)\b/;

/** Whether a booking can carry the person: it lets the visitor choose whom, or carries a note. */
const carriesPerson = (a: Obj): boolean => inputNames(a).some((n) => STAFF.test(n) || NOTE.test(n));

/** A first name to put in a button: `givenName`, else the first word that isn't a title. */
const firstName = (subject: Obj, name: string): string =>
  str(subject.givenName) ?? name.split(/\s+/).find((w) => !/^(dr|mr|mrs|ms|mx|prof|rev)\.?$/i.test(w)) ?? name;

/** The record a person's business is, among the results: the one they work for, by `@id`, `url` or name. */
function employerRecord(subject: Obj, ctx: ProfileContext): { record?: Obj; name?: string } {
  for (const { org } of employers(subject)) {
    const name = typeof org === 'string' ? str(org) : nameOf(org);
    if (isObj(org) && actionsOf(org).length) return { record: org, name };
    const id = isObj(org) ? str(org['@id']) : undefined;
    const found =
      (id && ctx.index?.get(id)) ||
      (ctx.records ?? []).find((r) => !typesOf(r).some((t) => /Page$/.test(t) || t === 'Person') && ((isObj(org) && businessFor(org, [r])) || (name && str(r.name)?.toLowerCase() === name.toLowerCase())));
    if (found || name) return { ...(found ? { record: found } : {}), ...(name ? { name } : {}) };
  }
  return {};
}

/**
 * A person's primary button: their own action (or their page's), named for them; else the business's ScheduleAction
 * or AskAction, borrowed; else a CommunicateAction, "Contact". A borrowed booking names the person in its button only
 * when it can carry them (a staff choice, or a note), else "Book a visit"; its message always names them, so the
 * booking can carry the preference. Borrowing never adds an action the business doesn't publish.
 */
function personAction(m: ProfileModel, page: Obj | undefined, ctx: ProfileContext): CardAction | undefined {
  const first = firstName(m.subject, m.name);
  const own = [...actionsOf(m.subject), ...actionsOf(page)];
  const find = (acts: Obj[], t: string) => acts.find((a) => actionType(a) === t);
  if (find(own, 'ScheduleAction')) return { label: `Book with ${first}`, message: `Book an appointment with ${m.name}` };
  if (find(own, 'AskAction')) return { label: `Ask ${first} a question`, message: `Ask ${m.name} a question` };
  const mine = actionCta({ potentialAction: own }, m.name, { communicate: true });
  if (mine) return mine;
  const biz = employerRecord(m.subject, ctx);
  const theirs = actionsOf(biz.record);
  const at = biz.name ? ` at ${biz.name}` : '';
  const schedule = find(theirs, 'ScheduleAction');
  if (schedule) return { label: carriesPerson(schedule) ? `Book with ${first}` : 'Book a visit', message: `Book an appointment with ${m.name}${at}` };
  if (find(theirs, 'AskAction')) return { label: `Ask ${first} a question`, message: `Ask ${m.name}${at} a question` };
  if (find(theirs, 'CommunicateAction')) return { label: 'Contact', message: `Contact ${m.name}${at}` };
  return undefined;
}

/**
 * A profile card's two buttons: the primary action (a person's, named for them; an organization's own, with its
 * standard label) and "Their page". A page that names no one has only "Their page".
 */
export function profileCtas(m: ProfileModel, record: Obj, ctx: ProfileContext = {}): CardCtas | undefined {
  const page = m.subject === record ? undefined : record;
  const action =
    m.shape === 'person'
      ? personAction(m, page, ctx)
      : m.shape === 'org'
      ? actionCta({ potentialAction: [...actionsOf(m.subject), ...actionsOf(page), ...actionsOf(businessFor(m.subject, ctx.records ?? []))] }, m.name, { communicate: true })
      : undefined;
  const lead = action ? { kind: 'ask' as const, ...action } : m.url ? theirPage(m.url) : undefined;
  if (!lead) return undefined;
  return { lead, ...(action && m.url ? { secondary: theirPage(m.url) } : {}) };
}

// ── For the model ───────────────────────────────────────────────────────────

/**
 * A profile's facts for comparing and for checking a recommendation, read from the subject: its name, job, what it
 * knows about, its credentials, schooling and memberships. Any other record reads as {@link recordFacts} reads it.
 * The key stays the record's own.
 */
export function subjectFacts(record: Obj, now?: Date, ctx: ProfileContext = {}): RecordFacts {
  const own = recordFacts(record, now);
  const m = profileOf(compact(record), { ...ctx, now });
  if (!m || m.shape === 'page') return own;
  const facts = recordFacts(m.subject, now);
  const extra = (icon: ProfileIcon) => m.facts.filter((f) => f.icon === icon).map((f) => f.text);
  return {
    ...facts,
    key: own.key,
    name: m.name,
    ...(m.line ? { role: m.line } : {}),
    credentials: [...extra('badge'), ...(m.credential ? [m.credential] : [])],
    alumni: extra('cap'),
    memberOf: extra('briefcase'),
  };
}
