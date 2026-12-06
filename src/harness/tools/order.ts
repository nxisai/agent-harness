/**
 * Quantity forms: a pass or ticket form whose fields are how many of each kind to order.
 *
 * Such a form usually starts every quantity at 0, and taken as it stands it orders nothing. So a call to one is
 * never proposed with every quantity at 0: a kind that can't be had (sold out, by the event's offers or by the form
 * itself) is left out, the one kind left is proposed as 1, and with several to choose from the visitor is asked
 * which. A card for it can't be sent until at least one is more than 0.
 *
 * @module
 */
import { samePage } from './site-actions.js';
import type { JsonSchema } from '../../types.js';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A field named for a quantity: `qty_plus`, `quantity`, `tickets_qty`. */
const QTY_NAME = /^(?:qty|quantity|quantities)(?:[_-]|$)|[_-](?:qty|quantity)$/i;
/** A label that counts passes or tickets: "Number of Plus passes". */
const QTY_LABEL = /^(?:the\s+)?(?:number|quantity|count)\s+of\b.*\b(?:pass|passes|tickets?|seats?|admissions?|spots?|places?)$/i;

/**
 * Whether a field is one of a quantity form's quantities: a number field named or labelled as how many of
 * something to order.
 *
 * @param name - The field's name.
 * @param schema - Its JSON Schema.
 */
export function isQuantityField(name: string, schema: JsonSchema | undefined): boolean {
  const type = schema?.type;
  if (type !== 'integer' && type !== 'number') return false;
  if (typeof schema?.minimum === 'number' && schema.minimum > 0) return false;
  const label = typeof schema?.description === 'string' ? schema.description.trim() : '';
  return QTY_NAME.test(name) || QTY_LABEL.test(label);
}

/** The quantity fields of a schema, in its order. */
export function quantityFields(schema: JsonSchema): string[] {
  return Object.entries(schema.properties ?? {})
    .filter(([name, prop]) => isQuantityField(name, prop))
    .map(([name]) => name);
}

/** A value that orders something: a number above 0. */
export const ordersSome = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && v !== false && Number(v) > 0;

/** What a quantity field is called to a person: its label without "Number of", else its name in words. */
export function quantityLabel(name: string, schema: JsonSchema | undefined): string {
  const label = typeof schema?.description === 'string' && schema.description.trim()
    ? schema.description.trim()
    : name.replace(/^(?:qty|quantity)[_-]/i, '').replace(/[_-]+/g, ' ');
  const words = label.replace(/^(?:the\s+)?(?:number|quantity|count)\s+of\s+/i, '').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ── what can't be had ───────────────────────────────────────────────────────

/** Offers seen in the site's records this page, by the record they belong to. */
let seen: Obj[] = [];

/**
 * Keep the offers of records a read returned (an event and its passes), so a form for that event can leave out
 * what is sold out.
 *
 * @param records - Records as a read returned them.
 */
export function rememberOffers(records: Obj[]): void {
  const withOffers = records.filter((r) => isObj(r) && (r.offers ?? r['https://schema.org/offers']) !== undefined);
  if (!withOffers.length) return;
  // The newest first, and not without end.
  seen = [...withOffers, ...seen].slice(0, 200);
}

/** Forget the offers kept by {@link rememberOffers}. For tests. */
export function forgetOffers(): void {
  seen = [];
}

const SCHEMA_NS = 'https://schema.org/';
const prop = (o: Obj, key: string): unknown => o[key] ?? o[SCHEMA_NS + key];
const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string => (typeof v === 'string' ? v : isObj(v) && typeof v['@id'] === 'string' ? v['@id'] : '');

/** Every object in a JSON-LD document, nested ones included. */
function objects(root: unknown, out: Obj[] = [], depth = 0): Obj[] {
  if (depth > 12) return out;
  if (Array.isArray(root)) for (const x of root) objects(x, out, depth + 1);
  else if (isObj(root)) {
    out.push(root);
    for (const v of Object.values(root)) if (v && typeof v === 'object') objects(v, out, depth + 1);
  }
  return out;
}

/** The records described in the open page's own JSON-LD. */
function pageRecords(): Obj[] {
  if (typeof document === 'undefined') return [];
  const out: Obj[] = [];
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      objects(JSON.parse(script.textContent ?? ''), out);
    } catch {
      // Not JSON: nothing to read.
    }
  }
  return out;
}

/** Whether a record is the one a form belongs to: it carries the action, or it is the form's page. */
function belongsTo(record: Obj, actionId: string | undefined, pageUrl: string | undefined): boolean {
  if (actionId && objects(prop(record, 'potentialAction')).some((a) => a['@id'] === actionId)) return true;
  return !!pageUrl && list(prop(record, 'url')).some((u) => samePage(str(u), pageUrl));
}

/** An offer's availability, bare: `SoldOut`. */
const availability = (offer: Obj): string => str(list(prop(offer, 'availability'))[0]).replace(/^.*[/#:]/, '');

const UNAVAILABLE = new Set(['SoldOut', 'OutOfStock', 'Discontinued']);

/** Words as a comparable key: `Front-Rows` → `front rows`. */
const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What an offer may be called by a form's field: its name, without "pass" or "admission", and its link's anchor. */
function offerKeys(offer: Obj): Set<string> {
  const keys = new Set<string>();
  const name = key(str(list(prop(offer, 'name'))[0]));
  if (name) {
    keys.add(name);
    keys.add(name.replace(/\s+(?:pass|passes|ticket|tickets|admission|seat|seats)$/, ''));
  }
  const url = str(list(prop(offer, 'url'))[0]);
  const anchor = url.includes('#') ? key(url.slice(url.indexOf('#') + 1)) : '';
  if (anchor) {
    keys.add(anchor);
    keys.add(anchor.replace(/^(?:pass|passes|ticket|tickets|tier|offer)\s+/, ''));
  }
  keys.delete('');
  return keys;
}

/** What a quantity field may call its offer: its name without `qty_`, and its label without "Number of … passes". */
function fieldKeys(name: string, schema: JsonSchema | undefined): Set<string> {
  const keys = new Set<string>([key(name.replace(/^(?:qty|quantity)[_-]|[_-](?:qty|quantity)$/gi, ''))]);
  const label = key(quantityLabel(name, schema));
  keys.add(label);
  keys.add(label.replace(/\s+(?:pass|passes|ticket|tickets|admission|seat|seats)$/, ''));
  keys.delete('');
  return keys;
}

/** The offers of the record a form belongs to: from the open page's JSON-LD, else from records read this page. */
function offersFor(actionId: string | undefined, pageUrl: string | undefined): Obj[] {
  for (const records of [pageRecords(), seen]) {
    const owner = records.find((r) => prop(r, 'offers') !== undefined && belongsTo(r, actionId, pageUrl));
    if (owner) return objects(prop(owner, 'offers')).filter((o) => prop(o, 'name') !== undefined || prop(o, 'url') !== undefined);
  }
  return [];
}

/** Whether the open page's own field of that name can't be filled: disabled, or allowing at most 0. */
function disabledOnPage(name: string): boolean {
  if (typeof document === 'undefined') return false;
  let el: Element | null = null;
  try {
    el = document.querySelector(`form [name="${CSS.escape(name)}"]`);
  } catch {
    return false;
  }
  if (!el) return false;
  const input = el as HTMLInputElement;
  return input.disabled || el.closest('fieldset[disabled]') !== null || el.getAttribute('max') === '0';
}

/** Where a form is, so what it sells can be found. */
export interface OrderSource {
  /** The action's `@id`, when known. */
  actionId?: string;
  /** The page the form is on. */
  pageUrl?: string;
  /** The form is on the open page, so its own fields can be read. */
  onPage?: boolean;
}

/**
 * The quantity fields of a form that can't be ordered: sold out by the event's offers, disabled on the page, or
 * capped at 0 by the form.
 *
 * @param schema - The form's schema.
 * @param source - Where the form is.
 * @returns The field names; empty when everything can be had, or the form has no quantities.
 */
export function unavailableQuantities(schema: JsonSchema, source: OrderSource): string[] {
  const names = quantityFields(schema);
  if (!names.length) return [];
  const offers = offersFor(source.actionId, source.pageUrl);
  return names.filter((name) => {
    const field = schema.properties?.[name];
    if (field?.maximum === 0) return true;
    if (source.onPage && disabledOnPage(name)) return true;
    const keys = fieldKeys(name, field);
    const offer = offers.find((o) => [...offerKeys(o)].some((k) => keys.has(k)));
    return !!offer && UNAVAILABLE.has(availability(offer));
  });
}

// ── the proposal ────────────────────────────────────────────────────────────

/** How a call to a quantity form should go. */
export interface OrderPlan {
  /** The form's schema without what can't be had, its quantities starting empty rather than at 0. */
  schema: JsonSchema;
  /** Values to propose: 1 of the only kind there is. */
  propose: Record<string, unknown>;
  /** Quantities to ask the visitor to choose between, when the call orders none and there are several. */
  ask: string[];
  /** Quantities the call asked for that can't be had. */
  unavailableAsked: string[];
  /** Nothing on the form can be had. */
  soldOut: boolean;
}

/**
 * Plan a call to a quantity form, so it never orders nothing.
 *
 * @param schema - The form's schema.
 * @param given - What the call asked for.
 * @param unavailable - Quantities that can't be had. See {@link unavailableQuantities}.
 * @returns The plan; null when the form has no quantities.
 */
export function planOrder(schema: JsonSchema, given: Record<string, unknown>, unavailable: string[]): OrderPlan | null {
  const names = quantityFields(schema);
  if (!names.length) return null;
  const gone = new Set(unavailable.filter((n) => names.includes(n)));
  const open = names.filter((n) => !gone.has(n));
  const properties: Record<string, JsonSchema> = {};
  for (const [name, p] of Object.entries(schema.properties ?? {})) {
    if (gone.has(name)) continue;
    if (open.includes(name) && p && 'default' in p && !ordersSome(p.default)) {
      // A form's 0 is where its counter starts, not a choice: proposed, it orders nothing.
      const { default: _zero, ...rest } = p;
      properties[name] = rest;
    } else properties[name] = p;
  }
  const required = (schema.required ?? []).filter((n) => !gone.has(n));
  const next: JsonSchema = { ...schema, properties, ...(schema.required ? { required } : {}) };
  const unavailableAsked = [...gone].filter((n) => ordersSome(given[n]));
  const wanted = open.filter((n) => ordersSome(given[n]));
  const plan = { schema: next, propose: {}, ask: [] as string[], unavailableAsked, soldOut: !open.length };
  if (!open.length || wanted.length) return plan;
  if (open.length === 1) return { ...plan, propose: { [open[0]]: 1 } };
  return { ...plan, ask: open };
}
