import type {
  PlaybackPreferences,
  PreferredAudioLanguage,
  ProviderCapabilities,
  ProviderHealthStatus,
  ProviderId,
  ProvidersStatusResponse,
  ResolvedSourcesResponse,
} from '../types/providers';

const PREFERENCES_STORAGE_KEY = 'crator_playback_preferences_v1';

export const DEFAULT_LOCAL_PREFERENCES: PlaybackPreferences = {
  preferred_audio_language: 'original',
  preferred_subtitle_language: 'en',
  subtitles_enabled: false,
  auto_fallback: true,
  provider_priority: ['hdplay4u', 'vidrift'],
};

export function loadLocalPreferences(): PlaybackPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_LOCAL_PREFERENCES };
  try {
    const raw = localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<PlaybackPreferences>;
    return {
      ...DEFAULT_LOCAL_PREFERENCES,
      ...parsed,
      provider_priority: (() => {
        const valid = new Set<ProviderId>(['hdplay4u', 'vidrift']);
        const saved = Array.isArray(parsed.provider_priority)
          ? parsed.provider_priority.filter((id): id is ProviderId => valid.has(id as ProviderId))
          : [];
        for (const fallback of DEFAULT_LOCAL_PREFERENCES.provider_priority) {
          if (!saved.includes(fallback)) saved.push(fallback);
        }
        return saved;
      })(),
    };
  } catch {
    return { ...DEFAULT_LOCAL_PREFERENCES };
  }
}

export function saveLocalPreferences(prefs: PlaybackPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchMovieSources(
  tmdbId: number,
  options: {
    title?: string;
    startAt?: number;
    lang?: PreferredAudioLanguage;
    refresh?: boolean;
  } = {}
): Promise<ResolvedSourcesResponse> {
  const params = new URLSearchParams();
  if (options.title) params.set('title', options.title);
  if (options.startAt && options.startAt > 5) {
    params.set('startAt', String(Math.floor(options.startAt)));
  }
  if (options.lang && options.lang !== 'original') {
    params.set('lang', options.lang);
  }
  if (options.refresh) params.set('refresh', '1');

  const query = params.toString();
  const res = await fetch(`/api/providers/movie/${tmdbId}${query ? `?${query}` : ''}`);
  const data = (await res.json()) as ResolvedSourcesResponse;
  if (!res.ok) {
    throw new Error(data.error || `Provider lookup failed (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchTvSources(
  tmdbId: number,
  season: number,
  episode: number,
  options: {
    title?: string;
    startAt?: number;
    anilistId?: number;
    lang?: PreferredAudioLanguage;
    refresh?: boolean;
  } = {}
): Promise<ResolvedSourcesResponse> {
  const params = new URLSearchParams();
  if (options.title) params.set('title', options.title);
  if (options.startAt && options.startAt > 5) {
    params.set('startAt', String(Math.floor(options.startAt)));
  }
  if (options.anilistId) {
    params.set('anilistId', String(options.anilistId));
  }
  if (options.lang && options.lang !== 'original') {
    params.set('lang', options.lang);
  }
  if (options.refresh) params.set('refresh', '1');

  const query = params.toString();
  const res = await fetch(
    `/api/providers/tv/${tmdbId}/${season}/${episode}${query ? `?${query}` : ''}`
  );
  const data = (await res.json()) as ResolvedSourcesResponse;
  if (!res.ok) {
    throw new Error(data.error || `Provider lookup failed (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchProvidersStatus(refresh = false): Promise<ProvidersStatusResponse> {
  const res = await fetch(`/api/providers/status${refresh ? '?refresh=1' : ''}`);
  const data = (await res.json()) as ProvidersStatusResponse;
  if (!res.ok) {
    throw new Error(data.error || `Status check failed (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchSingleProviderStatus(
  providerId: ProviderId,
  refresh = true
): Promise<ProviderHealthStatus> {
  const res = await fetch(
    `/api/providers/${encodeURIComponent(providerId)}/status${refresh ? '?refresh=1' : ''}`
  );
  const data = (await res.json()) as {
    success: boolean;
    provider?: ProviderHealthStatus;
    error?: string;
  };
  if (!res.ok || !data.provider) {
    throw new Error(data.error || `Failed to inspect provider ${providerId}`);
  }
  return data.provider;
}

export async function fetchProvidersCapabilities(): Promise<ProviderCapabilities[]> {
  const res = await fetch('/api/providers/capabilities');
  const data = (await res.json()) as {
    success: boolean;
    capabilities?: ProviderCapabilities[];
    error?: string;
  };
  if (!res.ok || !data.capabilities) {
    throw new Error(data.error || 'Failed to load provider capabilities');
  }
  return data.capabilities;
}

export async function savePlaybackPreferences(
  patch: Partial<PlaybackPreferences>
): Promise<PlaybackPreferences> {
  const mergedLocal: PlaybackPreferences = {
    ...loadLocalPreferences(),
    ...patch,
  };
  saveLocalPreferences(mergedLocal);

  try {
    const res = await fetch('/api/providers/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        success: boolean;
        preferences?: PlaybackPreferences;
      };
      if (data.preferences) {
        saveLocalPreferences(data.preferences);
        return data.preferences;
      }
    }
  } catch {
    // Keep local preference persisted even if network request fails
  }

  return mergedLocal;
}
