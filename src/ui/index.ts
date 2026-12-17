/**
 * The packaged chat element.
 *
 * Importing this module registers the `<nxis-agent>` custom element, and
 * `<nxis-agent-fullscreen>`, its deprecated old name.
 *
 * @example
 * ```ts
 * import '@nxisai/agent-harness/ui';
 * ```
 * ```html
 * <nxis-agent></nxis-agent>
 * ```
 *
 * @module
 */
// First, before anything loads the MCP SDK: no `eval` probe under a strict Content Security Policy.
import '../harness/tools/no-eval.js';
export { NxisAgent, NxisAgentFullscreen } from './agent.js';
export type { AgentPreferences, AgentDefinition, AgentNotice } from './agent.js';
export {
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_SUGGESTIONS,
  DEFAULT_EMPTY_STATE,
  DEFAULT_AGENT_NAME,
  DEFAULT_LOGO,
  THEME_TOKENS,
  PROFILE_ALIASES,
} from './config.js';
export type { AgentTheme } from './config.js';
export type { PreloadMode, ProgressDetail } from '../engine.js';
export type { ToolManifest, ManifestTool } from '../harness/tools/manifest.js';
export { A2UI_THEME_CSS, NXIS_PRIMARY } from '../a2ui/theme.js';
export { viewJourney } from './journey.js';
export type { JourneyView } from './journey.js';
