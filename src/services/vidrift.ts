import type { Episode, MediaItem } from '../types';

export const VIDRIFT_ORIGIN = 'https://embed.vidrift.net';

export interface VidRiftEmbedOptions {
  autoPlay?: boolean;
  autonext?: boolean;
  theme?: string;
  brandColor?: string;
  title?: string;
  startAt?: number;
  hide?: string[];
}

export interface VidRiftProgressEvent {
  type: 'vidrift:progress' | 'MEDIA_DATA' | 'PLAYER_EVENT' | string;
  currentTime?: number;
  duration?: number;
  progress?: number;
  tmdbId?: number | string;
  mediaType?: 'movie' | 'tv' | 'anilist';
  season?: number;
  episode?: number;
  event?: string;
  data?: {
    currentTime?: number;
    duration?: number;
    time?: number;
    progress?: number;
    season?: number;
    episode?: number;
    event?: string;
  };
}

export interface VidRiftNextUpPayload {
  season: number;
  episode: number;
  title: string;
  stillUrl?: string;
  synopsis?: string;
}

/**
 * Extracts a clean positive numeric TMDB ID from a MediaItem or raw ID string.
 */
export function extractTmdbNumericId(item: Pick<MediaItem, 'id' | 'tmdbId'>): number | null {
  if (typeof item.tmdbId === 'number' && Number.isInteger(item.tmdbId) && item.tmdbId > 0) {
    return item.tmdbId;
  }
  if (typeof item.tmdbId === 'string') {
    const parsed = Number.parseInt(item.tmdbId.replace(/\D/g, ''), 10);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  const cleanId = Number.parseInt(
    String(item.id || '')
      .replace(/^tmdb-(movie|tv|series)-/i, '')
      .replace(/\D/g, ''),
    10
  );
  return Number.isInteger(cleanId) && cleanId > 0 ? cleanId : null;
}

/**
 * Verifies that a postMessage origin belongs strictly to VidRift's embed origin.
 */
export function isTrustedVidRiftOrigin(origin: string): boolean {
  return origin === VIDRIFT_ORIGIN;
}

/**
 * Builds an embed.vidrift.net URL for movies, TV shows, or anime.
 * Returns null if no valid numeric TMDB or AniList identifier is present.
 */
export function buildVidRiftEmbedUrl(
  item: MediaItem,
  episode?: Episode,
  options: VidRiftEmbedOptions = {}
): string | null {
  const isTv = item.type === 'series' || item.type === 'anime';
  const tmdbId = extractTmdbNumericId(item);

  let baseUrl: string | null = null;

  if (item.type === 'anime' && item.anilistId && /^\d+$/.test(String(item.anilistId))) {
    const ep = episode?.episodeNumber && episode.episodeNumber > 0 ? episode.episodeNumber : 1;
    baseUrl = `${VIDRIFT_ORIGIN}/embed/anilist/${encodeURIComponent(String(item.anilistId))}/${ep}`;
  } else if (tmdbId) {
    if (isTv) {
      const season = episode?.seasonNumber && episode.seasonNumber > 0 ? episode.seasonNumber : 1;
      const ep = episode?.episodeNumber && episode.episodeNumber > 0 ? episode.episodeNumber : 1;
      baseUrl = `${VIDRIFT_ORIGIN}/embed/tv/${tmdbId}/${season}/${ep}`;
    } else {
      baseUrl = `${VIDRIFT_ORIGIN}/embed/movie/${tmdbId}`;
    }
  }

  if (!baseUrl) return null;

  const url = new URL(baseUrl);
  if (options.autoPlay !== false) {
    url.searchParams.set('autoPlay', 'true');
  }
  if (options.autonext === false) {
    url.searchParams.set('autonext', '0');
  }
  if (options.theme) {
    url.searchParams.set('theme', options.theme);
  }
  if (options.brandColor) {
    url.searchParams.set('brandColor', options.brandColor);
  }
  if (options.title) {
    url.searchParams.set('title', options.title);
  }
  if (typeof options.startAt === 'number' && Number.isFinite(options.startAt) && options.startAt > 5) {
    url.searchParams.set('progress', String(Math.floor(options.startAt)));
  }
  if (options.hide && options.hide.length > 0) {
    url.searchParams.set('hide', options.hide.join(','));
  }

  return url.toString();
}

/**
 * Safely sends a structured command to the VidRift player iframe.
 */
export function postVidRiftCommand(
  iframe: HTMLIFrameElement | null,
  payload: Record<string, unknown>
): void {
  if (!iframe?.contentWindow) return;
  try {
    iframe.contentWindow.postMessage(payload, VIDRIFT_ORIGIN);
  } catch {
    // Ignore cross-origin frame teardown race conditions
  }
}

export function sendVidRiftNextUpInfo(
  iframe: HTMLIFrameElement | null,
  nextUp: VidRiftNextUpPayload
): void {
  postVidRiftCommand(iframe, {
    type: 'vidrift:nextup-info',
    season: nextUp.season,
    episode: nextUp.episode,
    title: nextUp.title,
    still: nextUp.stillUrl,
    overview: nextUp.synopsis,
  });
}

export function requestVidRiftState(iframe: HTMLIFrameElement | null): void {
  postVidRiftCommand(iframe, { type: 'vidrift:get-state' });
}

/**
 * Parses a VidRift postMessage event into normalized playback progress data when present.
 */
export function parseVidRiftProgressMessage(rawData: unknown): {
  currentTime: number;
  duration: number;
  progressPercent: number;
  season?: number;
  episode?: number;
} | null {
  if (!rawData) return null;

  let msg: VidRiftProgressEvent | null = null;
  if (typeof rawData === 'string') {
    try {
      msg = JSON.parse(rawData) as VidRiftProgressEvent;
    } catch {
      return null;
    }
  } else if (typeof rawData === 'object') {
    msg = rawData as VidRiftProgressEvent;
  }

  if (!msg) return null;

  const currentTime =
    typeof msg.currentTime === 'number'
      ? msg.currentTime
      : typeof msg.data?.currentTime === 'number'
        ? msg.data.currentTime
        : typeof msg.data?.time === 'number'
          ? msg.data.time
          : undefined;

  const duration =
    typeof msg.duration === 'number'
      ? msg.duration
      : typeof msg.data?.duration === 'number'
        ? msg.data.duration
        : undefined;

  if (
    typeof currentTime !== 'number' ||
    typeof duration !== 'number' ||
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return null;
  }

  const progressPercent = Math.min(100, Math.max(0, Math.round((currentTime / duration) * 100)));
  const season = typeof msg.season === 'number' ? msg.season : msg.data?.season;
  const episode = typeof msg.episode === 'number' ? msg.episode : msg.data?.episode;

  return { currentTime, duration, progressPercent, season, episode };
}
