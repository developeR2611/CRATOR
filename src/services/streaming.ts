import type { MediaItem } from '../types';

export type PlaybackSubtitle = { src: string; label: string; language?: string };
export type PlaybackSource =
  | { id: string; provider: string; kind: 'embed'; url: string }
  | { id: string; provider: string; kind: 'direct'; url: string; type: 'application/x-mpegURL' | 'video/mp4'; name?: string; quality?: string; subtitles?: PlaybackSubtitle[] };

export async function getPlaybackSources(item: MediaItem, season = 1, episode = 1): Promise<PlaybackSource[]> {
  const rawId = item.tmdbId || String(item.id).replace(/^tmdb-(movie|tv|series)-/i, '');
  const tmdbId = Number(rawId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return [];
  const type = item.type === 'series' || item.type === 'anime' ? 'tv' : 'movie';
  const params = new URLSearchParams({ tmdbId: String(tmdbId), type, season: String(season), episode: String(episode) });
  const response = await fetch('/api/streaming/sources?' + params.toString());
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unable to load configured sources');
  return (Array.isArray(data.sources) ? data.sources : []).flatMap((source: any, index: number) => {
    if (!source || typeof source.url !== 'string') return [];
    try {
      const url = new URL(source.url);
      if (url.protocol !== 'https:' || !['application/x-mpegURL', 'video/mp4'].includes(source.type)) return [];
      return [{
        id: String(source.id || 'authorized-' + index),
        provider: String(source.provider || 'Authorized source'),
        name: typeof source.name === 'string' ? source.name : undefined,
        kind: 'direct' as const,
        url: url.toString(),
        type: source.type,
        quality: typeof source.quality === 'string' ? source.quality : undefined,
        subtitles: Array.isArray(source.subtitles) ? source.subtitles.flatMap((track: any) => {
          if (!track || typeof track.src !== 'string' || !track.src.startsWith('https://')) return [];
          return [{ src: track.src, label: String(track.label || track.language || 'Subtitle'), language: track.language }];
        }) : [],
      }];
    } catch { return []; }
  });
}

export function isHlsSource(url: string, mime?: string): boolean {
  return mime === 'application/x-mpegURL' || /\.m3u8(?:$|[?#])/i.test(url);
}
