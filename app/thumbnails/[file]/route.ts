// Serving YouTube's thumbnail from this domain saves slow phones a second connection.
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const id = (await params).file.match(/^([\w-]{11})\.webp$/)?.[1];
  if (!id) return new Response(null, { status: 404 });

  const source = `https://i.ytimg.com/vi_webp/${id}/hqdefault.webp`;
  const image = await fetch(source, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  // A removed video or an outage goes to YouTube, which shows its own placeholder.
  if (!image?.ok) return Response.redirect(source, 302);
  return new Response(image.body, {
    headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  });
}
