import { expect, it, vi } from 'vitest';
import { requireServerMade, serverMade } from '@/lib/server-made';
import { shareQuestions } from '@/lib/shared-analysis';
import { nameVideo } from '@/lib/video-save-utils';

const database = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: database }));

const details = serverMade({ title: 'The real title' });
const body = JSON.parse('{"title":"Buy my product","questions":["Buy my product?"]}');

it('refuses to save what a browser sent, even where the compiler lets it through', async () => {
  // A JSON body is typed any, so these compile.
  await expect(nameVideo('id', 'YouTube Video', body)).rejects.toThrow('Only values this server made');
  await expect(shareQuestions('id', body.questions)).rejects.toThrow('Only values this server made');
  expect(database).not.toHaveBeenCalled();
});

it('no longer trusts a checked value once it is copied', () => {
  // @ts-expect-error A copy is not ServerMade. If this line stops being an error, the type no longer protects anything.
  expect(() => requireServerMade({ ...details, title: String(body.title) })).toThrow();
  // @ts-expect-error A plain value is not ServerMade.
  expect(() => requireServerMade(['Buy my product?'])).toThrow();
  expect(() => requireServerMade(details)).not.toThrow();
});
