import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X,
  Loader2,
  RefreshCw,
  AlertCircle,
  Info,
  Server,
  Check,
} from 'lucide-react';
import type { MediaItem, Episode } from '../types';
import type { NormalizedSource } from '../types/providers';
import { fetchMovieSources, fetchTvSources } from '../services/providersApi';
import {
  buildVidRiftEmbedUrl,
  extractTmdbNumericId,
  isTrustedVidRiftOrigin,
  parseVidRiftProgressMessage,
  postVidRiftCommand,
  sendVidRiftNextUpInfo,
} from '../services/vidrift';
import { GlassButton } from './GlassButton';

export interface VideoPlayerProps {
  item: MediaItem | null;
  episode?: Episode;
  seasonEpisodes?: Episode[];
  initialTimeSeconds?: number;
  onClose: () => void;
  onViewDetails?: (item: MediaItem) => void;
  onOpenStatus?: () => void;
  onNextEpisode?: () => void;
  onPreviousEpisode?: () => void;
  onSelectEpisode?: (episode: Episode) => void;
  hasNextEpisode?: boolean;
  hasPreviousEpisode?: boolean;
  nextEpisode?: Episode;
  onProgress?: (progressData: {
    mediaId: string;
    tmdbId?: number;
    season?: number;
    episode?: number;
    currentTime: number;
    duration: number;
    progressPercent: number;
  }) => void;
  onEpisodeChange?: (season: number, episode: number) => void;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  item,
  episode,
  initialTimeSeconds,
  onClose,
  onViewDetails,
  onNextEpisode,
  hasNextEpisode = false,
  nextEpisode,
  onProgress,
  onEpisodeChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const serverMenuRef = useRef<HTMLDivElement>(null);
  const lastProgressSentRef = useRef<number>(0);

  // Lock resume offset & active session key so live onProgress ticks never reload the iframe
  const sessionStartRef = useRef<{ key: string; seconds: number | undefined }>({
    key: '',
    seconds: undefined,
  });
  const lastLoadedKeyRef = useRef<string>('');
  const internalEpisodeKeyRef = useRef<string>('');
  const itemRef = useRef<MediaItem | null>(item);
  const episodeRef = useRef<Episode | undefined>(episode);
  itemRef.current = item;
  episodeRef.current = episode;

  const [currentSeason, setCurrentSeason] = useState<number>(episode?.seasonNumber ?? 1);
  const [currentEpisode, setCurrentEpisode] = useState<number>(episode?.episodeNumber ?? 1);
  const [availableSources, setAvailableSources] = useState<NormalizedSource[]>([]);
  const [activeProvider, setActiveProvider] = useState<string>('hdplay4u');
  const [embedUrl, setEmbedUrl] = useState<string>('');
  const [tmdbNumericId, setTmdbNumericId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [serverMenuOpen, setServerMenuOpen] = useState<boolean>(false);

  const isTv = item ? item.type === 'series' || item.type === 'anime' : false;
  const itemId = item?.id ?? '';

  useEffect(() => {
    setCurrentSeason(episode?.seasonNumber ?? 1);
    setCurrentEpisode(episode?.episodeNumber ?? 1);
    setServerMenuOpen(false);
  }, [itemId, episode?.seasonNumber, episode?.episodeNumber]);

  // Lock body scroll while player is mounted
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Close server menu when clicking outside
  useEffect(() => {
    if (!serverMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (serverMenuRef.current && !serverMenuRef.current.contains(e.target as Node)) {
        setServerMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [serverMenuOpen]);

  const titleToDisplay = item
    ? isTv
      ? `${item.title} — S${currentSeason}:E${currentEpisode}`
      : item.title
    : '';

  const activeSourceName =
    availableSources.find((s) => s.provider === activeProvider)?.provider_name ||
    (activeProvider === 'hdplay4u' ? 'HDPlay4u' : 'VidRift');

  const sessionKey = itemId
    ? `${itemId}:${isTv ? currentSeason : 0}:${isTv ? currentEpisode : 0}`
    : '';

  if (sessionKey && sessionStartRef.current.key !== sessionKey) {
    sessionStartRef.current = { key: sessionKey, seconds: initialTimeSeconds };
    lastProgressSentRef.current = 0;
  }

  const loadPlayback = useCallback(async () => {
    const activeItem = itemRef.current;
    const activeEpisode = episodeRef.current;
    if (!activeItem || !sessionKey) return;

    const loadKey = `${sessionKey}:${reloadKey}`;
    if (lastLoadedKeyRef.current === loadKey) return;

    // If VidRift already switched to this episode internally, skip tearing down the iframe
    if (internalEpisodeKeyRef.current === sessionKey && reloadKey === 0) {
      internalEpisodeKeyRef.current = '';
      lastLoadedKeyRef.current = loadKey;
      return;
    }

    lastLoadedKeyRef.current = loadKey;

    const lockedStartAt = sessionStartRef.current.seconds;
    const computedTitle = isTv
      ? `${activeItem.title} — S${currentSeason}:E${currentEpisode}`
      : activeItem.title;

    setIsLoading(true);
    setErrorMessage(null);
    setErrorCode(null);
    setEmbedUrl('');
    setServerMenuOpen(false);

    const numericId = extractTmdbNumericId(activeItem);
    setTmdbNumericId(numericId);

    const anilistParsed = activeItem.anilistId
      ? Number.parseInt(String(activeItem.anilistId), 10)
      : NaN;
    const numericAnilistId =
      Number.isInteger(anilistParsed) && anilistParsed > 0 ? anilistParsed : undefined;

    if (!numericId) {
      const localUrl = buildVidRiftEmbedUrl(
        activeItem,
        isTv
          ? {
              id: `ep-${currentSeason}-${currentEpisode}`,
              seasonNumber: currentSeason,
              episodeNumber: currentEpisode,
              title: activeEpisode?.title || `Episode ${currentEpisode}`,
              runtime: activeEpisode?.runtime || '',
              synopsis: activeEpisode?.synopsis || '',
              thumbnail: activeEpisode?.thumbnail || '',
            }
          : undefined,
        {
          autoPlay: true,
          autonext: false,
          title: computedTitle,
          startAt: lockedStartAt,
        }
      );

      if (localUrl) {
        setAvailableSources([
          {
            provider: 'vidrift',
            provider_name: 'VidRift',
            provider_type: 'embed',
            content_type: isTv ? 'tv' : 'movie',
            tmdb_id: 0,
            playback_mode: 'iframe',
            playback_url: null,
            embed_url: localUrl,
            embed_origin: 'https://embed.vidrift.net',
            sandbox_compatible: false,
            direct_streams: [],
            audio_tracks: [],
            subtitle_tracks: [],
            available: true,
            status: 'ready',
            priority: 1,
            checked_at: new Date().toISOString(),
          },
        ]);
        setActiveProvider('vidrift');
        setEmbedUrl(localUrl);
      } else {
        setAvailableSources([]);
        setErrorMessage('This title does not have a valid TMDB or AniList ID for playback.');
        setErrorCode('MISSING_MEDIA_ID');
        setIsLoading(false);
      }
      return;
    }

    try {
      const res = isTv
        ? await fetchTvSources(numericId, currentSeason, currentEpisode, {
            title: computedTitle,
            startAt: lockedStartAt,
            anilistId: numericAnilistId,
          })
        : await fetchMovieSources(numericId, {
            title: computedTitle,
            startAt: lockedStartAt,
          });

      // Ignore stale responses if the user navigated to a different title/episode
      if (lastLoadedKeyRef.current !== loadKey) return;

      const playableList = (res.sources || []).filter(
        (s: NormalizedSource) => s.available && Boolean(s.embed_url)
      );

      setAvailableSources(playableList);

      if (playableList.length > 0) {
        const primary = playableList[0];
        setActiveProvider(primary.provider);
        setEmbedUrl(primary.embed_url || '');
      } else {
        setErrorMessage('No playable stream is currently available for this title.');
        setErrorCode('SOURCE_UNAVAILABLE');
        setIsLoading(false);
      }
    } catch {
      if (lastLoadedKeyRef.current !== loadKey) return;
      const fallbackUrl = buildVidRiftEmbedUrl(activeItem, activeEpisode, {
        autoPlay: true,
        autonext: false,
        title: computedTitle,
        startAt: lockedStartAt,
      });
      if (fallbackUrl) {
        setAvailableSources([
          {
            provider: 'vidrift',
            provider_name: 'VidRift',
            provider_type: 'embed',
            content_type: isTv ? 'tv' : 'movie',
            tmdb_id: numericId,
            playback_mode: 'iframe',
            playback_url: null,
            embed_url: fallbackUrl,
            embed_origin: 'https://embed.vidrift.net',
            sandbox_compatible: false,
            direct_streams: [],
            audio_tracks: [],
            subtitle_tracks: [],
            available: true,
            status: 'degraded',
            priority: 2,
            checked_at: new Date().toISOString(),
          },
        ]);
        setActiveProvider('vidrift');
        setEmbedUrl(fallbackUrl);
      } else {
        setAvailableSources([]);
        setErrorMessage('Unable to connect to the streaming service. Please try again.');
        setErrorCode('PROVIDER_NETWORK_ERROR');
        setIsLoading(false);
      }
    }
  }, [sessionKey, reloadKey, isTv, currentSeason, currentEpisode]);

  useEffect(() => {
    loadPlayback();
  }, [loadPlayback]);

  const handleSwitchServer = useCallback((source: NormalizedSource) => {
    setServerMenuOpen(false);
    if (!source.embed_url || source.provider === activeProvider) return;
    setIsLoading(true);
    setErrorMessage(null);
    setErrorCode(null);
    setActiveProvider(source.provider);
    setEmbedUrl(source.embed_url);
  }, [activeProvider]);

  // Listen for VidRift progress & episode-change postMessage events
  useEffect(() => {
    if (!item) return;

    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedVidRiftOrigin(event.origin)) return;

      const parsed = parseVidRiftProgressMessage(event.data);
      if (parsed && onProgress) {
        const now = Date.now();
        if (now - lastProgressSentRef.current >= 2500 || parsed.progressPercent >= 95) {
          lastProgressSentRef.current = now;
          onProgress({
            mediaId: item.id,
            tmdbId: tmdbNumericId ?? undefined,
            season: isTv ? parsed.season ?? currentSeason : undefined,
            episode: isTv ? parsed.episode ?? currentEpisode : undefined,
            currentTime: parsed.currentTime,
            duration: parsed.duration,
            progressPercent: parsed.progressPercent,
          });
        }
      }

      try {
        const raw = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (raw && typeof raw === 'object') {
          const payload = raw as Record<string, unknown>;
          const type = String(payload.type || payload.event || '').toLowerCase();

          if (type === 'episodechange' || type === 'vidrift:episode-change') {
            const nextS = Number(payload.season);
            const nextE = Number(payload.episode);
            if (Number.isInteger(nextS) && nextS > 0 && Number.isInteger(nextE) && nextE > 0) {
              internalEpisodeKeyRef.current = `${item.id}:${nextS}:${nextE}`;
              setCurrentSeason(nextS);
              setCurrentEpisode(nextE);
              onEpisodeChange?.(nextS, nextE);
            }
          } else if (
            (type === 'ended' || type === 'vidrift:next-episode') &&
            hasNextEpisode &&
            onNextEpisode
          ) {
            onNextEpisode();
          }
        }
      } catch {
        // Ignore malformed non-JSON messages
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [
    item,
    isTv,
    currentSeason,
    currentEpisode,
    tmdbNumericId,
    onProgress,
    onEpisodeChange,
    hasNextEpisode,
    onNextEpisode,
  ]);

  // Send Next Up episode metadata to VidRift iframe when loaded
  const handleIframeLoad = useCallback(() => {
    setIsLoading(false);
    if (
      activeProvider === 'vidrift' &&
      iframeRef.current &&
      isTv &&
      hasNextEpisode &&
      nextEpisode
    ) {
      sendVidRiftNextUpInfo(iframeRef.current, {
        season: nextEpisode.seasonNumber ?? currentSeason,
        episode: nextEpisode.episodeNumber,
        title: nextEpisode.title,
        stillUrl: nextEpisode.thumbnail,
        synopsis: nextEpisode.synopsis,
      });
    }
  }, [activeProvider, isTv, hasNextEpisode, nextEpisode, currentSeason]);

  // Fullscreen change synchronization
  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      if (activeProvider === 'vidrift' && iframeRef.current?.contentWindow) {
        postVidRiftCommand(iframeRef.current, {
          type: 'vidrift:fullscreen-state',
          on: active,
        });
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, [activeProvider]);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts matching GitHub player
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (serverMenuOpen) {
          setServerMenuOpen(false);
        } else if (!document.fullscreenElement) {
          onClose();
        }
      } else if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, toggleFullscreen, serverMenuOpen]);

  if (!item) return null;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 bg-black flex items-center justify-center select-none overflow-hidden"
    >
      {/* 1. Embedded Player */}
      <div className="relative w-full h-full flex items-center justify-center bg-black">
        {embedUrl && !errorMessage && (
          <iframe
            key={`${activeProvider}-${embedUrl}-${reloadKey}`}
            ref={iframeRef}
            src={embedUrl}
            title={titleToDisplay}
            className="w-full h-full border-0 bg-black"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen
            referrerPolicy="origin-when-cross-origin"
            onLoad={handleIframeLoad}
          />
        )}
      </div>

      {/* 2. Loading Overlay */}
      {isLoading && !errorMessage && (
        <div className="glass-backdrop absolute inset-0 flex flex-col items-center justify-center p-4 z-40 pointer-events-none">
          <div className="glass-panel rounded-2xl px-8 py-6 flex flex-col items-center gap-3.5 text-center">
            <Loader2 className="w-9 h-9 text-white animate-spin" />
            <div className="space-y-1">
              <h3 className="text-[#f3f0ea] font-semibold text-sm">
                Loading Stream
              </h3>
              <p className="text-xs text-[#9a9ba1] font-mono">Title: {item.title}</p>
            </div>
          </div>
        </div>
      )}

      {/* 3. Error Overlay */}
      {errorMessage && !isLoading && (
        <div className="glass-backdrop absolute inset-0 flex flex-col items-center justify-center p-6 z-40">
          <div className="glass-panel rounded-2xl p-6 sm:p-8 text-center max-w-xl w-full space-y-5">
            <div className="w-16 h-16 rounded-2xl bg-rose-950/60 border border-rose-400/40 flex items-center justify-center shadow-2xl text-rose-300 mx-auto">
              <AlertCircle className="w-8 h-8" />
            </div>

            <div className="space-y-2">
              <h2 className="font-display font-bold text-xl md:text-2xl text-[#f3f0ea]">
                Playback Unavailable
              </h2>
              <p className="text-sm font-medium text-[#c9c7cc]">
                {errorMessage}
              </p>
              {errorCode && (
                <span className="glass-badge inline-block px-3 py-1 rounded-full text-[11px] font-mono text-[#c9c7cc]">
                  Code: {errorCode}
                </span>
              )}
            </div>

            {/* Action CTAs */}
            <div className="flex items-center justify-center gap-3 flex-wrap pt-2">
              <GlassButton
                variant="primary"
                size="md"
                refractive={true}
                onClick={() => setReloadKey((k) => k + 1)}
                leftIcon={<RefreshCw className="w-4 h-4" />}
              >
                <span>Retry Playback</span>
              </GlassButton>

              {onViewDetails && item && (
                <GlassButton
                  variant="secondary"
                  size="md"
                  onClick={() => onViewDetails(item)}
                  leftIcon={<Info className="w-4 h-4 text-[#c9c7cc]" />}
                >
                  <span>Details &amp; Episodes</span>
                </GlassButton>
              )}

              <GlassButton
                variant="secondary"
                size="md"
                onClick={onClose}
              >
                Back to Catalog
              </GlassButton>
            </div>
          </div>
        </div>
      )}

      {/* 4. Top Header Bar */}
      <div className="glass-overlay-bar absolute top-0 left-0 right-0 p-4 md:p-6 flex items-center justify-between gap-3 z-30 pointer-events-auto transition-opacity duration-300">
        <div className="flex items-center gap-3 min-w-0">
          <GlassButton
            variant="icon"
            size="icon"
            shape="circle"
            refractive={true}
            onClick={onClose}
            className="shrink-0"
            aria-label="Back to title"
            title="Exit player (Esc)"
          >
            <X className="w-5 h-5" />
          </GlassButton>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-base md:text-lg text-[#f3f0ea] truncate max-w-[54vw] sm:max-w-md md:max-w-xl">
              {titleToDisplay}
            </h2>
            <div className="flex items-center gap-2 text-xs text-[#c9c7cc]">
              <span className="glass-badge font-mono px-2 py-0.5 rounded-full text-[11px] text-[#f3f0ea]">
                4K Ultra HD
              </span>
              {isTv && (
                <span className="text-[11px] font-mono text-[#9a9ba1] hidden sm:inline">
                  Season {currentSeason} · Episode {currentEpisode}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Top Right: Server Change Button */}
        <div ref={serverMenuRef} className="relative flex items-center gap-2.5 shrink-0">
          <GlassButton
            variant="pill"
            size="sm"
            shape="pill"
            refractive={true}
            active={serverMenuOpen}
            onClick={() => setServerMenuOpen((open) => !open)}
            title="Change Server"
            aria-label="Change Server"
            aria-expanded={serverMenuOpen}
            aria-haspopup="menu"
            leftIcon={<Server className="w-3.5 h-3.5" />}
          >
            <span>{activeSourceName}</span>
          </GlassButton>

          {serverMenuOpen && (
            <div
              role="menu"
              aria-label="Select streaming server"
              className="glass-panel absolute top-full right-0 mt-2 w-52 rounded-2xl border border-white/15 p-1.5 shadow-2xl z-50 space-y-1"
            >
              <div className="px-2.5 py-1 text-[10px] font-mono uppercase tracking-wider text-[#9a9ba1]">
                Select Server
              </div>
              {availableSources.length > 0 ? (
                availableSources.map((src, idx) => {
                  const isActive = src.provider === activeProvider;
                  return (
                    <button
                      key={src.provider}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      onClick={() => handleSwitchServer(src)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-white/15 text-[#f3f0ea] font-semibold'
                          : 'text-[#c9c7cc] hover:bg-white/10 hover:text-[#f3f0ea]'
                      }`}
                    >
                      <span className="truncate">
                        {src.provider_name}
                        <span className="ml-1.5 text-[10px] font-mono text-[#9a9ba1]">
                          {idx === 0 ? 'Primary' : 'Backup'}
                        </span>
                      </span>
                      {isActive && <Check className="w-3.5 h-3.5 shrink-0 text-[#f3f0ea]" />}
                    </button>
                  );
                })
              ) : (
                <div className="px-3 py-2 text-xs text-[#9a9ba1]">No servers available</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
