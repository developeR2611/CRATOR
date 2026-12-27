import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ArrowLeft, ArrowRight, Film, Loader2 } from 'lucide-react';
import { Header } from './components/Header';
import { HeroSection } from './components/HeroSection';
import { MediaCarousel } from './components/MediaCarousel';
import { ContinueWatching } from './components/ContinueWatching';
import { NewEpisodes } from './components/NewEpisodes';
import { ExploreGrid } from './components/ExploreGrid';
import { DetailModal } from './components/DetailModal';
import { VideoPlayer } from './components/VideoPlayer';
import { SearchView } from './components/SearchView';
import { WatchlistView } from './components/WatchlistView';
import { StreamingStatusView } from './components/StreamingStatusView';
import { Toast } from './components/Toast';
import { GlassButton } from './components/GlassButton';

import {
  MEDIA_CATALOG,
  INITIAL_CONTINUE_WATCHING,
} from './data/mockData';
import {
  MediaItem,
  Episode,
  ContinueWatchingItem,
} from './types';
import {
  getStoredWatchlist,
  saveStoredWatchlist,
} from './services/supabase';
import {
  getTmdbTrending,
  getTmdbPopular,
  getTmdbTopRated,
  getTmdbDetail,
  getTmdbSeasonEpisodes,
  getTmdbStatus,
  TmdbStatus,
} from './services/tmdb';
import { isMediaUnreleased } from './services/availability';
import {
  AppRoute,
  TAB_PATHS,
  buildTitlePath,
  buildWatchPath,
  isItemTv,
  parseAppRoute,
} from './utils/router';

function stripIdPrefix(raw: string): string {
  return raw.replace(/^tmdb-(movie|tv|series)-/i, '');
}

function findMediaInList(
  list: MediaItem[],
  id: string,
  mediaType: 'movie' | 'tv' | 'auto'
): MediaItem | null {
  const cleanId = stripIdPrefix(id).toLowerCase();
  const rawLower = id.toLowerCase();

  for (const item of list) {
    const itemIsTv = isItemTv(item);
    if (mediaType === 'movie' && itemIsTv) continue;
    if (mediaType === 'tv' && !itemIsTv) continue;

    if (item.id.toLowerCase() === rawLower) return item;
    if (item.tmdbId && String(item.tmdbId) === cleanId) return item;
    if (stripIdPrefix(item.id).toLowerCase() === cleanId) return item;
  }

  return null;
}

export default function App() {
  // Multi-page Router State
  const [route, setRoute] = useState<AppRoute>(() =>
    parseAppRoute(window.location.pathname, window.location.search)
  );
  const internalNavCountRef = useRef<number>(0);

  // Cache of clicked/resolved items & episodes for instant client transitions without flicker
  const knownItemsRef = useRef<Map<string, MediaItem>>(new Map());
  const selectedEpisodeRef = useRef<{ key: string; episode: Episode } | null>(null);

  // Route-resolved async media state (for direct links & browser reloads)
  const [fetchedRouteMedia, setFetchedRouteMedia] = useState<{
    key: string;
    item: MediaItem;
  } | null>(null);
  const [isRouteLoading, setIsRouteLoading] = useState<boolean>(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeRetryToken, setRouteRetryToken] = useState<number>(0);
  const [resolvedWatchEpisode, setResolvedWatchEpisode] = useState<Episode | undefined>(undefined);
  const [resolvedSeasonEpisodes, setResolvedSeasonEpisodes] = useState<Episode[]>([]);

  // Watchlist State (with Supabase / LocalStorage synchronization)
  const [watchlistIds, setWatchlistIds] = useState<string[]>([
    'dune-2',
    'severance',
    'cyberpunk-edgerunners',
    'arcane',
  ]);

  // Persisted metadata cache for TMDB titles saved to My List or Continue Watching
  const [savedMediaCache, setSavedMediaCache] = useState<MediaItem[]>(() => {
    try {
      const saved = localStorage.getItem('crator_saved_media_cache');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Continue Watching state
  const [continueWatchingItems, setContinueWatchingItems] = useState<ContinueWatchingItem[]>(() => {
    try {
      const saved = localStorage.getItem('crator_continue_watching');
      return saved ? JSON.parse(saved) : INITIAL_CONTINUE_WATCHING;
    } catch {
      return INITIAL_CONTINUE_WATCHING;
    }
  });

  // Dynamic TMDB data loaded from APIs
  const [, setTmdbStatus] = useState<TmdbStatus | null>(null);
  const [tmdbTrendingDayItems, setTmdbTrendingDayItems] = useState<MediaItem[]>([]);
  const [tmdbTrendingItems, setTmdbTrendingItems] = useState<MediaItem[]>([]);
  const [tmdbPopularItems, setTmdbPopularItems] = useState<MediaItem[]>([]);
  const [tmdbPopularTvItems, setTmdbPopularTvItems] = useState<MediaItem[]>([]);
  const [tmdbTopRatedItems, setTmdbTopRatedItems] = useState<MediaItem[]>([]);
  const [isHeroLoading, setIsHeroLoading] = useState<boolean>(true);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isRefreshingHome, setIsRefreshingHome] = useState<boolean>(false);

  // Sync browser URL -> route on popstate & normalize legacy /mylist alias
  useEffect(() => {
    if (window.location.pathname.replace(/\/+$/, '') === '/mylist') {
      window.history.replaceState(null, '', `${TAB_PATHS.mylist}${window.location.search}`);
    }

    const handlePopState = () => {
      setRoute(parseAppRoute(window.location.pathname, window.location.search));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (
      path: string,
      options?: { replace?: boolean; preserveScroll?: boolean }
    ) => {
      const targetUrl = path.startsWith('/') ? path : `/${path}`;
      const currentUrl = `${window.location.pathname}${window.location.search}`;

      if (currentUrl !== targetUrl) {
        if (options?.replace) {
          window.history.replaceState(null, '', targetUrl);
        } else {
          window.history.pushState(null, '', targetUrl);
          internalNavCountRef.current += 1;
        }
      }

      const [pathnamePart, searchPart] = targetUrl.split('?');
      setRoute(parseAppRoute(pathnamePart, searchPart ? `?${searchPart}` : ''));

      if (!options?.preserveScroll) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    []
  );

  const goBack = useCallback(
    (fallbackPath: string = TAB_PATHS.home) => {
      if (internalNavCountRef.current > 0) {
        internalNavCountRef.current -= 1;
        window.history.back();
      } else {
        navigate(fallbackPath);
      }
    },
    [navigate]
  );

  const rememberSavedMedia = useCallback((item: MediaItem) => {
    setSavedMediaCache((prev) => {
      if (prev[0]?.id === item.id) return prev;
      const filtered = prev.filter((existing) => existing.id !== item.id);
      const next = [item, ...filtered].slice(0, 60);
      try {
        localStorage.setItem('crator_saved_media_cache', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const cacheMediaItem = useCallback((item: MediaItem) => {
    const typeKey = isItemTv(item) ? 'tv' : 'movie';
    const numericOrClean = item.tmdbId ? String(item.tmdbId) : stripIdPrefix(item.id);
    knownItemsRef.current.set(`${typeKey}:${numericOrClean.toLowerCase()}`, item);
    knownItemsRef.current.set(`auto:${item.id.toLowerCase()}`, item);
    knownItemsRef.current.set(`auto:${numericOrClean.toLowerCase()}`, item);
  }, []);

  const openDetailsPage = useCallback(
    (item: MediaItem) => {
      cacheMediaItem(item);
      navigate(buildTitlePath(item));
    },
    [cacheMediaItem, navigate]
  );

  // Load watchlist on mount
  useEffect(() => {
    getStoredWatchlist(['dune-2', 'severance', 'cyberpunk-edgerunners', 'arcane']).then((ids) => {
      setWatchlistIds(ids);
    });
  }, []);

  const updateWatchlist = (newIds: string[]) => {
    setWatchlistIds(newIds);
    saveStoredWatchlist(newIds);
  };

  useEffect(() => {
    try {
      localStorage.setItem('crator_continue_watching', JSON.stringify(continueWatchingItems));
    } catch {}
  }, [continueWatchingItems]);

  // Core Home Refresh Engine: Re-queries TMDB live feeds in parallel
  const refreshHomePage = async (showNotification = true) => {
    setIsRefreshingHome(true);
    try {
      const [statusRes, trendingDayRes, trendingWeekRes, popularMovieRes, popularTvRes, topRatedTvRes] =
        await Promise.allSettled([
          getTmdbStatus(),
          getTmdbTrending('all', 'day'),
          getTmdbTrending('all', 'week'),
          getTmdbPopular('movie'),
          getTmdbPopular('tv'),
          getTmdbTopRated('tv'),
        ]);

      if (statusRes.status === 'fulfilled') {
        setTmdbStatus(statusRes.value);
      }
      if (trendingDayRes.status === 'fulfilled' && trendingDayRes.value.length > 0) {
        setTmdbTrendingDayItems(trendingDayRes.value);
      }
      if (trendingWeekRes.status === 'fulfilled' && trendingWeekRes.value.length > 0) {
        setTmdbTrendingItems(trendingWeekRes.value);
      }
      if (popularMovieRes.status === 'fulfilled' && popularMovieRes.value.length > 0) {
        setTmdbPopularItems(popularMovieRes.value);
      }
      if (popularTvRes.status === 'fulfilled' && popularTvRes.value.length > 0) {
        setTmdbPopularTvItems(popularTvRes.value);
      }
      if (topRatedTvRes.status === 'fulfilled' && topRatedTvRes.value.length > 0) {
        setTmdbTopRatedItems(topRatedTvRes.value);
      }

      if (showNotification) {
        showToast('Home feeds refreshed');
      }
    } catch (err) {
      console.warn('[CRATOR] Dynamic feeds load error:', err);
      if (showNotification) {
        showToast('Catalog feeds refreshed');
      }
    } finally {
      setIsRefreshingHome(false);
      setIsHeroLoading(false);
    }
  };

  useEffect(() => {
    refreshHomePage(false);
  }, []);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => {
      setToastMessage((current) => (current === message ? null : current));
    }, 3200);
  };

  const toggleWatchlist = (item: MediaItem) => {
    if (watchlistIds.includes(item.id)) {
      const updated = watchlistIds.filter((id) => id !== item.id);
      updateWatchlist(updated);
      showToast(`Removed "${item.title}" from My List`);
    } else {
      rememberSavedMedia(item);
      const updated = [...watchlistIds, item.id];
      updateWatchlist(updated);
      showToast(`Added "${item.title}" to My List`);
    }
  };

  const isInWatchlist = (id: string) => watchlistIds.includes(id);

  // Unified catalog combining curated entries + live TMDB feeds
  const getMediaKey = (m: MediaItem) =>
    m.tmdbId ? `tmdb:${m.type === 'movie' ? 'movie' : 'tv'}:${m.tmdbId}` : m.id;

  const allCatalogItems = useMemo(() => {
    const map = new Map<string, MediaItem>();
    for (const item of [
      ...tmdbTrendingDayItems,
      ...tmdbTrendingItems,
      ...tmdbPopularItems,
      ...tmdbPopularTvItems,
      ...tmdbTopRatedItems,
    ]) {
      const key = getMediaKey(item);
      if (!map.has(key)) {
        map.set(key, item);
      }
    }
    for (const item of MEDIA_CATALOG) {
      const key = getMediaKey(item);
      if (!map.has(key)) {
        map.set(key, item);
      }
    }
    for (const item of savedMediaCache) {
      const key = getMediaKey(item);
      if (!map.has(key)) {
        map.set(key, item);
      }
    }
    return Array.from(map.values());
  }, [
    tmdbTrendingDayItems,
    tmdbTrendingItems,
    tmdbPopularItems,
    tmdbPopularTvItems,
    tmdbTopRatedItems,
    savedMediaCache,
  ]);

  // Determine current route key for title / watch pages
  const activeMediaRouteKey =
    route.name === 'title' || route.name === 'watch'
      ? `${route.mediaType}:${stripIdPrefix(route.id).toLowerCase()}`
      : null;

  // Synchronous lookup from catalog / in-memory navigation cache / already-fetched item
  const activeRouteMedia: MediaItem | null = useMemo(() => {
    if (route.name !== 'title' && route.name !== 'watch') return null;

    const cleanId = stripIdPrefix(route.id).toLowerCase();
    const cached =
      knownItemsRef.current.get(`${route.mediaType}:${cleanId}`) ||
      knownItemsRef.current.get(`auto:${route.id.toLowerCase()}`) ||
      knownItemsRef.current.get(`auto:${cleanId}`);

    if (cached) return cached;

    if (fetchedRouteMedia && fetchedRouteMedia.key === activeMediaRouteKey) {
      return fetchedRouteMedia.item;
    }

    return findMediaInList(allCatalogItems, route.id, route.mediaType);
  }, [route, activeMediaRouteKey, fetchedRouteMedia, allCatalogItems]);

  // Fetch missing title from TMDB when landing directly on /movie/:id, /tv/:id, or /watch/...
  useEffect(() => {
    if (route.name !== 'title' && route.name !== 'watch') {
      setIsRouteLoading(false);
      setRouteError(null);
      return;
    }

    if (activeRouteMedia) {
      setIsRouteLoading(false);
      setRouteError(null);
      return;
    }

    let isCancelled = false;
    const targetKey = activeMediaRouteKey!;
    const targetMediaType = route.mediaType;
    const lookupId = stripIdPrefix(route.id);

    setIsRouteLoading(true);
    setRouteError(null);

    async function resolveTitleFromTmdb() {
      let detail: MediaItem | null = null;
      if (targetMediaType === 'auto') {
        detail = await getTmdbDetail('movie', lookupId);
        if (!detail) {
          detail = await getTmdbDetail('tv', lookupId);
        }
      } else {
        detail = await getTmdbDetail(targetMediaType, lookupId);
      }

      if (isCancelled) return;

      if (detail) {
        cacheMediaItem(detail);
        setFetchedRouteMedia({ key: targetKey, item: detail });
        setRouteError(null);
      } else {
        setRouteError('We could not find this title or its metadata is currently unavailable.');
      }
      setIsRouteLoading(false);
    }

    resolveTitleFromTmdb().catch(() => {
      if (isCancelled) return;
      setRouteError('Unable to load title details right now.');
      setIsRouteLoading(false);
    });

    return () => {
      isCancelled = true;
    };
  }, [
    route.name,
    route.name === 'title' || route.name === 'watch' ? route.id : '',
    route.name === 'title' || route.name === 'watch' ? route.mediaType : '',
    activeMediaRouteKey,
    Boolean(activeRouteMedia),
    routeRetryToken,
    cacheMediaItem,
  ]);

  // Resolve active episode & full season episodes for /watch/tv/:id/:season/:episode
  useEffect(() => {
    if (route.name !== 'watch' || route.mediaType !== 'tv' || !activeRouteMedia) {
      setResolvedWatchEpisode(undefined);
      setResolvedSeasonEpisodes([]);
      return;
    }

    const seasonNum = route.season || 1;
    const episodeNum = route.episode || 1;
    const epKey = `${activeRouteMedia.id}:${seasonNum}:${episodeNum}`;

    const existingSeason = activeRouteMedia.seasons?.find((s) => s.seasonNumber === seasonNum);
    if (existingSeason?.episodes?.length) {
      setResolvedSeasonEpisodes(existingSeason.episodes);
    }

    if (selectedEpisodeRef.current?.key === epKey) {
      setResolvedWatchEpisode(selectedEpisodeRef.current.episode);
    } else {
      const existingEp = existingSeason?.episodes?.find((e) => e.episodeNumber === episodeNum);
      if (existingEp) {
        setResolvedWatchEpisode(existingEp);
      } else {
        // Immediate fallback metadata so VideoPlayer resolves stream without blocking
        setResolvedWatchEpisode({
          id: `${activeRouteMedia.id}-s${seasonNum}e${episodeNum}`,
          seasonNumber: seasonNum,
          episodeNumber: episodeNum,
          title: `Episode ${episodeNum}`,
          runtime: '45m',
          synopsis: activeRouteMedia.synopsis,
          thumbnail: activeRouteMedia.backdropUrl || activeRouteMedia.posterUrl,
        });
      }
    }

    let isCancelled = false;
    const lookupId = activeRouteMedia.tmdbId || activeRouteMedia.id;
    getTmdbSeasonEpisodes(lookupId, seasonNum)
      .then((episodes) => {
        if (isCancelled || episodes.length === 0) return;
        setResolvedSeasonEpisodes(episodes);
        const match = episodes.find((e) => e.episodeNumber === episodeNum);
        if (match) {
          setResolvedWatchEpisode(match);
        }
      })
      .catch(() => {});

    return () => {
      isCancelled = true;
    };
  }, [
    route.name,
    route.name === 'watch' ? route.mediaType : '',
    route.name === 'watch' ? route.season : 0,
    route.name === 'watch' ? route.episode : 0,
    activeRouteMedia?.id,
  ]);

  // Dynamic Page Title (<title>)
  useEffect(() => {
    switch (route.name) {
      case 'home':
        document.title = 'CRATOR — Modern Streaming Cinema';
        break;
      case 'movies':
        document.title = 'Movies — CRATOR';
        break;
      case 'tv':
        document.title = 'TV Shows — CRATOR';
        break;
      case 'discover':
        document.title = 'Discover — CRATOR';
        break;
      case 'mylist':
        document.title = 'My List — CRATOR';
        break;
      case 'search':
        document.title = route.query ? `Search: ${route.query} — CRATOR` : 'Search — CRATOR';
        break;
      case 'status':
        document.title = 'Provider Status — CRATOR';
        break;
      case 'title':
        document.title = activeRouteMedia ? `${activeRouteMedia.title} — CRATOR` : 'Title Details — CRATOR';
        break;
      case 'watch':
        document.title = activeRouteMedia ? `Watch ${activeRouteMedia.title} — CRATOR` : 'Watch — CRATOR';
        break;
      case 'notfound':
        document.title = 'Page Not Found — CRATOR';
        break;
    }
  }, [route, activeRouteMedia?.title]);

  // Playback trigger -> pushes Continue Watching entry & navigates to /watch/...
  const handlePlay = useCallback(
    (item: MediaItem, episode?: Episode) => {
      cacheMediaItem(item);
      rememberSavedMedia(item);
      if (episode) {
        selectedEpisodeRef.current = {
          key: `${item.id}:${episode.seasonNumber}:${episode.episodeNumber}`,
          episode,
        };
      }

      setContinueWatchingItems((prev) => {
        const exists = prev.find((cw) => cw.mediaId === item.id);
        if (exists) {
          return [
            {
              ...exists,
              seasonNumber: episode?.seasonNumber || exists.seasonNumber,
              episodeNumber: episode?.episodeNumber || exists.episodeNumber,
              episodeTitle: episode?.title || exists.episodeTitle,
              lastWatchedTimestamp: Date.now(),
            },
            ...prev.filter((cw) => cw.mediaId !== item.id),
          ];
        }
        return [
          {
            mediaId: item.id,
            progressPercent: 5,
            currentTime: '1m',
            totalDuration: item.runtime || '55m',
            seasonNumber: episode?.seasonNumber,
            episodeNumber: episode?.episodeNumber,
            episodeTitle: episode?.title,
            lastWatchedTimestamp: Date.now(),
          },
          ...prev,
        ];
      });

      navigate(buildWatchPath(item, episode));
    },
    [cacheMediaItem, rememberSavedMedia, navigate]
  );

  // Live progress update from VidRift VideoPlayer
  const handlePlayerProgress = useCallback(
    (progressData: {
      mediaId: string;
      tmdbId?: number;
      season?: number;
      episode?: number;
      currentTime: number;
      duration: number;
      progressPercent: number;
    }) => {
      if (activeRouteMedia && activeRouteMedia.id === progressData.mediaId) {
        rememberSavedMedia(activeRouteMedia);
      }

      setContinueWatchingItems((prev) => {
        const exists = prev.find((cw) => cw.mediaId === progressData.mediaId);
        const currentTimeStr = `${Math.floor(progressData.currentTime / 60)}m`;
        const totalDurationStr = `${Math.floor(progressData.duration / 60)}m`;

        if (exists) {
          return [
            {
              ...exists,
              seasonNumber: progressData.season ?? exists.seasonNumber,
              episodeNumber: progressData.episode ?? exists.episodeNumber,
              currentTime: currentTimeStr,
              totalDuration: totalDurationStr,
              currentTimeSeconds: progressData.currentTime,
              durationSeconds: progressData.duration,
              progressPercent: progressData.progressPercent,
              lastWatchedTimestamp: Date.now(),
            },
            ...prev.filter((cw) => cw.mediaId !== progressData.mediaId),
          ];
        }

        return [
          {
            mediaId: progressData.mediaId,
            progressPercent: progressData.progressPercent,
            currentTime: currentTimeStr,
            totalDuration: totalDurationStr,
            currentTimeSeconds: progressData.currentTime,
            durationSeconds: progressData.duration,
            seasonNumber: progressData.season,
            episodeNumber: progressData.episode,
            lastWatchedTimestamp: Date.now(),
          },
          ...prev,
        ];
      });
    },
    [activeRouteMedia, rememberSavedMedia]
  );

  // Switch active TV episode inside CRATOR VideoPlayer
  const handleSelectWatchEpisode = useCallback(
    (targetEp: Episode) => {
      if (!activeRouteMedia) return;
      selectedEpisodeRef.current = {
        key: `${activeRouteMedia.id}:${targetEp.seasonNumber}:${targetEp.episodeNumber}`,
        episode: targetEp,
      };
      setResolvedWatchEpisode(targetEp);
      navigate(buildWatchPath(activeRouteMedia, targetEp), {
        replace: true,
        preserveScroll: true,
      });
      showToast(`Now Playing: S${targetEp.seasonNumber}:E${targetEp.episodeNumber} — ${targetEp.title}`);
    },
    [activeRouteMedia, navigate]
  );

  const activeWatchEpisodes = useMemo(() => {
    if (resolvedSeasonEpisodes.length > 0) return resolvedSeasonEpisodes;
    if (!activeRouteMedia || !resolvedWatchEpisode || !activeRouteMedia.seasons) return [];
    return (
      activeRouteMedia.seasons.find((s) => s.seasonNumber === resolvedWatchEpisode.seasonNumber)
        ?.episodes || []
    );
  }, [resolvedSeasonEpisodes, activeRouteMedia, resolvedWatchEpisode]);

  const nextWatchEpisode = useMemo(() => {
    if (!resolvedWatchEpisode || activeWatchEpisodes.length === 0) return undefined;
    return activeWatchEpisodes.find(
      (e) => e.episodeNumber === resolvedWatchEpisode.episodeNumber + 1
    );
  }, [activeWatchEpisodes, resolvedWatchEpisode]);

  const previousWatchEpisode = useMemo(() => {
    if (!resolvedWatchEpisode || activeWatchEpisodes.length === 0) return undefined;
    return activeWatchEpisodes.find(
      (e) => e.episodeNumber === resolvedWatchEpisode.episodeNumber - 1
    );
  }, [activeWatchEpisodes, resolvedWatchEpisode]);

  const handleNextEpisode = () => {
    if (nextWatchEpisode) {
      handleSelectWatchEpisode(nextWatchEpisode);
    }
  };

  const handlePreviousEpisode = () => {
    if (previousWatchEpisode) {
      handleSelectWatchEpisode(previousWatchEpisode);
    }
  };

  const hasNextEpisode = Boolean(nextWatchEpisode);
  const hasPreviousEpisode = Boolean(previousWatchEpisode);

  const savedWatchStartSeconds = useMemo(() => {
    if (!activeRouteMedia) return 0;
    const saved = continueWatchingItems.find((cw) => cw.mediaId === activeRouteMedia.id);
    if (!saved || !saved.currentTimeSeconds) return 0;
    if (
      isItemTv(activeRouteMedia) &&
      resolvedWatchEpisode &&
      (saved.seasonNumber !== resolvedWatchEpisode.seasonNumber ||
        saved.episodeNumber !== resolvedWatchEpisode.episodeNumber)
    ) {
      return 0;
    }
    return saved.currentTimeSeconds;
  }, [activeRouteMedia, continueWatchingItems, resolvedWatchEpisode]);

  const handleRemoveContinueWatching = (mediaId: string) => {
    setContinueWatchingItems((prev) => prev.filter((item) => item.mediaId !== mediaId));
    showToast('Removed from Continue Watching');
  };

  const handleClearContinueWatching = () => {
    setContinueWatchingItems([]);
    showToast('Cleared watch history');
  };

  // Dynamic TMDB Hero Carousel (daily + weekly TMDB trending with genuine widescreen backdrops)
  const heroFeaturedItems = useMemo(() => {
    const liveFeed =
      tmdbTrendingDayItems.length > 0
        ? [
            ...tmdbTrendingDayItems,
            ...tmdbTrendingItems.filter(
              (w) => !tmdbTrendingDayItems.some((d) => getMediaKey(d) === getMediaKey(w))
            ),
          ]
        : tmdbTrendingItems;

    if (liveFeed.length > 0) {
      const catalogByKey = new Map<string, MediaItem>();
      for (const entry of MEDIA_CATALOG) {
        catalogByKey.set(getMediaKey(entry), entry);
      }

      const enriched = liveFeed.map((item) => {
        const existing = catalogByKey.get(getMediaKey(item));
        return existing
          ? {
              ...item,
              logoUrl: item.logoUrl || existing.logoUrl,
              fallbackBackdropUrl: existing.fallbackBackdropUrl,
              fallbackPosterUrl: existing.fallbackPosterUrl,
              trailers: item.trailers?.length ? item.trailers : existing.trailers,
            }
          : item;
      });

      const withBackdrop = enriched.filter(
        (item) => Boolean(item.backdropUrl) && item.backdropUrl !== item.posterUrl
      );
      const releasedWithBackdrop = withBackdrop.filter((item) => !isMediaUnreleased(item));

      let pool: MediaItem[];
      if (releasedWithBackdrop.length >= 6) {
        pool = releasedWithBackdrop;
      } else if (withBackdrop.length > 0) {
        const seen = new Set(releasedWithBackdrop.map(getMediaKey));
        pool = [
          ...releasedWithBackdrop,
          ...withBackdrop.filter((item) => !seen.has(getMediaKey(item))),
        ];
      } else {
        pool = enriched;
      }

      return pool.slice(0, 6);
    }

    if (isHeroLoading) {
      return [];
    }

    const list = MEDIA_CATALOG.filter((item) => item.featuredInHero);
    return list.length > 0 ? list.slice(0, 6) : MEDIA_CATALOG.slice(0, 6);
  }, [tmdbTrendingDayItems, tmdbTrendingItems, isHeroLoading]);

  // Dynamic TMDB Top 10 Today (live /trending/all/day, supplemented by weekly trending; catalog fallback only if offline)
  const topTenItems = useMemo(() => {
    const liveDaily = tmdbTrendingDayItems.length > 0 ? tmdbTrendingDayItems : tmdbTrendingItems;
    if (liveDaily.length > 0) {
      const seen = new Set<string>();
      const combined: MediaItem[] = [];
      for (const item of [...liveDaily, ...tmdbTrendingItems]) {
        const key = getMediaKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(item);
        }
        if (combined.length >= 10) break;
      }
      return combined;
    }

    const ranked = MEDIA_CATALOG.filter((item) => typeof item.topTenRank === 'number').sort(
      (a, b) => (a.topTenRank || 99) - (b.topTenRank || 99)
    );
    return ranked.length > 0 ? ranked.slice(0, 10) : MEDIA_CATALOG.slice(0, 10);
  }, [tmdbTrendingDayItems, tmdbTrendingItems]);

  const topTenKeys = useMemo(() => new Set(topTenItems.map(getMediaKey)), [topTenItems]);

  const homeTrendingWorldwide = useMemo(() => {
    const live = tmdbTrendingItems.filter((item) => !topTenKeys.has(getMediaKey(item)));
    if (live.length >= 6) return live.slice(0, 14);
    const catalogFallback = MEDIA_CATALOG.filter(
      (item) => item.isTrending && !topTenKeys.has(getMediaKey(item))
    );
    return [...live, ...catalogFallback].slice(0, 14);
  }, [tmdbTrendingItems, topTenKeys]);

  const homePopularMovies = useMemo(() => {
    const seen = new Set<string>([...topTenKeys, ...homeTrendingWorldwide.map(getMediaKey)]);
    const live = tmdbPopularItems.filter((item) => !seen.has(getMediaKey(item)));
    const catalogFallback = MEDIA_CATALOG.filter(
      (item) => item.type === 'movie' && !seen.has(getMediaKey(item))
    );
    const combined = [...live, ...catalogFallback];
    return combined.length > 0
      ? combined.slice(0, 14)
      : MEDIA_CATALOG.filter((item) => item.type === 'movie');
  }, [tmdbPopularItems, topTenKeys, homeTrendingWorldwide]);

  const homeAcclaimedSeries = useMemo(() => {
    const seen = new Set<string>([
      ...topTenKeys,
      ...homeTrendingWorldwide.map(getMediaKey),
      ...homePopularMovies.map(getMediaKey),
    ]);
    const livePool = [...tmdbPopularTvItems, ...tmdbTopRatedItems];
    const live: MediaItem[] = [];
    for (const item of livePool) {
      const key = getMediaKey(item);
      if (!seen.has(key)) {
        seen.add(key);
        live.push(item);
      }
    }
    const catalogFallback = MEDIA_CATALOG.filter(
      (item) => (item.type === 'series' || item.type === 'anime') && !seen.has(getMediaKey(item))
    );
    const combined = [...live, ...catalogFallback];
    return combined.length > 0
      ? combined.slice(0, 14)
      : MEDIA_CATALOG.filter((item) => item.type === 'series' || item.type === 'anime');
  }, [tmdbPopularTvItems, tmdbTopRatedItems, topTenKeys, homeTrendingWorldwide, homePopularMovies]);

  const freshMovies = useMemo(() => {
    return allCatalogItems.filter((item) => item.type === 'movie');
  }, [allCatalogItems]);

  const popularSeries = useMemo(() => {
    return allCatalogItems.filter((item) => item.type === 'series' || item.type === 'anime');
  }, [allCatalogItems]);

  const modalRelatedItems = useMemo(() => {
    if (!activeRouteMedia) return [];
    return allCatalogItems.filter(
      (m) =>
        m.id !== activeRouteMedia.id &&
        (m.genres.some((g) => activeRouteMedia.genres.includes(g)) ||
          m.type === activeRouteMedia.type)
    );
  }, [activeRouteMedia, allCatalogItems]);

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };

  const renderRouteLoading = (label: string) => (
    <div className="min-h-[82vh] w-full flex flex-col items-center justify-center px-4">
      <div className="glass-panel rounded-2xl p-8 max-w-md w-full text-center space-y-4">
        <Loader2 className="w-8 h-8 text-white animate-spin mx-auto" />
        <div className="space-y-1">
          <h2 className="font-display font-bold text-lg text-white">{label}</h2>
          <p className="text-xs text-[#9a9ba1] font-mono">Loading title details...</p>
        </div>
        <GlassButton
          variant="secondary"
          size="sm"
          onClick={() => goBack(TAB_PATHS.home)}
          className="mx-auto"
          leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
        >
          <span>Back</span>
        </GlassButton>
      </div>
    </div>
  );

  const renderRouteError = (title: string, message: string, showRetry = true) => (
    <div className="min-h-[82vh] w-full flex flex-col items-center justify-center px-4 pt-20">
      <div className="glass-panel rounded-2xl p-8 max-w-md w-full text-center space-y-5">
        <div className="glass-surface w-14 h-14 rounded-2xl flex items-center justify-center mx-auto text-white">
          <Film className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display font-bold text-2xl text-white">{title}</h1>
          <p className="text-xs text-[#9a9ba1] leading-relaxed">{message}</p>
        </div>
        <div className="flex items-center justify-center gap-3 flex-wrap">
          {showRetry && (
            <GlassButton
              variant="secondary"
              size="sm"
              onClick={() => setRouteRetryToken((n) => n + 1)}
            >
              Retry
            </GlassButton>
          )}
          <GlassButton
            href={TAB_PATHS.home}
            onClick={(e) => handleLinkClick(e, TAB_PATHS.home)}
            variant="primary"
            size="sm"
            refractive={true}
          >
            Back to Home
          </GlassButton>
        </div>
      </div>
    </div>
  );

  const hideHeader = route.name === 'title' || route.name === 'watch';
  const hideFooter = route.name === 'watch';

  return (
    <div className="min-h-screen bg-[#040508] text-[#f3f0ea] flex flex-col antialiased selection:bg-white selection:text-black">
      {/* Floating Header */}
      <Header
        activeRoute={route.name}
        isHidden={hideHeader}
        onNavigate={(path) => navigate(path)}
      />

      {/* Main Content Area — Renders Strictly the Active Page */}
      <main className="flex-1 w-full min-w-0">
        {/* ================================================================= */}
        {/* HOME PAGE (/)                                                     */}
        {/* ================================================================= */}
        {route.name === 'home' && (
          <div className="pb-12">
            <HeroSection
              featuredItems={heroFeaturedItems}
              isLoading={isHeroLoading}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
            />

            <ContinueWatching
              items={continueWatchingItems}
              mediaCatalog={allCatalogItems}
              onPlay={(item, resumeEntry) => {
                if (
                  isItemTv(item) &&
                  resumeEntry?.seasonNumber &&
                  resumeEntry?.episodeNumber
                ) {
                  handlePlay(item, {
                    id: `${item.id}-s${resumeEntry.seasonNumber}e${resumeEntry.episodeNumber}`,
                    seasonNumber: resumeEntry.seasonNumber,
                    episodeNumber: resumeEntry.episodeNumber,
                    title: resumeEntry.episodeTitle || `Episode ${resumeEntry.episodeNumber}`,
                    runtime: resumeEntry.totalDuration || '45m',
                    synopsis: item.synopsis,
                    thumbnail: item.backdropUrl || item.posterUrl,
                  });
                } else {
                  handlePlay(item);
                }
              }}
              onRemove={handleRemoveContinueWatching}
              onClearHistory={handleClearContinueWatching}
            />

            <MediaCarousel
              eyebrow="The week's most watched"
              title="Top 10 Today"
              items={topTenItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
              showRankingNumbers={true}
              isWide={true}
            />

            <NewEpisodes
              mediaCatalog={allCatalogItems}
              onPlay={(item, ep) => handlePlay(item, ep)}
              onOpenDetails={openDetailsPage}
            />

            {homeTrendingWorldwide.length > 0 && (
              <MediaCarousel
                eyebrow="Live worldwide charts"
                title="Trending worldwide"
                items={homeTrendingWorldwide}
                onPlay={(item) => handlePlay(item)}
                onOpenDetails={openDetailsPage}
                onToggleWatchlist={toggleWatchlist}
                isInWatchlist={isInWatchlist}
              />
            )}

            {homePopularMovies.length > 0 && (
              <MediaCarousel
                eyebrow="Theatrical releases"
                title="Popular movies"
                items={homePopularMovies}
                onPlay={(item) => handlePlay(item)}
                onOpenDetails={openDetailsPage}
                onToggleWatchlist={toggleWatchlist}
                isInWatchlist={isInWatchlist}
              />
            )}

            {homeAcclaimedSeries.length > 0 && (
              <MediaCarousel
                eyebrow="Critically acclaimed"
                title="Series & anime"
                items={homeAcclaimedSeries}
                onPlay={(item) => handlePlay(item)}
                onOpenDetails={openDetailsPage}
                onToggleWatchlist={toggleWatchlist}
                isInWatchlist={isInWatchlist}
              />
            )}

            <section className="px-[4.5vw] pt-4">
              <div className="glass-panel glass-hover rounded-2xl px-6 py-6 sm:px-8 sm:py-7 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <p className="eyebrow">Full library</p>
                  <h2 className="font-display font-bold text-xl sm:text-2xl text-white">
                    Filter by genre, year, language &amp; platform
                  </h2>
                </div>
                <GlassButton
                  href={TAB_PATHS.discover}
                  onClick={(e) => handleLinkClick(e, TAB_PATHS.discover)}
                  variant="primary"
                  size="lg"
                  refractive={true}
                  className="shrink-0"
                  rightIcon={<ArrowRight className="w-4 h-4" />}
                >
                  <span>Browse Discover</span>
                </GlassButton>
              </div>
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* MOVIES PAGE (/movies)                                             */}
        {/* ================================================================= */}
        {route.name === 'movies' && (
          <div className="pt-24 pb-20 space-y-6">
            <MediaCarousel
              eyebrow="Feature films"
              title="Trending movies"
              items={freshMovies.slice(0, 14)}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
            />

            <ExploreGrid
              initialType="movie"
              mediaCatalog={allCatalogItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* TV SHOWS PAGE (/tv)                                               */}
        {/* ================================================================= */}
        {route.name === 'tv' && (
          <div className="pt-24 pb-20 space-y-6">
            <NewEpisodes
              mediaCatalog={allCatalogItems}
              onPlay={(item, ep) => handlePlay(item, ep)}
              onOpenDetails={openDetailsPage}
            />

            <MediaCarousel
              eyebrow="Television masterworks"
              title="Popular series & anime"
              items={popularSeries.slice(0, 14)}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
            />

            <ExploreGrid
              initialType="series"
              mediaCatalog={allCatalogItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* DISCOVER PAGE (/discover)                                         */}
        {/* ================================================================= */}
        {route.name === 'discover' && (
          <div className="pt-24 pb-20">
            <ExploreGrid
              mediaCatalog={allCatalogItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* MY LIST PAGE (/my-list)                                           */}
        {/* ================================================================= */}
        {route.name === 'mylist' && (
          <div className="pt-24 pb-20">
            <WatchlistView
              watchlistIds={watchlistIds}
              mediaCatalog={allCatalogItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              onClearWatchlist={() => {
                updateWatchlist([]);
                showToast('Cleared all saved items');
              }}
              onExplore={() => navigate(TAB_PATHS.discover)}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* SEARCH PAGE (/search?q=...)                                       */}
        {/* ================================================================= */}
        {route.name === 'search' && (
          <div className="pt-2 min-[801px]:pt-24 pb-20">
            <SearchView
              mediaCatalog={allCatalogItems}
              onPlay={(item) => handlePlay(item)}
              onOpenDetails={openDetailsPage}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
              initialQuery={route.query}
              onQueryChange={(nextQuery) => {
                const target = nextQuery
                  ? `${TAB_PATHS.search}?q=${encodeURIComponent(nextQuery)}`
                  : TAB_PATHS.search;
                if (`${window.location.pathname}${window.location.search}` !== target) {
                  navigate(target, { replace: true, preserveScroll: true });
                }
              }}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* PROVIDER DIAGNOSTICS PAGE (/status)                               */}
        {/* ================================================================= */}
        {route.name === 'status' && (
          <div className="pt-24 pb-20">
            <StreamingStatusView onNavigate={(path) => navigate(path)} />
          </div>
        )}

        {/* ================================================================= */}
        {/* TITLE DETAILS PAGE (/movie/:id, /tv/:id)                          */}
        {/* ================================================================= */}
        {route.name === 'title' &&
          (activeRouteMedia ? (
            <DetailModal
              item={activeRouteMedia}
              onClose={() => goBack(TAB_PATHS.home)}
              onPlay={(item, ep) => handlePlay(item, ep)}
              onToggleWatchlist={toggleWatchlist}
              isInWatchlist={isInWatchlist}
              relatedItems={modalRelatedItems}
              onSelectRelated={openDetailsPage}
              onShowToast={showToast}
            />
          ) : isRouteLoading ? (
            renderRouteLoading('Loading Title Details')
          ) : (
            renderRouteError(
              'Title Not Found',
              routeError || 'The requested movie or TV show could not be loaded.'
            )
          ))}

        {/* ================================================================= */}
        {/* WATCH PLAYER PAGE (/watch/:type/:id[/s/e])                        */}
        {/* ================================================================= */}
        {route.name === 'watch' &&
          (activeRouteMedia ? (
            <VideoPlayer
              item={activeRouteMedia}
              episode={resolvedWatchEpisode}
              seasonEpisodes={activeWatchEpisodes}
              initialTimeSeconds={savedWatchStartSeconds}
              onClose={() => goBack(buildTitlePath(activeRouteMedia))}
              onViewDetails={openDetailsPage}
              onOpenStatus={() => navigate(TAB_PATHS.status)}
              onNextEpisode={handleNextEpisode}
              onPreviousEpisode={handlePreviousEpisode}
              onSelectEpisode={handleSelectWatchEpisode}
              hasNextEpisode={hasNextEpisode}
              hasPreviousEpisode={hasPreviousEpisode}
              nextEpisode={nextWatchEpisode}
              onProgress={handlePlayerProgress}
              onEpisodeChange={(season, ep) => {
                const mediaType = isItemTv(activeRouteMedia) ? 'tv' : 'movie';
                const rawId = activeRouteMedia.tmdbId
                  ? String(activeRouteMedia.tmdbId)
                  : stripIdPrefix(activeRouteMedia.id);
                if (mediaType === 'tv') {
                  navigate(`/watch/tv/${encodeURIComponent(rawId)}/${season}/${ep}`, {
                    replace: true,
                    preserveScroll: true,
                  });
                }
              }}
            />
          ) : isRouteLoading ? (
            renderRouteLoading('Preparing Stream')
          ) : (
            renderRouteError(
              'Stream Not Available',
              routeError || 'We could not load this stream for playback.'
            )
          ))}

        {/* ================================================================= */}
        {/* 404 NOT FOUND PAGE                                                */}
        {/* ================================================================= */}
        {route.name === 'notfound' &&
          renderRouteError(
            'Page Not Found',
            `No page exists at "${route.pathname}". Choose a destination from the navigation bar or return home.`,
            false
          )}
      </main>

      {/* Site Footer */}
      {!hideFooter && (
        <footer className="site-footer">
          <div className="w-full flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-6 border-b border-white/10">
            <div className="flex items-center gap-3">
              <a
                href={TAB_PATHS.home}
                onClick={(e) => handleLinkClick(e, TAB_PATHS.home)}
                className="font-display font-bold text-base text-white tracking-tight no-underline"
              >
                CRATOR
              </a>
              <span className="text-white/20">/</span>
              <span className="text-xs text-[#8e8a91]">4K Ultra HD</span>
            </div>

            <div className="flex items-center flex-wrap gap-2 text-xs text-[#c9c7cc]">
              <GlassButton
                href={TAB_PATHS.status}
                onClick={(e) => handleLinkClick(e, TAB_PATHS.status)}
                variant="pill"
                size="sm"
                shape="pill"
              >
                Provider Status
              </GlassButton>
              <GlassButton
                variant="pill"
                size="sm"
                shape="pill"
                loading={isRefreshingHome}
                onClick={() => refreshHomePage(true)}
              >
                {isRefreshingHome ? 'Refreshing...' : 'Refresh Feeds'}
              </GlassButton>
            </div>
          </div>

          <div className="w-full pt-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-[11px] text-[#77737a]">
            <p>
              CRATOR does not store any files on our server, we only link to media hosted on 3rd party services.
            </p>
            <p>© {new Date().getFullYear()} CRATOR. All rights reserved.</p>
          </div>
        </footer>
      )}

      {/* Global Feedback Toast */}
      <Toast message={toastMessage} onClose={() => setToastMessage(null)} />
    </div>
  );
}
