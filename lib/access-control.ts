import type { User } from '@supabase/supabase-js';

const unlimitedVideoUsers = new Set(
  (process.env.UNLIMITED_VIDEO_USERS ?? '')
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean)
);

export function hasUnlimitedVideoAllowance(user: User | null | undefined): boolean {
  return !!user && [user.id, user.email].some(value => unlimitedVideoUsers.has(value?.toLowerCase() ?? ''));
}
