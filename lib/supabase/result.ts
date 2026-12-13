import { dependencyUnavailable } from '../dependency-unavailable';

// Supabase can resolve a request with an error. Callers name dependencies that
// must produce a 503 instead of falling back to an empty result or a free plan.
export function checked<T extends { error: unknown }>(result: T, dependency?: string) {
  if (result.error) throw dependency ? dependencyUnavailable(dependency, result.error) : result.error;
  return result;
}

// A query may reject at the transport layer or resolve with a database error.
export async function required<T extends { error: unknown }>(dependency: string, run: () => PromiseLike<T>) {
  try {
    return checked(await run());
  } catch (error) {
    throw dependencyUnavailable(dependency, error);
  }
}
