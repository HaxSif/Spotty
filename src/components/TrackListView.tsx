import { memo } from 'react';
import { ArrowUpToLine, ChevronUp, Loader2, Play } from 'lucide-react';
import type { TrackItem } from '../types';
import { AlbumArt } from './AlbumArt';

interface TrackListViewProps {
  tracks: TrackItem[];
  currentTrackId: string;
  currentTrackTitle: string;
  currentTrackArtist: string;
  loading?: boolean;
  loadingMore?: boolean;
  loadingPrev?: boolean;
  hasMore?: boolean;
  hasPrev?: boolean;
  loadingLabel?: string;
  emptyMessage?: string;
  loadMoreLabel?: string;
  actionStyle?: 'duration' | 'play';
  onSelectItem: (item: TrackItem, index: number) => void;
  onLoadMore?: () => void;
  onLoadPrevious?: () => void;
  onBackToTop?: () => void;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function matchesCurrentTrack(
  item: TrackItem,
  currentId: string,
  currentTitle: string,
  currentArtist: string
): boolean {
  if (item.id && currentId && item.id === currentId) return true;
  const aTitle = item.title.trim().toLowerCase();
  const bTitle = currentTitle.trim().toLowerCase();
  if (!aTitle || aTitle !== bTitle) return false;
  const aArtist = item.artist.trim().toLowerCase();
  const bArtist = currentArtist.trim().toLowerCase();
  return !aArtist || !bArtist || aArtist === bArtist;
}

/**
 * Memoized scrollable track list isolated from the 1-second playback progress ticker.
 * Only re-renders when track array, active track identity, or pagination flags change.
 */
export const TrackListView = memo(function TrackListView({
  tracks,
  currentTrackId,
  currentTrackTitle,
  currentTrackArtist,
  loading = false,
  loadingMore = false,
  loadingPrev = false,
  hasMore = false,
  hasPrev = false,
  loadingLabel = 'Loading tracks...',
  emptyMessage = 'No playable tracks found.',
  loadMoreLabel = 'Load more tracks',
  actionStyle = 'duration',
  onSelectItem,
  onLoadMore,
  onLoadPrevious,
  onBackToTop,
}: TrackListViewProps) {
  if (loading && tracks.length === 0) {
    return (
      <div className="py-12 flex flex-col items-center justify-center space-y-2 text-[#A4ACB8]">
        <Loader2 className="w-6 h-6 animate-spin text-[#1DB954]" />
        <span className="text-[13px]">{loadingLabel}</span>
      </div>
    );
  }

  if (tracks.length === 0) {
    return (
      <div className="py-10 px-4 text-center text-[13px] text-[#A4ACB8]">{emptyMessage}</div>
    );
  }

  return (
    <>
      {hasPrev && onLoadPrevious && (
        <div className="flex items-center space-x-2">
          <button
            type="button"
            disabled={loadingPrev || loadingMore || loading}
            onClick={onLoadPrevious}
            className="flex-1 min-h-[50px] px-3 rounded-2xl bg-white/[0.09] hover:bg-white/[0.15] text-[14px] font-semibold text-white flex items-center justify-center space-x-2 transition-[transform,background-color] duration-150 ease-out active:scale-[0.97]"
          >
            {loadingPrev ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                <span>Loading...</span>
              </>
            ) : (
              <>
                <ChevronUp className="w-4 h-4 text-[#1DB954] shrink-0" />
                <span className="truncate">Load previous</span>
              </>
            )}
          </button>

          {onBackToTop && (
            <button
              type="button"
              disabled={loadingPrev || loadingMore || loading}
              onClick={onBackToTop}
              aria-label="Back to top"
              title="Back to top (page 1)"
              className="min-h-[50px] px-3.5 rounded-2xl bg-white/[0.09] hover:bg-white/[0.16] text-[13px] font-semibold text-[#C8CFD9] hover:text-white flex items-center justify-center space-x-1 transition-[transform,background-color] duration-150 ease-out active:scale-[0.95] shrink-0"
            >
              <ArrowUpToLine className="w-4 h-4 text-[#1DB954] shrink-0" />
              <span>Top</span>
            </button>
          )}
        </div>
      )}

      {tracks.map((item, idx) => {
        const isCurrent = matchesCurrentTrack(
          item,
          currentTrackId,
          currentTrackTitle,
          currentTrackArtist
        );
        const trackKey = `${item.id}-${item.listOffset ?? idx}`;
        return (
          <button
            key={trackKey}
            type="button"
            data-track-key={trackKey}
            data-track-current={isCurrent ? 'true' : undefined}
            onClick={() => onSelectItem(item, idx)}
            className={`watch-row w-full min-h-[66px] px-3 py-2.5 rounded-2xl flex items-center space-x-3 text-left active:scale-[0.98] transition-transform duration-100 ${
              isCurrent
                ? 'bg-[#1DB954]/18 ring-1 ring-[#1DB954]/45'
                : 'bg-white/[0.07] active:bg-white/[0.13]'
            }`}
          >
            <div className="w-[46px] h-[46px] rounded-xl overflow-hidden shrink-0">
              <AlbumArt
                src={item.artworkUrl}
                alt={item.title}
                btSize={84}
                lazy
                className="w-full h-full"
              />
            </div>
            <div className="min-w-0 flex-1">
              <p
                className={`text-[15px] font-semibold truncate ${
                  isCurrent ? 'text-[#1DB954]' : 'text-white'
                }`}
              >
                {item.title}
              </p>
              <p className="text-[13px] text-[#A4ACB8] truncate">{item.artist}</p>
            </div>
            {actionStyle === 'play' ? (
              <Play className="w-5 h-5 text-[#1DB954] fill-current shrink-0" />
            ) : (
              <span className="font-mono tabular-nums text-[12px] text-[#969FAE] shrink-0">
                {formatDuration(item.durationMs)}
              </span>
            )}
          </button>
        );
      })}

      {hasMore && onLoadMore && (
        <button
          type="button"
          disabled={loadingMore || loadingPrev || loading}
          onClick={onLoadMore}
          className="w-full min-h-[52px] mt-1 rounded-2xl bg-white/[0.09] hover:bg-white/[0.15] text-[14px] font-semibold text-white flex items-center justify-center space-x-2 transition-[transform,background-color] duration-150 ease-out active:scale-[0.97]"
        >
          {loadingMore ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
              <span>Loading...</span>
            </>
          ) : (
            <span>{loadMoreLabel}</span>
          )}
        </button>
      )}
    </>
  );
});
