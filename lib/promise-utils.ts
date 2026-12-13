// Return this cleanup from a React effect. Late replies belong to its old inputs.
export function resolveWhileActive<T>(request: Promise<T>, fallback: T, apply: (value: T) => void) {
  let active = true;
  function commit(value: T) {
    if (active) apply(value);
  }
  void request.then(commit, () => commit(fallback));
  return () => { active = false; };
}

/**
 * Stops waiting on cancellation, even when transport ignores its signal.
 * Underlying work must also receive the signal to stop subsequent dispatches.
 */
export function awaitWithSignal<T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve(promise);
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', abort);
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted) abort();
  });
}

// A caller cancellation and a per-attempt timeout both stop provider work.
export function requestSignal({ signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number }) {
  if (!timeoutMs || timeoutMs <= 0) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// One deadline spans request and response body. Closing it also stops
// work still listening to the signal after the caller has finished.
export function requestDeadline(ms: number, parent?: AbortSignal, reason?: unknown) {
  const controller = new AbortController();
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', cancel, { once: true });
  if (parent?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(reason), ms);
  return {
    signal: controller.signal,
    close() {
      parent?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      controller.abort();
    },
  };
}

// MiniMax took 97-150s for highlights in Dec 2026. Workers cancel server work
// when the page disconnects, so the page must wait as long as generation takes.
export const AI_GENERATION_TIMEOUT_MS = 5 * 60_000;

// One live request per key. Each signal owns its timer, including when another
// request replaces it or the whole workspace unmounts.
export class AbortManager {
  private controllers = new Map<string, AbortController>();

  createController(key: string, timeoutMs?: number, reason?: unknown) {
    this.cleanup(key);
    const controller = new AbortController();
    this.controllers.set(key, controller);
    const timer = timeoutMs ? setTimeout(() => controller.abort(reason), timeoutMs) : undefined;
    controller.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      this.controllers.delete(key);
    }, { once: true });
    return controller;
  }

  async background(key: string, timeoutMs: number, run: (signal: AbortSignal) => Promise<void>) {
    const controller = this.createController(key, timeoutMs);
    try {
      await run(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) console.error(`Background operation '${key}' failed:`, error);
    } finally {
      controller.abort();
    }
  }

  cleanup(key?: string) {
    if (key) this.controllers.get(key)?.abort();
    else for (const controller of this.controllers.values()) controller.abort();
  }

  getSignal(key: string) {
    return this.controllers.get(key)?.signal;
  }
}
