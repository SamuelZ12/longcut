// Browsers can block storage even on a first-party page. Optional redirect
// context may be lost, but it must never prevent sign-in or reading a saved video.
export const RETURN_COOKIE = 'return_video';

type RedirectKey = 'pendingVideoId' | 'limitRedirectMessage';

export function rememberRedirect(key: RedirectKey, value: string) {
  try { sessionStorage.setItem(key, value); }
  catch { /* Sign-in can still proceed without the return video. */ }
}

export function pendingVideo() {
  try { return sessionStorage.getItem('pendingVideoId'); }
  catch { return null; }
}

/**
 * Google and emailed links come back through the server, perhaps in another tab, so a cookie names the video to reopen.
 * Every attempt sets it again: signing in from the home page must not reopen a video from an earlier attempt.
 */
export function rememberReturn(videoId?: string | null) {
  const pending = pendingVideo();
  // The Sign In button in the header does not know which video is on screen.
  const id = videoId || (pending && window.location.pathname.endsWith(pending) ? pending : '');
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  try { document.cookie = `${RETURN_COOKIE}=${id}; path=/; samesite=lax; max-age=${id ? 24 * 60 * 60 : 0}${secure}`; }
  catch { /* Sign-in then ends on the home page. */ }
}

type KeptSummary = { summary: string; receipt: string };

// A saved video can open in another language than the one its reader had chosen.
const summaryKey = (videoId: string, language?: string | null) => `summary:${videoId}:${language ?? ''}`;

/** A summary written before its video was saved would be lost when sign-in leaves the page. */
export function keepSummary(videoId: string, language: string | null | undefined, kept: KeptSummary) {
  try { sessionStorage.setItem(summaryKey(videoId, language), JSON.stringify(kept)); }
  catch { /* It can be written again. */ }
}

export function keptSummary(videoId: string, language?: string | null): KeptSummary | null {
  try { return JSON.parse(sessionStorage.getItem(summaryKey(videoId, language)) ?? 'null'); }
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
