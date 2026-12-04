export type StreamSubtitle = {
  url: string;
  language?: string;
  label?: string;
  format?: 'vtt' | 'srt' | 'ass';
  default?: boolean;
};

export type AuthorizedVideoSource = {
  id: string;
  provider: string;
  name: string;
  title?: string;
  url: string;
  quality?: string;
  mimeType?: string;
  subtitles?: StreamSubtitle[];
};

export type StreamingProviderStatus = {
  id: string;
  name: string;
  kind: 'embed' | 'direct';
  configured: boolean;
  description: string;
};

export async function getStreamingProviders(): Promise<StreamingProviderStatus[]> {
  const response = await fetch('/api/streaming/providers');
  if (!response.ok) throw new Error('Could not load streaming providers');
  const data = await response.json();
  return Array.isArray(data.providers) ? data.providers : [];
}

export async function getAuthorizedVideoSources(args: {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
}): Promise<AuthorizedVideoSource[]> {
  const params = new URLSearchParams({
    tmdbId: String(args.tmdbId),
    type: args.mediaType,
  });
  if (args.season != null) params.set('season', String(args.season));
  if (args.episode != null) params.set('episode', String(args.episode));

  const response = await fetch(`/api/streaming/sources?${params.toString()}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Authorized stream sources are unavailable');
  }

  const rawSources = Array.isArray(data.sources) ? data.sources : [];
  return rawSources.flatMap((source: any, index: number) => {
    if (!source || typeof source.url !== 'string') return [];
    try {
      const url = new URL(source.url);
      if (url.protocol !== 'https:') return [];
      return [{
        id: String(source.id || `${source.provider || 'source'}-${index}`),
        provider: String(source.provider || source.name || 'Authorized source'),
        name: String(source.name || source.provider || `Source ${index + 1}`),
        title: typeof source.title === 'string' ? source.title : undefined,
        url: url.toString(),
        quality: typeof source.quality === 'string' ? source.quality : undefined,
        mimeType: typeof source.mimeType === 'string' ? source.mimeType : undefined,
        subtitles: Array.isArray(source.subtitles) ? source.subtitles.filter((track: any) =>
          track && typeof track.url === 'string' && track.url.startsWith('https://')
        ) : [],
      }];
    } catch {
      return [];
    }
  });
}
