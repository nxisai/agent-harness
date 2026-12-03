/**
 * Keeps zod from probing for `eval`.
 *
 * The MCP SDK's message schemas are zod 4 objects, and zod 4 checks whether it may compile a faster parser by
 * running `new Function("")` as the first object schema is built. On a page whose Content Security Policy has no
 * `'unsafe-eval'` the check is caught and zod falls back, but the browser still reports a `script-src` violation on
 * every page load. Turning zod's JIT off skips the check, and parsing is the same without it.
 *
 * Imported for its side effect, before anything that loads the SDK: first in each entry (src/index.ts,
 * src/ui/index.ts) and in src/harness/tools/client.ts. It sets zod's global configuration, which a page's own zod 4
 * shares when its bundler dedupes the package; `jitless` changes no result, only how a schema runs.
 *
 * @module
 */
import { config } from 'zod/v4/core';

config({ jitless: true });
