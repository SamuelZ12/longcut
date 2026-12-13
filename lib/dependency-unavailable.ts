export const DEPENDENCY_UNAVAILABLE = 'DEPENDENCY_UNAVAILABLE';
export const SERVICE_UNAVAILABLE_MESSAGE = 'Analysis is temporarily unavailable. Please try again later.';

export class DependencyUnavailableError extends Error {
  readonly code = DEPENDENCY_UNAVAILABLE;
  constructor(readonly dependency: string) {
    super(SERVICE_UNAVAILABLE_MESSAGE);
    this.name = 'DependencyUnavailableError';
  }
}

// A dependency outage must reach the common 503 handler. Never downgrade it
// to an ordinary provider error that falls back or invites an immediate retry.
export function rethrowUnavailable(error: unknown) {
  if (error instanceof DependencyUnavailableError) throw error;
}

// Only log a bounded dependency label and machine code, never provider messages/bodies.
export function dependencyUnavailable(dependency: string, cause?: unknown): DependencyUnavailableError {
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  console.error('[dependency-unavailable]', {
    dependency,
    code: typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN',
  });
  return new DependencyUnavailableError(dependency);
}

// A write that didn't return true cannot authorize further paid work.
export function requireAcknowledgement(dependency: string, result: unknown) {
  if (result !== true) throw dependencyUnavailable(dependency);
}
