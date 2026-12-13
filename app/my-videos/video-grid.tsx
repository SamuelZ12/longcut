'use client'

import { csrfFetch } from '@/lib/csrf-client';
import { useLayoutEffect, useRef, useState } from 'react';
import type { libraryVideos } from '@/lib/video-cache';
import { formatCount, formatDuration, formatShortDate } from '@/lib/utils';
import { Calendar, Play, Star, Search, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import Image from 'next/image';
import Link from 'next/link';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/auth-context';

type Video = Awaited<ReturnType<typeof libraryVideos>>[number];

function formatDate(value: string) {
  const date = new Date(value);
  const hours = (Date.now() - date.getTime()) / 3600000;
  for (const [until, count, unit] of [[1, hours * 60, 'minute'], [24, hours, 'hour'], [168, hours / 24, 'day']] as const) {
    if (hours < until) return `${formatCount(Math.floor(count), unit)} ago`;
  }
  return formatShortDate(date);
}

function favoriteState(selected: boolean) {
  return selected
    ? { label: 'Remove from favorites', color: 'text-yellow-400 fill-yellow-400', message: 'Added to favorites' }
    : { label: 'Add to favorites', color: 'text-white hover:text-yellow-400', message: 'Removed from favorites' };
}

export function VideoGrid({ videos }: { videos: Video[] }) {
  const { user } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [showFavorites, setShowFavorites] = useState(false);
  // A refresh supersedes completed writes. Pending ones still belong to the same video.
  const [favorites, setFavorites] = useState(() => new Map<string, boolean>());
  useLayoutEffect(() => setFavorites(new Map()), [videos]);
  const account = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    account.current?.abort();
    account.current = null;
  }, [user?.id]);
  const [updating, setUpdating] = useState<Record<string, boolean>>({});
  const isFavorite = (video: Video) => favorites.get(video.id) ?? video.favorite;
  const filter = showFavorites
    ? { variant: 'default', icon: 'fill-current' } as const
    : { variant: 'outline', icon: '' } as const;
  const query = searchQuery.toLowerCase();
  const filteredVideos = videos.filter(video =>
    (!showFavorites || isFavorite(video)) &&
    (video.title.toLowerCase().includes(query) || video.author?.toLowerCase().includes(query))
  );

  async function toggleFavorite(event: React.MouseEvent, video: Video) {
    event.preventDefault();
    event.stopPropagation();
    if (!user || updating[video.id]) return;
    const { id, youtubeId } = video;
    const { signal } = account.current ??= new AbortController();
    setUpdating(prev => ({ ...prev, [id]: true }));
    try {
      const response = await csrfFetch.post('/api/toggle-favorite', {
        expectedUserId: user.id, videoId: youtubeId, isFavorite: !isFavorite(video),
      }, { signal });
      if (!response.ok) throw new Error('Failed to update favorite status');
      const { isFavorite: favorite } = await response.json();
      signal.throwIfAborted();
      setFavorites(prev => new Map(prev).set(id, favorite));
      toast.success(favoriteState(favorite).message);
    } catch {
      if (!signal.aborted) toast.error('Failed to update favorite status');
    } finally {
      setUpdating(prev => ({ ...prev, [id]: false }));
    }
  }

  return (
    <>
      <div className="flex gap-3.5 mb-5">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 transform -translate-y-1/2 text-muted-foreground h-3.5 w-3.5" />
          <Input
            type="text"
            placeholder="Search your videos..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9 text-xs"
          />
        </div>
        <Button variant={filter.variant} onClick={() => setShowFavorites(!showFavorites)} className="text-xs">
          <Star className={`h-3.5 w-3.5 ${filter.icon}`} />
          <span className="ml-1.5">Favorites</span>
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {filteredVideos.map(video => {
          const favorite = favoriteState(isFavorite(video));
          const busy = updating[video.id];
          return (
            <Link key={video.id} href={video.href} className="group cursor-pointer">
              <div className="rounded-lg overflow-hidden border bg-card hover:shadow-lg transition-shadow duration-200">
                <div className="relative aspect-video bg-muted">
                  {video.thumbnail && (
                    <Image src={video.thumbnail} alt={video.title} fill className="object-cover" />
                  )}
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center">
                    <div className="bg-white/90 rounded-full p-2.5">
                      <Play className="h-7 w-7 text-black fill-black" />
                    </div>
                  </div>
                  <div className="absolute bottom-1.5 right-1.5 bg-black/80 text-white px-1.5 py-0.5 rounded text-[11px]">
                    {formatDuration(video.duration)}
                  </div>
                  {user && (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={(e) => toggleFavorite(e, video)}
                      aria-disabled={busy}
                      className="absolute top-1.5 right-1.5 h-7 w-7 bg-black/60 hover:bg-black/80 border-0 transition-all"
                      aria-label={favorite.label}
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-white" />
                      ) : (
                        <Star className={`h-3.5 w-3.5 transition-all ${favorite.color}`} />
                      )}
                    </Button>
                  )}
                </div>

                <div className="p-3.5">
                  <h3 className="text-sm font-semibold line-clamp-2 mb-1.5 group-hover:text-primary transition-colors">
                    {video.title}
                  </h3>

                  <p className="text-xs text-muted-foreground mb-2.5 line-clamp-1">
                    {video.author}
                  </p>

                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <Calendar className="h-2.5 w-2.5" />
                      <span>{formatDate(video.accessedAt)}</span>
                    </div>

                    {video.topicCount !== undefined && (
                      <div className="flex items-center gap-1">
                        <span className="font-medium">{video.topicCount}</span>
                        <span>highlights</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      {filteredVideos.length === 0 && (
        <div className="text-center py-11">
          <p className="text-xs text-muted-foreground">
            {searchQuery
              ? `No videos found matching "${searchQuery}"`
              : showFavorites
                ? "You haven't marked any videos as favorites yet"
                : "No videos found"}
          </p>
        </div>
      )}
    </>
  );
}
