import 'server-only';
import { checked } from './result';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';
import { awaitWithSignal, requestDeadline } from '@/lib/promise-utils';
import { createServiceRoleClient } from './admin';

// A cleanup call must still time out even when it is independent of the original request.
export function analysisRpc(dependency: 'initial-analysis-spend' | 'transcript-cache' | 'transcript-spend') {
  return async function rpc(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const { signal: combined, close } = requestDeadline(5000, signal);
    try {
      combined.throwIfAborted();
      const query = createServiceRoleClient().rpc(name, args);
      const { data } = checked(await awaitWithSignal(query.abortSignal(combined), combined));
      return data;
    } catch (error) { throw dependencyUnavailable(dependency, error); }
    finally { close(); }
  };
}
