import type {
  AudioTrackMetadata,
  ContentType,
  DirectStreamVariant,
  NormalizedSource,
  PlaybackMode,
  ProviderAvailabilityCheck,
  ProviderCapabilities,
  ProviderId,
  ProviderLookupContext,
  ProviderType,
  SubtitleTrackMetadata,
} from './types.ts';
import { validateExternalPlaybackUrl } from './security.ts';

export interface NormalizeSourceInput {
  contentType: ContentType;
  tmdbId: number;
  season?: number;
  episode?: number;
  playbackMode: PlaybackMode;
  playbackUrl?: string | null;
  embedUrl?: string | null;
  directStreams?: DirectStreamVariant[];
  audioTracks?: AudioTrackMetadata[];
  subtitleTracks?: SubtitleTrackMetadata[];
  available: boolean;
  status?: 'ready' | 'unavailable' | 'degraded';
  reason?: string;
  priority?: number;
}

export abstract class BaseProvider {
  public abstract readonly id: ProviderId;
  public abstract readonly name: string;
  public abstract readonly providerType: ProviderType;
  public abstract readonly allowedHosts: readonly string[];

  public abstract getCapabilities(): ProviderCapabilities;

  public abstract checkAvailability(): Promise<ProviderAvailabilityCheck>;

  public abstract getMovieSources(
    tmdbId: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource>;

  public abstract getTvSources(
    tmdbId: number,
    season: number,
    episode: number,
    context?: ProviderLookupContext
  ): Promise<NormalizedSource>;

  /**
   * Normalizes and validates provider output into CRATOR's canonical source schema.
   * Enforces strict separation between direct streams and iframe embeds, plus HTTPS/SSRF checks.
   */
  public normalizeResponse(input: NormalizeSourceInput): NormalizedSource {
    const capabilities = this.getCapabilities();
    const checkedAt = new Date().toISOString();

    let safePlaybackUrl: string | null = null;
    let safeEmbedUrl: string | null = null;
    let safeEmbedOrigin: string | null = null;
    const safeDirectStreams: DirectStreamVariant[] = [];

    if (this.providerType === 'direct') {
      const hostAllowlist = this.allowedHosts.length > 0 ? this.allowedHosts : undefined;
      if (input.playbackUrl) {
        const check = validateExternalPlaybackUrl(input.playbackUrl, hostAllowlist);
        if (check.valid && check.normalizedUrl) {
          safePlaybackUrl = check.normalizedUrl;
        }
      }

      for (const variant of input.directStreams || []) {
        const check = validateExternalPlaybackUrl(variant.url, hostAllowlist);
        if (check.valid && check.normalizedUrl) {
          safeDirectStreams.push({ ...variant, url: check.normalizedUrl });
        }
      }

      if (!safePlaybackUrl && safeDirectStreams.length > 0) {
        safePlaybackUrl = safeDirectStreams[0].url;
      }
    } else {
      // Embed providers MUST NEVER classify an iframe URL as a direct playback_url
      if (input.embedUrl) {
        const check = validateExternalPlaybackUrl(input.embedUrl, this.allowedHosts);
        if (check.valid && check.normalizedUrl) {
          safeEmbedUrl = check.normalizedUrl;
          safeEmbedOrigin = check.origin;
        }
      }
    }

    const safeSubtitles: SubtitleTrackMetadata[] = [];
    const subtitleAllowlist = this.allowedHosts.length > 0 ? this.allowedHosts : undefined;
    for (const track of input.subtitleTracks || []) {
      if (track.url) {
        const check = validateExternalPlaybackUrl(track.url, subtitleAllowlist);
        if (check.valid && check.normalizedUrl) {
          safeSubtitles.push({ ...track, url: check.normalizedUrl });
        }
      } else {
        safeSubtitles.push(track);
      }
    }

    const hasUsableTarget =
      this.providerType === 'direct' ? Boolean(safePlaybackUrl) : Boolean(safeEmbedUrl);
    const available = Boolean(input.available && hasUsableTarget);

    return {
      provider: this.id,
      provider_name: this.name,
      provider_type: this.providerType,
      content_type: input.contentType,
      tmdb_id: input.tmdbId,
      ...(input.contentType === 'tv'
        ? { season: input.season ?? 1, episode: input.episode ?? 1 }
        : {}),
      playback_mode: this.providerType === 'embed' ? 'iframe' : input.playbackMode,
      playback_url: safePlaybackUrl,
      embed_url: safeEmbedUrl,
      embed_origin: safeEmbedOrigin,
      sandbox_compatible: capabilities.sandbox_compatible,
      direct_streams: safeDirectStreams,
      audio_tracks: input.audioTracks || [],
      subtitle_tracks: safeSubtitles,
      available,
      status: available ? input.status || 'ready' : 'unavailable',
      ...(input.reason ? { reason: input.reason } : {}),
      priority: input.priority ?? 99,
      checked_at: checkedAt,
    };
  }
}
