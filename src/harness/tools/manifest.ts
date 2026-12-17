/**
 * A tool manifest: the tools a page will offer, known before they register.
 *
 * Tools register in waves: the site's own first, the handoff tools once the relay's targets are read. A manifest
 * lets the first turn offer every tool, those still loading included, so a model never answers as if a tool that is
 * on its way did not exist. A call to one that has not registered yet waits for it ({@link waitForTool}).
 *
 * Two manifests are merged ({@link mergeManifests}): the one the agent's config carries (`toolManifest`), which
 * names the sources it covers, and the one the element learns from what registered on an earlier visit, kept per
 * site. The config's wins for its own sources.
 *
 * @module
 */
import { handoffToolInfo, isHandoffTool, TRANSFER_TO_AGENT_TOOL } from '../../handoff/tools.js';
import type { HandoffTarget } from '../../handoff/controller.js';
import type { JsonSchema, ModelContext, ModelContextToolInfo } from '../../types.js';

/** One tool a manifest names. Fields it doesn't know are ignored. */
export interface ManifestTool {
  name: string;
  /** Where it comes from: `site`, `handoff`, … */
  source: string;
  /** For a handoff tool, the targets it lists. */
  targets?: string[];
  /** What the model reads while it loads; a default is written from the name and source. */
  description?: string;
  inputSchema?: JsonSchema;
}

/** The tools a page will offer. */
export interface ToolManifest {
  /** Changes whenever the tools do. A cached manifest is used until one with another version arrives. */
  version: string;
  /** The sources this manifest covers. Defaults to those its tools name. */
  sources?: string[];
  tools: ManifestTool[];
}

/** How long a call to a tool still loading waits for it, by default. */
export const TOOL_WAIT_MS = 15000;

const str = (v: unknown): v is string => typeof v === 'string' && !!v;

/**
 * A manifest read strictly, keeping only what it understands.
 *
 * @returns The manifest, or null when there is none to read (no version, or no tools array).
 */
export function readManifest(raw: unknown): ToolManifest | null {
  const m = raw as Partial<ToolManifest> | null;
  if (!m || typeof m !== 'object' || !Array.isArray(m.tools)) return null;
  const version = m.version == null ? '' : String(m.version);
  const tools: ManifestTool[] = [];
  for (const t of m.tools as Partial<ManifestTool>[]) {
    if (!t || !str(t.name) || tools.some((x) => x.name === t.name)) continue;
    tools.push({
      name: t.name,
      source: str(t.source) ? t.source : isHandoffTool(t.name) ? 'handoff' : 'site',
      ...(Array.isArray(t.targets) ? { targets: t.targets.filter(str) } : {}),
      ...(str(t.description) ? { description: t.description } : {}),
      ...(t.inputSchema && typeof t.inputSchema === 'object' ? { inputSchema: t.inputSchema } : {}),
    });
  }
  const sources = Array.isArray(m.sources) ? m.sources.filter(str) : undefined;
  return { version, ...(sources ? { sources } : {}), tools };
}

/** The sources a manifest covers: those it declares, else those its tools name. */
export const manifestSources = (m: ToolManifest): string[] => m.sources ?? [...new Set(m.tools.map((t) => t.source))];

/** The config's tools, and the learned ones of every source the config doesn't cover. */
export function mergeManifests(config: ToolManifest | null, learned: ToolManifest | null): ManifestTool[] {
  const covered = config ? manifestSources(config) : [];
  const out = [...(config?.tools ?? [])];
  for (const t of learned?.tools ?? []) if (!covered.includes(t.source) && !out.some((x) => x.name === t.name)) out.push(t);
  return out;
}

const LOADING = 'It is still loading on this page: call it as usual, and it runs once it is ready.';

/** What the model is offered for a manifest tool that hasn't registered yet. */
export function pendingToolInfo(t: ManifestTool): ModelContextToolInfo {
  if (isHandoffTool(t.name) && !t.inputSchema) {
    const kind = t.name === TRANSFER_TO_AGENT_TOOL ? 'agent' : 'person';
    const targets = (t.targets?.length ? t.targets : ['']).map((name) => ({ name, kind, label: name || 'the team', available: true }) as HandoffTarget);
    const info = handoffToolInfo(kind, targets);
    // No targets named: any the relay lists, once it has.
    if (!t.targets?.length) (info.inputSchema as { properties: Record<string, JsonSchema> }).properties.target = { type: 'string', description: 'Who to hand the conversation to.' };
    return { ...info, description: `${t.description ?? info.description} ${LOADING}` };
  }
  return {
    name: t.name,
    description: `${t.description ?? `The site's ${t.name.replace(/_/g, ' ')}.`} ${LOADING}`,
    inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
  } as ModelContextToolInfo;
}

/** The status line while a call waits for its tool. */
export const pendingLabel = (name: string): string =>
  isHandoffTool(name)
    ? name === TRANSFER_TO_AGENT_TOOL
      ? 'Getting the specialist ready…'
      : 'Getting the support desk ready…'
    : `Getting ${name.replace(/_anywhere$/, '').replace(/_/g, ' ')} ready…`;

/**
 * Wait for a tool to register.
 *
 * @returns True once it has; false after `ms`, on an abort, or when the registry can't list.
 */
export function waitForTool(mc: ModelContext, name: string, ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearInterval(iv);
      clearTimeout(to);
      mc.removeEventListener('toolchange', check);
      signal?.removeEventListener('abort', no);
      resolve(ok);
    };
    const no = () => finish(false);
    async function check() {
      try {
        if ((await mc.getTools()).some((t) => t.name === name)) finish(true);
      } catch {
        // Asked again on the next tick or change.
      }
    }
    mc.addEventListener('toolchange', check);
    signal?.addEventListener('abort', no, { once: true });
    const iv = setInterval(check, 250);
    const to = setTimeout(no, ms);
    if (signal?.aborted) no();
    else void check();
  });
}

/** A stored manifest, or null when there is none or storage is unavailable. */
export function loadManifest(key: string): ToolManifest | null {
  try {
    return readManifest(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return null;
  }
}

/** Store a manifest; a browser without storage (or out of it) keeps none. */
export function storeManifest(key: string, m: ToolManifest): void {
  try {
    localStorage.setItem(key, JSON.stringify(m));
  } catch {
    // Nothing kept: the next visit learns again.
  }
}
