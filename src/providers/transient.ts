/**
 * One quiet second try for a completion that failed before anything came back.
 *
 * A model endpoint can fail for a moment and then answer: the request was dropped on the way, a gateway gave up
 * waiting (502, 503 or 504), or the request timed out. Asking the visitor to send again is asking them to do what
 * the page could have done, so {@link retryingProvider} asks once more itself. The thinking bubble stays up between
 * the two, so the visitor sees the wait, not an error. A second failure is reported as before.
 *
 * Retrying a completion is safe because a completion does nothing: by the provider contract the endpoint answers
 * with text and at most one proposed call, and the harness, not the endpoint, runs that call. A completion that
 * has streamed any text is never retried, though, since the visitor has already seen part of an answer.
 *
 * @module
 */
import type { CompletionRequest, ModelProvider } from './types.js';

/** Gateway statuses that mean "not right now" rather than "no". */
const TRANSIENT_STATUS = new Set([502, 503, 504]);

/** How long to wait before the second try, so it does not land on the same moment as the first. */
export const RETRY_DELAY_MS = 1500;

/** What `fetch` rejects with when the request never got an answer, across browsers and Node. */
const NETWORK_MESSAGE = /failed to fetch|fetch failed|networkerror|network error|load failed|network request failed/i;

/**
 * Whether a failed completion is worth one more try.
 *
 * True for a timeout (an error named `TimeoutError`, as `AbortSignal.timeout` raises), a network failure (`fetch`'s
 * `TypeError`), and an error whose `status` is 502, 503 or 504. A provider of your own gets the retry by throwing
 * with that `status`, or with `transient: true`. Never true for a cancellation (`AbortError`).
 *
 * @param err - The caught value.
 */
export function isTransient(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown; status?: unknown; transient?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  if (e.name === 'AbortError') return false;
  if (e.transient === true) return true;
  if (e.name === 'TimeoutError') return true;
  if (typeof e.status === 'number' && TRANSIENT_STATUS.has(e.status)) return true;
  return e instanceof TypeError && NETWORK_MESSAGE.test(String(e.message ?? ''));
}

/** A wait that a stop ends early, rejecting as the stop does. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stopped = () => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      return err;
    };
    if (signal?.aborted) return reject(stopped());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(stopped());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The same provider, with each completion tried a second time when the first failed transiently
 * ({@link isTransient}) and nothing had come back: no text streamed, and the turn not stopped.
 *
 * @param provider - The provider to wrap. Its other members are read through, so `ready` and `loading` stay live.
 * @param delayMs - The wait before the second try.
 */
export function retryingProvider(provider: ModelProvider, delayMs = RETRY_DELAY_MS): ModelProvider {
  return Object.create(provider, {
    complete: {
      value: async (req: CompletionRequest) => {
        let streamed = false;
        const onToken = req.onToken;
        const watched: CompletionRequest = onToken
          ? {
              ...req,
              onToken: (t: string) => {
                if (t) streamed = true;
                onToken(t);
              },
            }
          : req;
        try {
          return await provider.complete(watched);
        } catch (err) {
          if (streamed || req.signal?.aborted || !isTransient(err)) throw err;
          await pause(delayMs, req.signal);
          return provider.complete(req);
        }
      },
    },
  }) as ModelProvider;
}
