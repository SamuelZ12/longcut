// Browsers can block storage even on a first-party page. Optional redirect
// context may be lost, but it must never prevent sign-in or reading a saved video.
type RedirectKey = 'pendingVideoId' | 'limitRedirectMessage';

export function rememberRedirect(key: RedirectKey, value: string) {
  try { sessionStorage.setItem(key, value); }
  catch { /* Sign-in can still proceed without the return video. */ }
}

// The workspace shows the public /v/ address, so a refresh loads the public page.
export function rememberWorkspace(videoId: string) {
  try { sessionStorage.setItem('workspaceVideoId', videoId); }
  catch { /* A refresh then stays on the public page, which links back. */ }
}

let restored = false;
export function shouldRestoreWorkspace(videoId: string) {
  // Only a refresh, or returning from another site, reopens it. Going back inside the app must not.
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const returning = !restored && !!entry && entry.type !== 'navigate';
  restored = true;
  try { return returning && sessionStorage.getItem('workspaceVideoId') === videoId; }
  catch { return false; }
}

export function pendingVideo() {
  try { return sessionStorage.getItem('pendingVideoId'); }
  catch { return null; }
}

// Only expose a one-use value if we could also remove it.
export function takeSessionValue(key: 'limitRedirectMessage' | `analysis-intent:${string}`) {
  try {
    const value = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return value;
  } catch {
    return null;
  }
}

export function authErrorText(message: string) {
  // Some links encode the error twice. A literal percent is already decoded.
  try { message = decodeURIComponent(message); }
  catch { /* Use the value from URLSearchParams. */ }
  return `Authentication failed: ${message}`;
}
