import { NextResponse } from "next/server";
import { apiError } from '@/lib/api-error';
import { checked } from '@/lib/supabase/result';
import { isFillerTitle } from '@/lib/topic-utils';
import { createClient } from "@/lib/supabase/server";
import { withSecurity, SECURITY_PRESETS } from "@/lib/security-middleware";

// Placeholder rows from a December 2025 batch.
const SAMPLE_TITLE = "Sample Title";

async function handler() {
  try {
    const client = await createClient();
    const { count } = checked(await client.from("video_analyses")
      .select("id", { count: "exact", head: true }).not("topics", "is", null).neq("title", SAMPLE_TITLE));
    if (!count || count <= 0) return apiError(404, "No analyzed videos are available yet.");

    // Six random groups of five, then the 40 most recent. Older rows without a language qualify.
    for (let attempt = 0; attempt <= 6; attempt++) {
      const start = attempt < 6 ? Math.floor(Math.random() * count) : 0;
      const size = attempt < 6 ? 5 : 40;
      const { data } = checked(await client.from("video_analyses")
        .select("id,youtube_id,title,author,duration,thumbnail_url,slug,language,created_at")
        .not("topics", "is", null).neq("title", SAMPLE_TITLE).order("created_at", { ascending: false })
        .range(start, Math.min(count, start + size) - 1));
      const english = data?.filter(({ language }) => !language || /^en(?:-|$)/.test(language)) ?? [];
      if (!english.length) continue;
      // Highlights are large. Reading them in the sorted query opens every saved video and times out.
      const { data: highlights } = checked(await client.from("video_analyses")
        .select("id,title:topics->0->>title").in("id", english.map(({ id }) => id)));
      const video = english.find(({ id, created_at }) => {
        const highlight = highlights?.find(row => row.id === id);
        return highlight && !isFillerTitle(highlight.title, created_at);
      });
      if (!video) continue;
      const { youtube_id, title, author, duration, thumbnail_url, slug } = video;
      return NextResponse.json({
        youtubeId: youtube_id, title, author, duration, thumbnail: thumbnail_url, slug,
        url: `https://www.youtube.com/watch?v=${youtube_id}`,
      });
    }
    return apiError(404, "No English analyzed videos are available yet.");
  } catch (error) {
    console.error("Unexpected error while resolving feeling lucky request:", error);
    return apiError(500, "Unable to load a sample video right now.");
  }
}

export const GET = withSecurity(handler, SECURITY_PRESETS.PUBLIC);
