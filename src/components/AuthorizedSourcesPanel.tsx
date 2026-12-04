import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { MediaItem } from '../types';
import { getAuthorizedVideoSources, AuthorizedVideoSource } from '../services/streaming';

export function AuthorizedSourcesPanel({ item, season = 1, episode = 1, onClose }: {
  item: MediaItem; season?: number; episode?: number; onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [sources, setSources] = useState<AuthorizedVideoSource[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [audioTracks, setAudioTracks] = useState<Array<{id:number;label:string}>>([]);
  const [qualityTracks, setQualityTracks] = useState<Array<{id:number;label:string}>>([]);
  const [subtitleUrl, setSubtitleUrl] = useState('');
  const tmdbId = Number(item.tmdbId || String(item.id).replace(/^tmdb-(movie|tv|series)-/i, ''));
  const mediaType = item.type === 'series' || item.type === 'anime' ? 'tv' : 'movie';

  useEffect(() => {
    let alive = true;
    getAuthorizedVideoSources({ tmdbId, mediaType, season, episode })
      .then((result) => { if (alive) { setSources(result); setSelected(result[0]?.id || ''); } })
      .catch((err) => { if (alive) setError(err instanceof Error ? err.message : 'Could not load sources'); });
    return () => { alive = false; };
  }, [tmdbId, mediaType, season, episode]);

  const source = sources.find((entry) => entry.id === selected);
  useEffect(() => {
    const video = videoRef.current;
    hlsRef.current?.destroy(); hlsRef.current = null;
    setAudioTracks([]); setQualityTracks([]); setSubtitleUrl('');
    if (!video || !source) return;
    const hlsSource = source.mimeType === 'application/x-mpegURL' || /\.m3u8(?:$|[?#])/i.test(source.url);
    const updateAudio = () => {
      const tracks = video.audioTracks;
      if (tracks) setAudioTracks(Array.from({length: tracks.length}, (_, id) => ({
        id, label: tracks[id].label || tracks[id].language || ('Audio ' + (id + 1))
      })));
    };
    if (hlsSource && Hls.isSupported()) {
      const hls = new Hls(); hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        setQualityTracks(data.levels.map((level, id) => ({id, label: level.height ? (level.height + 'p') : ('Level ' + (id + 1))})));
        updateAudio();
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_event, data) => setAudioTracks(data.audioTracks.map((track, id) => ({id, label: track.name || track.lang || ('Audio ' + (id + 1))}))));
      hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) setError('The selected source failed to load.'); });
      hls.loadSource(source.url); hls.attachMedia(video);
    } else {
      video.src = source.url; video.load();
      video.addEventListener('loadedmetadata', updateAudio, {once:true});
      video.addEventListener('error', () => setError('The selected source failed to load.'), {once:true});
    }
    return () => { hlsRef.current?.destroy(); hlsRef.current = null; video.removeAttribute('src'); video.load(); };
  }, [source?.id, source?.url, source?.mimeType]);

  const selectAudio = (id:number) => {
    const tracks = videoRef.current?.audioTracks;
    if (!tracks) return;
    for (let i=0; i<tracks.length; i++) tracks[i].enabled = i === id;
  };

  return <div className="fixed inset-0 z-[70] bg-black/95 flex flex-col">
    <header className="flex justify-between items-center p-4 border-b border-white/10">
      <div><div className="text-white font-semibold">CRATOR · Authorized sources</div><div className="text-xs text-white/50">{item.title}</div></div>
      <button onClick={onClose} className="rounded-lg px-3 py-2 bg-white/10 text-white">Close</button>
    </header>
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-4 gap-4">
      {!sources.length && !error && <p className="text-white/70">No authorized direct sources configured for this title.</p>}
      {error && <p className="text-rose-300 text-sm">{error}</p>}
      {source && <>
        <video ref={videoRef} controls playsInline className="w-full max-w-5xl max-h-[70vh] bg-black" />
        <div className="w-full max-w-5xl flex flex-wrap items-center gap-3">
          <label className="text-xs text-white/70">Source <select className="ml-2 bg-neutral-900 border border-white/20 rounded p-2 text-white" value={selected} onChange={e=>setSelected(e.target.value)}>{sources.map(s=><option key={s.id} value={s.id}>{s.provider} · {s.quality || s.name}</option>)}</select></label>
          {audioTracks.length>0 && <label className="text-xs text-white/70">Audio <select className="ml-2 bg-neutral-900 border border-white/20 rounded p-2 text-white" defaultValue="-1" onChange={e=>selectAudio(Number(e.target.value))}><option value="-1">Default</option>{audioTracks.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>}
          {qualityTracks.length>0 && <label className="text-xs text-white/70">Quality <select className="ml-2 bg-neutral-900 border border-white/20 rounded p-2 text-white" defaultValue="-1" onChange={e=>{if(hlsRef.current)hlsRef.current.currentLevel=Number(e.target.value);}}><option value="-1">Auto</option>{qualityTracks.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>}
          {(source.subtitles || []).length>0 && <label className="text-xs text-white/70">Subtitles <select className="ml-2 bg-neutral-900 border border-white/20 rounded p-2 text-white" value={subtitleUrl} onChange={e=>setSubtitleUrl(e.target.value)}><option value="">Off</option>{source.subtitles!.map((t,i)=><option key={i} value={t.url}>{t.label || t.language || 'Subtitle'}</option>)}</select></label>}
        </div>
        {subtitleUrl && <track kind="subtitles" src={subtitleUrl} label="Subtitles" default />}
      </>}
    </div>
  </div>;
}
