export type ProviderId = 'vidrift' | 'hdplay4u';

export type ProviderType = 'direct' | 'embed';
export type PlaybackMode = 'hls' | 'mp4' | 'iframe';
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
  content_type: 'movie' | 'tv';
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

export interface ResolvedSourcesResponse {
  success: boolean;
  content_type: 'movie' | 'tv';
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
  error?: string;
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

export interface ProvidersStatusResponse {
  success: boolean;
  summary: {
    total: number;
    reachable: number;
    direct_providers: number;
    embed_providers: number;
  };
  providers: ProviderHealthStatus[];
  checked_at: string;
  error?: string;
}

export interface PlaybackPreferences {
  preferred_audio_language: PreferredAudioLanguage;
  preferred_subtitle_language: string;
  subtitles_enabled: boolean;
  auto_fallback: boolean;
  provider_priority: ProviderId[];
}

export const AUDIO_LANGUAGE_OPTIONS: Array<{
  code: PreferredAudioLanguage;
  label: string;
}> = [
  { code: 'hi', label: 'Hindi' },
  { code: 'en', label: 'English' },
  { code: 'original', label: 'Original language' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
];

const LANGUAGE_NAME_MAP: Record<string, string> = {
  hi: 'Hindi',
  hin: 'Hindi',
  en: 'English',
  eng: 'English',
  ta: 'Tamil',
  tam: 'Tamil',
  te: 'Telugu',
  tel: 'Telugu',
  ml: 'Malayalam',
  mal: 'Malayalam',
  ja: 'Japanese',
  jpn: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  de: 'German',
  deu: 'German',
  ger: 'German',
  fr: 'French',
  fra: 'French',
  fre: 'French',
  it: 'Italian',
  ita: 'Italian',
  es: 'Spanish',
  spa: 'Spanish',
  pt: 'Portuguese',
  por: 'Portuguese',
  el: 'Greek',
  ell: 'Greek',
  gre: 'Greek',
  ru: 'Russian',
  rus: 'Russian',
  zh: 'Chinese',
  zho: 'Chinese',
  ar: 'Arabic',
  ara: 'Arabic',
  und: 'Original',
};

export function normalizeLanguageCode(raw?: string | null): string {
  if (!raw) return 'und';
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (base === 'hin') return 'hi';
  if (base === 'eng') return 'en';
  if (base === 'tam') return 'ta';
  if (base === 'tel') return 'te';
  if (base === 'mal') return 'ml';
  if (base === 'jpn') return 'ja';
  if (base === 'kor') return 'ko';
  if (base === 'deu' || base === 'ger') return 'de';
  if (base === 'fra' || base === 'fre') return 'fr';
  if (base === 'ita') return 'it';
  if (base === 'spa') return 'es';
  if (base === 'por') return 'pt';
  if (base === 'ell' || base === 'gre') return 'el';
  return base || 'und';
}

export function formatLanguageLabel(code?: string | null, fallbackName?: string | null): string {
  const norm = normalizeLanguageCode(code);
  const mapped = LANGUAGE_NAME_MAP[norm];
  if (mapped) {
    if (fallbackName && fallbackName.toLowerCase() !== norm && !/^stream_\d+$/i.test(fallbackName)) {
      if (fallbackName.toLowerCase().includes(mapped.toLowerCase())) {
        return fallbackName;
      }
      return `${mapped} (${fallbackName})`;
    }
    return mapped;
  }
  if (fallbackName && !/^stream_\d+$/i.test(fallbackName)) {
    return fallbackName;
  }
  return norm === 'und' ? 'Original Audio' : norm.toUpperCase();
}
