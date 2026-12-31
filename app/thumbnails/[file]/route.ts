// Reads the whole image, so a stalled download can still fall back.
async function loadImage(source: string) {
  const response = await fetch(source, { signal: AbortSignal.timeout(3000) });
  if (response.ok && response.headers.get('Content-Type') === 'image/webp') return response.arrayBuffer();
  await response.body?.cancel();
}

// Serving YouTube's thumbnail from this domain saves slow phones a second connection.
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const id = (await params).file.match(/^([\w-]{11})\.webp$/)?.[1];
  if (!id) return new Response(null, { status: 404 });

  const source = `https://i.ytimg.com/vi_webp/${id}/hqdefault.webp`;
  const image = await loadImage(source).catch(() => null);
  // A removed video or an outage goes to YouTube, which shows its own placeholder.
  if (!image) return Response.redirect(source, 302);
  return new Response(image, {
    headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  });
}
