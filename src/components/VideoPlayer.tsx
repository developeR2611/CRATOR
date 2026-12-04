import React, { useState, useRef, useEffect, useCallback } from 'react';
import Hls from 'hls.js';
import {
  X, Maximize, Minimize, Loader2, RefreshCw, AlertCircle, Info,
  ChevronDown, Languages, Captions
} from 'lucide-react';
import { MediaItem, Episode } from '../types';
import {
  resolveVidRiftPlayback, isVidRiftOrigin, sendVidRiftCommand,
  extractTmdbNumericId, VidRiftIncomingMessage
} from '../services/vidrift';
import { getPlaybackSources, isHlsSource, PlaybackSource } from '../services/streaming';
import { GlassButton } from './GlassButton';

interface VideoPlayerProps {
  item: MediaItem | null; episode?: Episode; onClose: () => void;
  onViewDetails?: (item: MediaItem) => void; onNextEpisode?: () => void;
  hasNextEpisode?: boolean;
  onProgress?: (progressData: { mediaId: string; tmdbId?: number; season?: number; episode?: number; currentTime: number; duration: number; progressPercent: number }) => void;
  onEpisodeChange?: (season: number, episode: number) => void;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  item, episode, onClose, onViewDetails, onNextEpisode, hasNextEpisode = false, onProgress, onEpisodeChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [currentSeason, setCurrentSeason] = useState(episode?.seasonNumber ?? 1);
  const [currentEpisode, setCurrentEpisode] = useState(episode?.episodeNumber ?? 1);
  const [sources, setSources] = useState<PlaybackSource[]>([]);
  const [providerCatalog, setProviderCatalog] = useState<Array<{ id: string; name: string; enabled: boolean }>>([]);
  const [selectedSource, setSelectedSource] = useState<string>('vidrift');
  const [embedUrl, setEmbedUrl] = useState('');
  const [tmdbNumericId, setTmdbNumericId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [lastProgress, setLastProgress] = useState<{ currentTime: number; duration: number } | null>(null);
  const [audioTracks, setAudioTracks] = useState<Array<{ id: number; label: string; language: string }>>([]);
  const [selectedAudio, setSelectedAudio] = useState(-1);
  const [subtitleTracks, setSubtitleTracks] = useState<Array<{ src: string; label: string; language?: string }>>([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState('');
  const [qualities, setQualities] = useState<Array<{ height: number; label: string }>>([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [sourceError, setSourceError] = useState('');

  const isTv = item?.type === 'series' || item?.type === 'anime' || (item?.type as any) === 'tv';
  const titleToDisplay = isTv ? `${item?.title} · S${currentSeason}:E${currentEpisode}${episode?.title ? ` "${episode.title}"` : ''}` : item?.title || 'CRATOR Streaming';

  useEffect(() => { if (episode) { setCurrentSeason(episode.seasonNumber); setCurrentEpisode(episode.episodeNumber); } }, [episode?.seasonNumber, episode?.episodeNumber]);

  const loadProviders = useCallback(async () => {
    if (!item) return;
    setIsLoading(true); setErrorMessage(null); setSourceError('');
    try {
      const result = resolveVidRiftPlayback(item, currentSeason, currentEpisode, {
        brand: 'CRATOR', brandColor: 'f3f0ea', showTitle: true, exit: true, autoplay: true,
      });
      if (result.error || !result.embedUrl) throw new Error(result.error || 'Unable to resolve VidRift');
      setEmbedUrl(result.embedUrl); setTmdbNumericId(result.tmdbId);
      const directSources = await getPlaybackSources(item, currentSeason, currentEpisode).catch((err) => {
        console.warn('[CRATOR] Direct-source catalog unavailable:', err);
        return [];
      });
      const cinesrcUrl = new URL(`https://cinesrc.st/embed/${isTv ? 'tv' : 'movie'}/${result.tmdbId}`);
      if (isTv) {
        cinesrcUrl.searchParams.set('s', String(currentSeason));
        cinesrcUrl.searchParams.set('e', String(currentEpisode));
      }
      cinesrcUrl.searchParams.set('autoplay', 'true');
      cinesrcUrl.searchParams.set('color', '#f3f0ea');
      cinesrcUrl.searchParams.set('back', 'close');
      const combined: PlaybackSource[] = [
        { id: 'vidrift', provider: 'VidRift', kind: 'embed', url: result.embedUrl },
        { id: 'cinesrc', provider: 'CineSrc', kind: 'embed', url: cinesrcUrl.toString() },
        ...directSources.filter((source) => source.id !== 'vidrift' && source.id !== 'cinesrc'),
      ];
      const catalogResponse = await fetch('/api/streaming/providers');
      if (catalogResponse.ok) {
        const catalogData = await catalogResponse.json().catch(() => ({}));
        setProviderCatalog(Array.isArray(catalogData.providers) ? catalogData.providers : []);
      }
      setSources(combined);
      setSelectedSource((current) => combined.some((s) => s.id === current) ? current : 'vidrift');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not prepare playback.');
    } finally { setIsLoading(false); }
  }, [item, currentSeason, currentEpisode]);

  useEffect(() => { loadProviders(); }, [loadProviders]);

  const activeSource = sources.find((source) => source.id === selectedSource) || sources[0];
  const isDirect = activeSource?.kind === 'direct';
  const fallbackToNextSource = useCallback(() => {
    const index = sources.findIndex((source) => source.id === selectedSource);
    const next = index >= 0 ? sources[index + 1] : sources[0];
    if (next) {
      setSourceError('');
      setSelectedSource(next.id);
    } else {
      setSourceError('This provider failed and no other configured source is available.');
    }
  }, [sources, selectedSource]);

  useEffect(() => {
    const video = videoRef.current;
    hlsRef.current?.destroy(); hlsRef.current = null;
    setAudioTracks([]); setSelectedAudio(-1); setSubtitleTracks([]); setSelectedSubtitle('');
    setQualities([]); setSelectedQuality(-1);
    if (!video || !activeSource || activeSource.kind !== 'direct') return;
    setIsLoading(true); setSourceError('');
    const url = activeSource.url;
    const subtitles = activeSource.subtitles || [];
    setSubtitleTracks(subtitles);
    const onLoaded = () => {
      const tracks = video.audioTracks;
      if (tracks) {
        const mapped = Array.from({ length: tracks.length }, (_, id) => ({
          id, label: tracks[id].label || tracks[id].language || `Audio ${id + 1}`,
          language: tracks[id].language || '',
        }));
        setAudioTracks(mapped);
        const enabled = mapped.find((track) => tracks[track.id].enabled);
        if (enabled) setSelectedAudio(enabled.id);
      }
      setIsLoading(false);
    };
    if (isHlsSource(url, activeSource.type) && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        setQualities(data.levels.map((level, index) => ({ height: level.height, label: level.height ? `${level.height}p` : `Level ${index + 1}` })));
        setSelectedQuality(-1); onLoaded();
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_event, data) => setAudioTracks(data.audioTracks.map((track, id) => ({ id, label: track.name || track.lang || `Audio ${id + 1}`, language: track.lang || '' }))));
      hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) { setIsLoading(false); fallbackToNextSource(); } });
      hls.loadSource(url); hls.attachMedia(video);
    } else {
      video.src = url;
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', () => { setIsLoading(false); fallbackToNextSource(); }, { once: true });
      video.load();
    }
    return () => { hlsRef.current?.destroy(); hlsRef.current = null; video.removeAttribute('src'); video.load(); };
  }, [activeSource?.id, activeSource?.url, fallbackToNextSource]);

  const handleVideoProgress = () => {
    const video = videoRef.current;
    if (!video || !item || !Number.isFinite(video.duration)) return;
    const currentTime = Math.round(video.currentTime), duration = Math.round(video.duration);
    const progressPercent = duration > 0 ? Math.min(100, Math.round(currentTime / duration * 100)) : 0;
    setLastProgress({ currentTime, duration });
    onProgress?.({ mediaId: item.id, tmdbId: tmdbNumericId || extractTmdbNumericId(item) || undefined, season: isTv ? currentSeason : undefined, episode: isTv ? currentEpisode : undefined, currentTime, duration, progressPercent });
  };

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const isCineSrc = event.origin === 'https://cinesrc.st';
      if (!isVidRiftOrigin(event.origin) && !isCineSrc) return;
      const data = event.data as VidRiftIncomingMessage & { currentTime?: number; duration?: number };
      if (!data || typeof data !== 'object' || !data.type) return;
      if (isCineSrc) {
        if ((data.type === 'cinesrc:timeupdate' || data.type === 'cinesrc:loadedmetadata') &&
            typeof data.currentTime === 'number' && typeof data.duration === 'number') {
          const currentTime = Math.round(data.currentTime), duration = Math.round(data.duration);
          const progressPercent = duration > 0 ? Math.min(100, Math.round(currentTime / duration * 100)) : 0;
          setLastProgress({ currentTime, duration });
          if (item) onProgress?.({ mediaId: item.id, tmdbId: tmdbNumericId || extractTmdbNumericId(item) || undefined, season: isTv ? currentSeason : undefined, episode: isTv ? currentEpisode : undefined, currentTime, duration, progressPercent });
        } else if (data.type === 'cinesrc:close' || data.type === 'cinesrc:ended') {
          if (data.type === 'cinesrc:close') onClose();
        } else if (data.type === 'cinesrc:error') {
          fallbackToNextSource();
        }
        return;
      }
      if (data.type === 'vidrift:progress' && typeof data.currentTime === 'number' && typeof data.duration === 'number') {
        const currentTime = Math.round(data.currentTime), duration = Math.round(data.duration);
        const progressPercent = duration > 0 ? Math.min(100, Math.round(currentTime / duration * 100)) : 0;
        setLastProgress({ currentTime, duration });
        if (item) {
          try {
            const list = JSON.parse(localStorage.getItem('crator_continue_watching') || '[]');
            localStorage.setItem('crator_continue_watching', JSON.stringify([{
              mediaId: item.id, tmdbId: data.tmdbId || tmdbNumericId || extractTmdbNumericId(item),
              title: item.title, type: item.type, posterUrl: item.posterUrl, backdropUrl: item.backdropUrl,
              seasonNumber: data.season ?? (isTv ? currentSeason : undefined),
              episodeNumber: data.episode ?? (isTv ? currentEpisode : undefined),
              currentTime: `${Math.floor(currentTime / 60)}m`, totalDuration: `${Math.floor(duration / 60)}m`,
              progressPercent, lastWatchedTimestamp: Date.now(),
            }, ...list.filter((cw: any) => cw.mediaId !== item.id)]));
          } catch (err) { console.warn('[CRATOR] Continue watching storage error:', err); }
          onProgress?.({ mediaId: item.id, tmdbId: data.tmdbId, season: data.season, episode: data.episode, currentTime, duration, progressPercent });
        }
      } else if (data.type === 'vidrift:episode' && data.season && data.episode) {
        setCurrentSeason(data.season); setCurrentEpisode(data.episode); onEpisodeChange?.(data.season, data.episode);
      } else if (data.type === 'vidrift:ended') {
        try {
          const list = JSON.parse(localStorage.getItem('crator_continue_watching') || '[]');
          localStorage.setItem('crator_continue_watching', JSON.stringify(list.map((cw: any) => cw.mediaId === item?.id ? { ...cw, progressPercent: 100, lastWatchedTimestamp: Date.now() } : cw)));
        } catch {}
      } else if (data.type === 'vidrift:exit') onClose();
      else if (data.type === 'vidrift:nextup-play' && hasNextEpisode) onNextEpisode?.();
      else if (data.type === 'vidrift:fullscreen') {
        if (data.on) containerRef.current?.requestFullscreen().catch(() => {});
        else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [item, isTv, currentSeason, currentEpisode, tmdbNumericId, onClose, onNextEpisode, hasNextEpisode, onProgress, onEpisodeChange, fallbackToNextSource]);

  useEffect(() => {
    const handleFullscreen = () => {
      const active = Boolean(document.fullscreenElement); setIsFullscreen(active);
      if (iframeRef.current?.contentWindow) sendVidRiftCommand(iframeRef.current.contentWindow, { type: 'vidrift:fullscreen-state', on: active });
    };
    document.addEventListener('fullscreenchange', handleFullscreen);
    return () => document.removeEventListener('fullscreenchange', handleFullscreen);
  }, []);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) containerRef.current.requestFullscreen().catch(() => {});
    else document.exitFullscreen().catch(() => {});
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) onClose();
      else if (e.key.toLowerCase() === 'f') toggleFullscreen();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const chooseAudio = (id: number) => {
    if (hlsRef.current) {
      hlsRef.current.audioTrack = id;
      setSelectedAudio(id);
      return;
    }
    const tracks = videoRef.current?.audioTracks;
    if (!tracks || !activeSource || activeSource.kind !== 'direct') return;
    for (let i = 0; i < tracks.length; i++) tracks[i].enabled = i === id;
    setSelectedAudio(id);
  };
  const chooseQuality = (height: number) => {
    const level = qualities.findIndex((quality) => quality.height === height);
    if (hlsRef.current) { hlsRef.current.currentLevel = level; setSelectedQuality(level); }
  };

  if (!item) return null;
  return (
    <div ref={containerRef} className="fixed inset-0 z-50 bg-black flex items-center justify-center select-none overflow-hidden">
      <div className="relative w-full h-full flex items-center justify-center bg-black">
        {activeSource?.kind === 'embed' && (
          <iframe ref={iframeRef} src={activeSource.url} title={titleToDisplay} className="w-full h-full border-0 bg-black"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen referrerPolicy="origin-when-cross-origin" />
        )}
        {activeSource?.kind === 'direct' && (
          <video ref={videoRef} className="w-full h-full bg-black" controls playsInline autoPlay onTimeUpdate={handleVideoProgress}>{isDirect && selectedSubtitle && <track key={selectedSubtitle} kind="subtitles" src={selectedSubtitle} label={subtitleTracks.find((track) => track.src === selectedSubtitle)?.label || "Subtitles"} default />}</video>
        )}
        {isLoading && !errorMessage && (
          <div className="glass-backdrop absolute inset-0 flex items-center justify-center p-4 z-40 pointer-events-none">
            <div className="glass-panel rounded-2xl px-8 py-6 flex flex-col items-center gap-3.5 text-center">
              <Loader2 className="w-9 h-9 text-white animate-spin" />
              <h3 className="text-[#f3f0ea] font-semibold text-sm">Loading {activeSource?.provider || 'playback'}</h3>
            </div>
          </div>
        )}
        {sourceError && <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40 bg-black/80 text-white rounded-xl px-4 py-3 text-sm">{sourceError}</div>}
        {errorMessage && (
          <div className="glass-backdrop absolute inset-0 flex items-center justify-center p-6 z-40">
            <div className="glass-panel rounded-2xl p-8 text-center max-w-xl space-y-4">
              <AlertCircle className="w-10 h-10 text-rose-300 mx-auto" />
              <h2 className="text-white text-2xl font-bold">Playback Unavailable</h2><p className="text-sm text-[#c9c7cc]">{errorMessage}</p>
              <GlassButton variant="primary" size="md" onClick={loadProviders} leftIcon={<RefreshCw className="w-4 h-4" />}>Retry</GlassButton>
              <GlassButton variant="secondary" size="md" onClick={onClose}>Back to Catalog</GlassButton>
            </div>
          </div>
        )}
      </div>
      <div className="glass-overlay-bar absolute top-0 left-0 right-0 p-4 md:p-6 flex items-center justify-between gap-3 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <GlassButton variant="icon" size="icon" shape="circle" onClick={onClose} aria-label="Back to title"><X className="w-5 h-5" /></GlassButton>
          <div className="min-w-0"><h2 className="font-display font-bold text-base md:text-lg text-[#f3f0ea] truncate">{titleToDisplay}</h2>
            <div className="text-xs text-[#c9c7cc]">{isTv ? `Season ${currentSeason} · Episode ${currentEpisode}` : 'Movie'}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <label className="text-xs text-white/70">Provider
            <select value={selectedSource} onChange={(e) => { setSelectedSource(e.target.value); setSourceError(''); }} className="ml-2 rounded-lg bg-neutral-900 border border-white/20 text-white p-2 max-w-36">
              {sources.map((source) => <option key={source.id} value={source.id}>{source.provider}{source.kind === 'direct' ? ` · ${source.name || source.quality || 'Direct'}` : ''}</option>)}
              {providerCatalog.filter((provider) => !sources.some((source) => source.id === provider.id)).map((provider) => (
                <option key={provider.id} value={provider.id} disabled>{provider.name}{provider.enabled ? ' · No source found' : ' · Disabled until authorized'}</option>
              ))}
            </select>
          </label>
          {isDirect && audioTracks.length > 0 && <label className="text-xs text-white/70">Audio
            <select value={selectedAudio} onChange={(e) => chooseAudio(Number(e.target.value))} className="ml-2 rounded-lg bg-neutral-900 border border-white/20 text-white p-2 max-w-32">
              {audioTracks.map((track) => <option key={track.id} value={track.id}>{track.label}</option>)}
            </select>
          </label>}
          {isDirect && qualities.length > 0 && <label className="text-xs text-white/70">Quality
            <select value={selectedQuality} onChange={(e) => chooseQuality(Number(e.target.value))} className="ml-2 rounded-lg bg-neutral-900 border border-white/20 text-white p-2">
              <option value={-1}>Auto</option>{qualities.map((quality) => <option key={quality.height} value={quality.height}>{quality.label}</option>)}
            </select>
          </label>}
          {isDirect && subtitleTracks.length > 0 && <label className="text-xs text-white/70">Subtitles
            <select value={selectedSubtitle} onChange={(e) => setSelectedSubtitle(e.target.value)} className="ml-2 rounded-lg bg-neutral-900 border border-white/20 text-white p-2 max-w-32">
              <option value="">Off</option>{subtitleTracks.map((track) => <option key={track.src} value={track.src}>{track.label}</option>)}
            </select>
          </label>}
          {onViewDetails && <GlassButton variant="pill" size="sm" shape="pill" onClick={() => onViewDetails(item)} leftIcon={<Info className="w-3.5 h-3.5" />}>Details</GlassButton>}
          <GlassButton variant="icon" size="icon" shape="circle" onClick={toggleFullscreen} aria-label="Toggle fullscreen">{isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}</GlassButton>
        </div>
      </div>
      
    </div>
  );
};
