import { loadLocalEnv } from './lib/env';
import { createServiceRoleClient } from '../lib/supabase/admin';
import { checked } from '../lib/supabase/result';
import { videoLength } from '../lib/topic-utils';
import type { TranscriptSegment } from '../lib/types';

const usage = `
Gives videos saved with a length of 0:00 a length, taken from the end of their last caption.

  npx tsx scripts/repair-video-lengths.ts            Dry run: count the videos and change nothing
  npx tsx scripts/repair-video-lengths.ts --apply    Save the lengths

Safe to run again: it only touches videos whose length is still 0.
`;

type Row = { id: string; youtube_id: string } & Record<'a' | 'b' | 'c', TranscriptSegment | null>;
const pageSize = 500;

async function repair(apply: boolean) {
  const videos = () => createServiceRoleClient().from('video_analyses');
  const total = checked(await videos().select('id', { count: 'exact', head: true })).count;
  const lengths: { id: string; youtubeId: string; seconds: number }[] = [];
  let found = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    // Whole transcripts are large, so read only their last lines. A line can outlast the one after it.
    const { data } = checked(await videos()
      .select('id,youtube_id,a:transcript->-1,b:transcript->-2,c:transcript->-3')
      .lte('duration', 0).gt('id', after).order('id').limit(pageSize).overrideTypes<Row[], { merge: false }>());
    for (const { id, youtube_id, a, b, c } of data ?? []) {
      const seconds = videoLength(0, [a, b, c].filter(row => row !== null));
      if (seconds > 0) lengths.push({ id, youtubeId: youtube_id, seconds });
    }
    found += data?.length ?? 0;
    if (!data || data.length < pageSize) break;
    after = data[data.length - 1].id;
  }

  console.log(`Database: ${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).host}`);
  console.log(`Videos: ${total}`);
  console.log(`Saved with length 0: ${found}`);
  console.log(`  can be repaired from their captions: ${lengths.length}`);
  console.log(`  without usable captions, left alone: ${found - lengths.length}`);
  for (const { youtubeId, seconds } of lengths.slice(0, 5)) console.log(`  e.g. ${youtubeId}: ${seconds} s`);
  if (!apply) return console.log('Dry run: nothing was changed. Add --apply to save these lengths.');

  let repaired = 0;
  for (let i = 0; i < lengths.length; i += 20) {
    const results = await Promise.all(lengths.slice(i, i + 20).map(({ id, seconds }) =>
      videos().update({ duration: seconds }, { count: 'exact' }).eq('id', id).lte('duration', 0)));
    for (const result of results) repaired += checked(result).count ?? 0;
  }
  console.log(`Repaired: ${repaired}`);
}

const [flag, ...rest] = process.argv.slice(2);
if (rest.length || (flag && flag !== '--apply')) {
  console.log(usage);
  process.exitCode = flag === '--help' ? 0 : 1;
} else {
  loadLocalEnv();
  repair(flag === '--apply').catch(error => {
    console.error('Repair stopped. Run it again to continue.', error);
    process.exitCode = 1;
  });
}
