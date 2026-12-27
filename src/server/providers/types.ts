export type ProviderId = 'vidrift' | 'hdplay4u';

export type ProviderType = 'direct' | 'embed';

export type PlaybackMode = 'hls' | 'mp4' | 'iframe';

export type ContentType = 'movie' | 'tv';

export type CircuitState = 'closed' | 'open' | 'half-open';

export type PreferredAudioLanguage =
  | 'original'
  | 'hi'
  | 'en'
  | 'ta'
  | 'te'
  | 'ml'
  | 'ja'
  | 'ko';

export interface DirectStreamVariant {
  url: string;
  format: 'hls' | 'mp4';
  quality: string;
  mimeType: string;
  license?: string;
  server?: string;
  sourceKey?: string;
  label?: string;
  requiresHeaders?: boolean;
}

export interface AudioTrackMetadata {
  id: string;
  language: string;
  label: string;
  isDefault?: boolean;
  source: 'manifest' | 'provider-api';
}

export interface SubtitleTrackMetadata {
  id: string;
  language: string;
  label: string;
  url?: string;
  format: 'vtt' | 'srt' | 'hls-manifest';
  source?: string;
  isDefault?: boolean;
}

export interface ProviderCapabilities {
  provider: ProviderId;
  name: string;
  provider_type: ProviderType;
  playback_modes: PlaybackMode[];
  movies: boolean;
  tv: boolean;
  anime: boolean;
  direct_mp4: boolean;
  direct_hls: boolean;
  multi_audio_api: boolean;
  subtitle_api: boolean;
  embed_iframe: boolean;
  sandbox_compatible: boolean;
  documentation_url: string;
  notes: string;
}

export interface NormalizedSource {
  provider: ProviderId;
  provider_name: string;
  provider_type: ProviderType;
  content_type: ContentType;
  tmdb_id: number;
  season?: number;
  episode?: number;
  playback_mode: PlaybackMode;
  playback_url: string | null;
  embed_url: string | null;
  embed_origin: string | null;
  sandbox_compatible: boolean;
  direct_streams: DirectStreamVariant[];
  audio_tracks: AudioTrackMetadata[];
  subtitle_tracks: SubtitleTrackMetadata[];
  available: boolean;
  status: 'ready' | 'unavailable' | 'degraded';
  reason?: string;
  priority: number;
  checked_at: string;
}

export interface ProviderAvailabilityCheck {
  provider: ProviderId;
  reachable: boolean;
  http_status: number | null;
  response_time_ms: number;
  bot_protected?: boolean;
  error?: string | null;
  checked_at: string;
}

export interface ProviderHealthStatus {
  provider: ProviderId;
  name: string;
  provider_type: ProviderType;
  playback_modes: PlaybackMode[];
  enabled: boolean;
  priority: number;
  reachable: boolean;
  connection_status: 'reachable' | 'degraded' | 'unreachable' | 'circuit-open';
  circuit_state: CircuitState;
  consecutive_failures: number;
  response_time_ms: number | null;
  last_checked_at: string | null;
  last_successful_check: string | null;
  last_error: string | null;
  capabilities: ProviderCapabilities;
}

export interface ProviderLookupContext {
  title?: string;
  year?: number;
  imdbId?: string;
  anilistId?: number;
  preferredAudio?: PreferredAudioLanguage;
  startAt?: number;
  includeUnavailable?: boolean;
}

export interface PlaybackPreferences {
  preferred_audio_language: PreferredAudioLanguage;
  preferred_subtitle_language: string;
  subtitles_enabled: boolean;
  auto_fallback: boolean;
  provider_priority: ProviderId[];
}

export interface ResolvedSourcesResponse {
  success: boolean;
  content_type: ContentType;
  tmdb_id: number;
  season?: number;
  episode?: number;
  available_count: number;
  recommended_provider: ProviderId | null;
  sources: NormalizedSource[];
  unavailable_providers: Array<{
    provider: ProviderId;
    provider_name: string;
    reason: string;
  }>;
  cached: boolean;
  resolved_at: string;
}
