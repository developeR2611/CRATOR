import { BaseProvider } from './base.ts';
import { VidRiftProvider } from './vidrift.ts';
import { HDPlay4uProvider } from './hdplay4u.ts';
import { ProviderHealthRegistry } from './providerHealth.ts';
import { logProviderEvent } from './security.ts';
import type {
  ContentType,
  NormalizedSource,
  PlaybackPreferences,
  PreferredAudioLanguage,
  ProviderCapabilities,
  ProviderHealthStatus,
  ProviderId,
  ProviderLookupContext,
  ResolvedSourcesResponse,
} from './types.ts';

export const DEFAULT_PROVIDER_PRIORITY: ProviderId[] = ['hdplay4u', 'vidrift'];

const SOURCE_CACHE_TTL_MS = 5 * 60 * 1000; // Never store expiring media URLs indefinitely
const PROVIDER_LOOKUP_TIMEOUT_MS = 4000;

interface CacheEntry {
  expiresAt: number;
  response: ResolvedSourcesResponse;
}

function parseConfiguredPriority(): ProviderId[] {
  const raw = (process.env.CRATOR_PROVIDER_PRIORITY || '').trim();
  if (!raw) return [...DEFAULT_PROVIDER_PRIORITY];

  const validSet = new Set<ProviderId>(DEFAULT_PROVIDER_PRIORITY);
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase() as ProviderId)
    .filter((id) => validSet.has(id));

  const deduped = Array.from(new Set(parsed));
  for (const fallbackId of DEFAULT_PROVIDER_PRIORITY) {
    if (!deduped.includes(fallbackId)) {
      deduped.push(fallbackId);
    }
  }
  return deduped;
}

function parseDisabledProviders(): Set<ProviderId> {
  const raw = (process.env.CRATOR_DISABLED_PROVIDERS || '').trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase() as ProviderId)
      .filter(Boolean)
  );
}

export class ProviderManager {
  private readonly providers = new Map<ProviderId, BaseProvider>();
  private readonly health = new ProviderHealthRegistry();
  private readonly sourceCache = new Map<string, CacheEntry>();
  private readonly disabledProviders: Set<ProviderId>;
  private preferences: PlaybackPreferences;

  constructor(customProviders?: BaseProvider[]) {
    const initialProviders: BaseProvider[] = customProviders || [
      new HDPlay4uProvider(),
      new VidRiftProvider(),
    ];

    for (const provider of initialProviders) {
      this.providers.set(provider.id, provider);
    }

    this.disabledProviders = parseDisabledProviders();
    this.preferences = {
      preferred_audio_language: 'original',
      preferred_subtitle_language: 'en',
      subtitles_enabled: false,
      auto_fallback: true,
      provider_priority: parseConfiguredPriority(),
    };
  }

  public getProviderIds(): ProviderId[] {
    return this.preferences.provider_priority.filter((id) => this.providers.has(id));
  }

  public getProvider(id: string): BaseProvider | null {
    return this.providers.get(id as ProviderId) || null;
  }

  public isEnabled(id: ProviderId): boolean {
    return this.providers.has(id) && !this.disabledProviders.has(id);
  }

  public getPreferences(): PlaybackPreferences {
    return {
      ...this.preferences,
      provider_priority: [...this.preferences.provider_priority],
    };
  }

  public updatePreferences(patch: Partial<PlaybackPreferences>): PlaybackPreferences {
    const validAudioLanguages = new Set<PreferredAudioLanguage>([
      'original',
      'hi',
      'en',
      'ta',
      'te',
      'ml',
      'ja',
      'ko',
    ]);

    if (patch.preferred_audio_language && validAudioLanguages.has(patch.preferred_audio_language)) {
      this.preferences.preferred_audio_language = patch.preferred_audio_language;
    }

    if (
      typeof patch.preferred_subtitle_language === 'string' &&
      /^[a-z]{2,8}(-[a-z0-9]{2,8})?$/i.test(patch.preferred_subtitle_language.trim())
    ) {
      this.preferences.preferred_subtitle_language = patch.preferred_subtitle_language
        .trim()
        .toLowerCase();
    }

    if (typeof patch.subtitles_enabled === 'boolean') {
      this.preferences.subtitles_enabled = patch.subtitles_enabled;
    }

    if (typeof patch.auto_fallback === 'boolean') {
      this.preferences.auto_fallback = patch.auto_fallback;
    }

    if (Array.isArray(patch.provider_priority) && patch.provider_priority.length > 0) {
      const validIds = patch.provider_priority.filter((id): id is ProviderId =>
        this.providers.has(id as ProviderId)
      );
      if (validIds.length > 0) {
        const merged = Array.from(new Set(validIds));
        for (const id of DEFAULT_PROVIDER_PRIORITY) {
          if (this.providers.has(id) && !merged.includes(id)) {
            merged.push(id);
          }
        }
        this.preferences.provider_priority = merged;
        this.sourceCache.clear();
      }
    }

    logProviderEvent('info', 'preferences_updated', {
      preferred_audio_language: this.preferences.preferred_audio_language,
      subtitles_enabled: this.preferences.subtitles_enabled,
      auto_fallback: this.preferences.auto_fallback,
    });

    return this.getPreferences();
  }

  public getCapabilitiesList(): ProviderCapabilities[] {
    return this.getProviderIds().map((id) => this.providers.get(id)!.getCapabilities());
  }

  public listProviders(): Array<{
    provider: ProviderId;
    name: string;
    provider_type: 'direct' | 'embed';
    enabled: boolean;
    priority: number;
    playback_modes: string[];
    documentation_url: string;
  }> {
    return this.getProviderIds().map((id, index) => {
      const p = this.providers.get(id)!;
      const caps = p.getCapabilities();
      return {
        provider: p.id,
        name: p.name,
        provider_type: p.providerType,
        enabled: this.isEnabled(p.id),
        priority: index + 1,
        playback_modes: caps.playback_modes,
        documentation_url: caps.documentation_url,
      };
    });
  }

  public async checkAllStatus(options: { force?: boolean } = {}): Promise<ProviderHealthStatus[]> {
    const orderedIds = this.getProviderIds();
    await Promise.allSettled(
      orderedIds.map(async (id) => {
        if (!this.isEnabled(id)) return;
        const provider = this.providers.get(id)!;
        await this.health.checkProvider(provider, options);
      })
    );

    return orderedIds.map((id, index) => {
      const provider = this.providers.get(id)!;
      return this.health.getStatusSnapshot(provider, index + 1, this.isEnabled(id));
    });
  }

  public async checkSingleStatus(
    providerId: string,
    options: { force?: boolean } = {}
  ): Promise<ProviderHealthStatus | null> {
    const provider = this.getProvider(providerId);
    if (!provider) return null;

    if (this.isEnabled(provider.id)) {
      await this.health.checkProvider(provider, options);
    }

    const index = this.getProviderIds().indexOf(provider.id);
    return this.health.getStatusSnapshot(
      provider,
      index >= 0 ? index + 1 : 99,
      this.isEnabled(provider.id)
    );
  }

  public recordClientFailure(providerId: ProviderId, reason: string): void {
    if (!this.providers.has(providerId)) return;
    this.health.recordFailure(providerId, reason);
  }

  public getHealthRegistry(): ProviderHealthRegistry {
    return this.health;
  }

  private async runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private buildCacheKey(
    contentType: ContentType,
    tmdbId: number,
    season?: number,
    episode?: number,
    preferredAudio?: string
  ): string {
    return `${contentType}:${tmdbId}:${season ?? 0}:${episode ?? 0}:${preferredAudio ?? 'original'}`;
  }

  private pruneExpiredCache(): void {
    const now = Date.now();
    if (this.sourceCache.size <= 200) return;
    for (const [k, v] of this.sourceCache.entries()) {
      if (now >= v.expiresAt) {
        this.sourceCache.delete(k);
      }
    }
  }

  public async resolveSources(params: {
    contentType: ContentType;
    tmdbId: number;
    season?: number;
    episode?: number;
    context?: ProviderLookupContext;
    bypassCache?: boolean;
  }): Promise<ResolvedSourcesResponse> {
    const { contentType, tmdbId, season, episode, bypassCache = false } = params;
    const preferredAudio =
      params.context?.preferredAudio || this.preferences.preferred_audio_language;
    const lookupContext: ProviderLookupContext = {
      ...params.context,
      preferredAudio,
    };

    const cacheKey = this.buildCacheKey(contentType, tmdbId, season, episode, preferredAudio);
    const cachedEntry = !bypassCache ? this.sourceCache.get(cacheKey) : undefined;
    if (cachedEntry && Date.now() < cachedEntry.expiresAt) {
      return {
        ...cachedEntry.response,
        cached: true,
      };
    }

    const orderedIds = this.getProviderIds();
    const sources: NormalizedSource[] = [];
    const unavailableProviders: ResolvedSourcesResponse['unavailable_providers'] = [];
    const seenUrls = new Set<string>();

    const results = await Promise.all(
      orderedIds.map(async (id, index) => {
        const provider = this.providers.get(id)!;
        const priority = index + 1;

        if (!this.isEnabled(id)) {
          return {
            id,
            name: provider.name,
            priority,
            source: null as NormalizedSource | null,
            error: 'Provider is disabled by server configuration.',
          };
        }

        if (this.health.isCircuitOpen(id)) {
          return {
            id,
            name: provider.name,
            priority,
            source: null as NormalizedSource | null,
            error: 'Provider temporarily skipped (circuit breaker open after repeated failures).',
          };
        }

        try {
          const raw = await this.runWithTimeout(
            contentType === 'tv'
              ? provider.getTvSources(tmdbId, season ?? 1, episode ?? 1, lookupContext)
              : provider.getMovieSources(tmdbId, lookupContext),
            PROVIDER_LOOKUP_TIMEOUT_MS,
            provider.name
          );
          return {
            id,
            name: provider.name,
            priority,
            source: { ...raw, priority },
            error: null as string | null,
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Provider lookup failed';
          this.health.recordFailure(id, message);
          logProviderEvent('warn', 'source_lookup_failed', {
            provider: id,
            content_type: contentType,
            tmdb_id: tmdbId,
            error: message,
          });
          return {
            id,
            name: provider.name,
            priority,
            source: null as NormalizedSource | null,
            error: message,
          };
        }
      })
    );

    for (const entry of results) {
      if (entry.source && entry.source.available) {
        const canonicalTarget = (entry.source.playback_url || entry.source.embed_url || '').trim();
        if (!canonicalTarget) {
          unavailableProviders.push({
            provider: entry.id,
            provider_name: entry.name,
            reason: 'No validated playback or embed URL returned.',
          });
          continue;
        }
        // Deduplicate equivalent sources
        if (seenUrls.has(canonicalTarget)) {
          continue;
        }
        seenUrls.add(canonicalTarget);
        sources.push(entry.source);
      } else {
        unavailableProviders.push({
          provider: entry.id,
          provider_name: entry.name,
          reason: entry.error || entry.source?.reason || 'No playable source available.',
        });
      }
    }

    sources.sort((a, b) => a.priority - b.priority);

    const response: ResolvedSourcesResponse = {
      success: true,
      content_type: contentType,
      tmdb_id: tmdbId,
      ...(contentType === 'tv' ? { season: season ?? 1, episode: episode ?? 1 } : {}),
      available_count: sources.length,
      recommended_provider: sources[0]?.provider ?? null,
      sources,
      unavailable_providers: unavailableProviders,
      cached: false,
      resolved_at: new Date().toISOString(),
    };

    // Only cache when startAt is not customized so per-user resume offsets stay accurate
    if (!lookupContext.startAt) {
      this.pruneExpiredCache();
      this.sourceCache.set(cacheKey, {
        expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
        response,
      });
    }

    return response;
  }
}

export const providerManager = new ProviderManager();
