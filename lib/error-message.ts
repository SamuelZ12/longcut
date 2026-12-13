// API callers often have a specific fallback for non-Error rejections.
export function errorMessage(error: unknown, fallback?: string) {
  return error instanceof Error ? error.message : fallback ?? String(error);
}
