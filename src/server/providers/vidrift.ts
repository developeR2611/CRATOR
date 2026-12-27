import { BaseProvider } from './base.ts';
import { safeProbeUrl } from './security.ts';
import type {
  NormalizedSource,
  ProviderAvailabilityCheck,
  ProviderCapabilities,
  ProviderLookupContext,
} from './types.ts';

export class VidRiftProvider extends BaseProvider {
  public readonly id = 'vidrift' as const;
  public readonly name = 'VidRift';
  public readonly providerType = 'embed' as const;
  public readonly allowedHosts = ['embed.vidrift.net'] as const;

  public getCapabilities(): ProviderCapabilities {
    return {
      provider: this.id,
      name: this.name,
      provider_type: this.providerType,
      playback_modes: ['iframe'],
      movies: true,
      tv: true,
      anime: true,
      direct_mp4: false,
      direct_hls: false,
      multi_audio_api: false,
      subtitle_api: false,
      embed_iframe: true,
      sandbox_compatible: false,
      documentation_url: 'https://embed.vidrift.net/',
      notes:
        'Existing CRATOR VidRift iframe integration supporting /embed/movie/{tmdb_id}, /embed/tv/{tmdb_id}/{season}/{episode}, and /embed/anilist/{anilist_id}/{episode} with postMessage progress sync. Server-side probes may return HTTP 403 due to bot protection while browser iframes remain usable.',
    };
  }

  public async checkAvailability(): Promise<ProviderAvailabilityCheck> {
    const probe = await safeProbeUrl(
      'https://embed.vidrift.net/embed/movie/550',
      this.allowedHosts,
      {
        timeoutMs: 4500,
        retries: 0,
        method: 'GET',
      }
    );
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
          ? 'Server probe received HTTP 403 (bot-protected; browser iframe playback remains supported)'
          : probe.error || 'VidRift unreachable',
      checked_at: new Date().toISOString(),
    };
  }

  private appendParams(baseUrl: string, context?: ProviderLookupContext): string {
    const url = new URL(baseUrl);
    url.searchParams.set('autoPlay', 'true');
    url.searchParams.set('autonext', '0');
    if (context?.title) {
      url.searchParams.set('title', context.title);
    }
    if (context?.startAt && Number.isFinite(context.startAt) && context.startAt > 5) {
      url.searchParams.set('progress', String(Math.floor(context.startAt)));
    }
    return url.toString();
  }

  public async getMovieSources(
    tmdbId: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource> {
    const embedUrl = this.appendParams(`https://embed.vidrift.net/embed/movie/${tmdbId}`, context);
    return this.normalizeResponse({
      contentType: 'movie',
      tmdbId,
      playbackMode: 'iframe',
      embedUrl,
      available: true,
      status: 'ready',
    });
  }

  public async getTvSources(
    tmdbId: number,
    season: number,
    episode: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource> {
    const base =
      context?.anilistId && Number.isInteger(context.anilistId) && context.anilistId > 0
        ? `https://embed.vidrift.net/embed/anilist/${context.anilistId}/${episode}`
        : `https://embed.vidrift.net/embed/tv/${tmdbId}/${season}/${episode}`;
    const embedUrl = this.appendParams(base, context);
    return this.normalizeResponse({
      contentType: 'tv',
      tmdbId,
      season,
      episode,
      playbackMode: 'iframe',
      embedUrl,
      available: true,
      status: 'ready',
    });
  }
}
