import { BaseProvider } from './base.ts';
import { safeProbeUrl } from './security.ts';
import type {
  ContentType,
  NormalizedSource,
  ProviderAvailabilityCheck,
  ProviderCapabilities,
  ProviderLookupContext,
} from './types.ts';

const IMDB_ID_PATTERN = /^tt\d{5,12}$/i;
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const POSITIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 15 * 60 * 1000;

interface ImdbCacheEntry {
  imdbId: string | null;
  expiresAt: number;
}

function getTmdbKey(): string {
  return (process.env.TMDB_API_KEY || process.env.TMDB_READ_TOKEN || '').trim();
}

function normalizeImdbId(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return IMDB_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function padTwo(value: number): string {
  return String(Math.max(1, Math.floor(value))).padStart(2, '0');
}

export class HDPlay4uProvider extends BaseProvider {
  public readonly id = 'hdplay4u' as const;
  public readonly name = 'HDPlay4u';
  public readonly providerType = 'embed' as const;
  public readonly allowedHosts = ['hdplay4u.net'] as const;

  private readonly imdbCache = new Map<string, ImdbCacheEntry>();

  public getCapabilities(): ProviderCapabilities {
    return {
      provider: this.id,
      name: this.name,
      provider_type: this.providerType,
      playback_modes: ['iframe'],
      movies: true,
      tv: true,
      anime: false,
      direct_mp4: false,
      direct_hls: false,
      multi_audio_api: false,
      subtitle_api: false,
      embed_iframe: true,
      sandbox_compatible: false,
      documentation_url: 'https://hdplay4u.net/',
      notes:
        'IMDb-based iframe embed provider supporting https://hdplay4u.net/{imdb_id} for movies and https://hdplay4u.net/series/{imdb_id}/s-{ss}/ep-{ee} for TV episodes. Sends CSP frame-ancestors * and resolves IMDb IDs from TMDB on the backend.',
    };
  }

  public async checkAvailability(): Promise<ProviderAvailabilityCheck> {
    const probe = await safeProbeUrl('https://hdplay4u.net/tt0137523', this.allowedHosts, {
      timeoutMs: 4500,
      retries: 0,
      method: 'HEAD',
    });
    const botProtected = probe.status === 403;
    return {
      provider: this.id,
      reachable: probe.ok || botProtected,
      http_status: probe.status,
      response_time_ms: probe.responseTimeMs,
      bot_protected: botProtected,
      error: probe.ok
        ? null
        : botProtected
          ? 'Server probe received HTTP 403 (bot-protected; browser iframe playback may still work)'
          : probe.error || 'HDPlay4u unreachable',
      checked_at: new Date().toISOString(),
    };
  }

  private async resolveImdbId(
    contentType: ContentType,
    tmdbId: number,
    context?: ProviderLookupContext
  ): Promise<string | null> {
    const directImdb = normalizeImdbId(context?.imdbId);
    if (directImdb) return directImdb;

    const cacheKey = `${contentType}:${tmdbId}`;
    const cached = this.imdbCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.imdbId;
    }

    const apiKey = getTmdbKey();
    if (!apiKey) {
      return null;
    }

    const isBearer = apiKey.startsWith('ey');
    const endpoint =
      contentType === 'tv' ? `/tv/${tmdbId}/external_ids` : `/movie/${tmdbId}`;
    const url = new URL(`${TMDB_BASE_URL}${endpoint}`);
    if (!isBearer) {
      url.searchParams.set('api_key', apiKey);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'CRATOR-Cinema-4K/3.0',
    };
    if (isBearer) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);

    try {
      const res = await fetch(url.toString(), { headers, signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as { imdb_id?: string | null };
      const imdbId = normalizeImdbId(data?.imdb_id);

      if (this.imdbCache.size > 1000) {
        const now = Date.now();
        for (const [k, v] of this.imdbCache.entries()) {
          if (now >= v.expiresAt) this.imdbCache.delete(k);
        }
      }
      this.imdbCache.set(cacheKey, {
        imdbId,
        expiresAt: Date.now() + (imdbId ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
      });
      return imdbId;
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  private async verifyEmbedUrl(
    contentType: ContentType,
    tmdbId: number,
    embedUrl: string,
    season?: number,
    episode?: number
  ): Promise<NormalizedSource> {
    const probe = await safeProbeUrl(embedUrl, this.allowedHosts, {
      timeoutMs: 2800,
      retries: 0,
      method: 'HEAD',
    });

    if (probe.status === 404) {
      return this.normalizeResponse({
        contentType,
        tmdbId,
        season,
        episode,
        playbackMode: 'iframe',
        embedUrl,
        available: false,
        status: 'unavailable',
        reason: 'This title or episode is not indexed on HDPlay4u (HTTP 404).',
      });
    }

    return this.normalizeResponse({
      contentType,
      tmdbId,
      season,
      episode,
      playbackMode: 'iframe',
      embedUrl,
      available: true,
      status: probe.ok ? 'ready' : 'degraded',
      ...(probe.ok
        ? {}
        : {
            reason:
              probe.status === 403
                ? 'Server probe hit bot protection; browser iframe playback remains available.'
                : 'HDPlay4u probe timed out; browser iframe may still load.',
          }),
    });
  }

  public async getMovieSources(
    tmdbId: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource> {
    const imdbId = await this.resolveImdbId('movie', tmdbId, context);
    if (!imdbId) {
      return this.normalizeResponse({
        contentType: 'movie',
        tmdbId,
        playbackMode: 'iframe',
        embedUrl: null,
        available: false,
        status: 'unavailable',
        reason: 'No IMDb ID found for this movie (required by HDPlay4u).',
      });
    }

    const embedUrl = `https://hdplay4u.net/${imdbId}`;
    return this.verifyEmbedUrl('movie', tmdbId, embedUrl);
  }

  public async getTvSources(
    tmdbId: number,
    season: number,
    episode: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource> {
    const imdbId = await this.resolveImdbId('tv', tmdbId, context);
    if (!imdbId) {
      return this.normalizeResponse({
        contentType: 'tv',
        tmdbId,
        season,
        episode,
        playbackMode: 'iframe',
        embedUrl: null,
        available: false,
        status: 'unavailable',
        reason: 'No IMDb ID found for this series (required by HDPlay4u).',
      });
    }

    const embedUrl = `https://hdplay4u.net/series/${imdbId}/s-${padTwo(season)}/ep-${padTwo(episode)}`;
    return this.verifyEmbedUrl('tv', tmdbId, embedUrl, season, episode);
  }
}
