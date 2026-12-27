import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  Play,
  Loader2,
  ShieldCheck,
  Languages,
  Subtitles,
  Radio,
} from 'lucide-react';
import type {
  PlaybackPreferences,
  ProviderHealthStatus,
  ProviderId,
  ProvidersStatusResponse,
  ResolvedSourcesResponse,
} from '../types/providers';
import { AUDIO_LANGUAGE_OPTIONS } from '../types/providers';
import {
  fetchMovieSources,
  fetchProvidersStatus,
  fetchSingleProviderStatus,
  fetchTvSources,
  loadLocalPreferences,
  savePlaybackPreferences,
} from '../services/providersApi';
import { GlassButton } from './GlassButton';

interface StreamingStatusViewProps {
  onNavigate: (path: string) => void;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Not checked yet';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const StreamingStatusView: React.FC<StreamingStatusViewProps> = ({ onNavigate }) => {
  const [statusData, setStatusData] = useState<ProvidersStatusResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [checkingProvider, setCheckingProvider] = useState<ProviderId | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Preferences state
  const [preferences, setPreferences] = useState<PlaybackPreferences>(() => loadLocalPreferences());
  const [prefsSavedNotice, setPrefsSavedNotice] = useState<boolean>(false);

  // Live Source Tester state
  const [testType, setTestType] = useState<'movie' | 'tv'>('movie');
  const [testTmdbId, setTestTmdbId] = useState<string>('550');
  const [testSeason, setTestSeason] = useState<string>('1');
  const [testEpisode, setTestEpisode] = useState<string>('1');
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<ResolvedSourcesResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const loadStatus = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);

    try {
      const data = await fetchProvidersStatus(forceRefresh);
      setStatusData(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load provider diagnostics');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  const handleCheckSingleProvider = async (providerId: ProviderId) => {
    setCheckingProvider(providerId);
    try {
      const updated = await fetchSingleProviderStatus(providerId, true);
      setStatusData((prev) => {
        if (!prev) return prev;
        const nextProviders = prev.providers.map((p) =>
          p.provider === providerId ? updated : p
        );
        return {
          ...prev,
          providers: nextProviders,
          summary: {
            ...prev.summary,
            reachable: nextProviders.filter((p) => p.reachable).length,
          },
          checked_at: new Date().toISOString(),
        };
      });
    } catch {
      // Keep previous snapshot on transient failure
    } finally {
      setCheckingProvider(null);
    }
  };

  const handlePreferencePatch = async (patch: Partial<PlaybackPreferences>) => {
    const updated = await savePlaybackPreferences(patch);
    setPreferences(updated);
    setPrefsSavedNotice(true);
    window.setTimeout(() => setPrefsSavedNotice(false), 2000);
  };

  const runSourceTest = async (
    type: 'movie' | 'tv',
    tmdbIdStr: string,
    seasonStr = '1',
    episodeStr = '1'
  ) => {
    const tmdbId = Number.parseInt(tmdbIdStr, 10);
    const season = Number.parseInt(seasonStr, 10) || 1;
    const episode = Number.parseInt(episodeStr, 10) || 1;

    setTestType(type);
    setTestTmdbId(tmdbIdStr);
    setTestSeason(String(season));
    setTestEpisode(String(episode));
    setIsTesting(true);
    setTestError(null);

    try {
      const result =
        type === 'tv'
          ? await fetchTvSources(tmdbId, season, episode, {
              lang: preferences.preferred_audio_language,
              refresh: true,
            })
          : await fetchMovieSources(tmdbId, {
              lang: preferences.preferred_audio_language,
              refresh: true,
            });
      setTestResult(result);
    } catch (err: unknown) {
      setTestResult(null);
      setTestError(err instanceof Error ? err.message : 'Source resolution failed');
    } finally {
      setIsTesting(false);
    }
  };

  const renderStatusBadge = (provider: ProviderHealthStatus) => {
    if (provider.connection_status === 'reachable') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Reachable
        </span>
      );
    }
    if (provider.connection_status === 'degraded') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-400/30">
          <AlertTriangle className="w-3.5 h-3.5" />
          Degraded / Browser-Only
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-red-500/15 text-red-300 border border-red-400/30">
        <XCircle className="w-3.5 h-3.5" />
        {provider.connection_status === 'circuit-open' ? 'Circuit Open' : 'Unreachable'}
      </span>
    );
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-4 md:px-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <span className="eyebrow block">STREAMING INFRASTRUCTURE</span>
          <h1 className="font-display font-bold text-2xl sm:text-3xl text-white tracking-tight flex items-center gap-2.5 mt-1">
            <Activity className="w-6 h-6 text-white" />
            <span>Provider Diagnostics &amp; Playback</span>
          </h1>
          <p className="text-xs text-[#9a9ba1] mt-1.5 max-w-2xl">
            Live reachability checks, capability reporting, circuit-breaker telemetry, and
            playback preferences for CRATOR’s VidRift and HDPlay4u providers.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <GlassButton
            variant="pill"
            size="sm"
            shape="pill"
            loading={isRefreshing}
            onClick={() => loadStatus(true)}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />}
          >
            {isRefreshing ? 'Checking…' : 'Run Health Check'}
          </GlassButton>
        </div>
      </div>

      {/* 4-State Distinction Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          {
            step: '1. Provider Reachable',
            desc: 'Server probe confirmed HTTPS endpoint responds within timeout.',
          },
          {
            step: '2. Source Available',
            desc: 'Provider returned a validated direct stream or embed URL for a title.',
          },
          {
            step: '3. Playback Initialized',
            desc: 'Player attached HLS.js/HTML5 media or mounted embed iframe.',
          },
          {
            step: '4. Playback Successful',
            desc: 'Browser fired active video playback / embed load confirmation.',
          },
        ].map((item) => (
          <div
            key={item.step}
            className="glass-panel rounded-2xl p-4 border border-white/10 space-y-1"
          >
            <p className="text-xs font-semibold text-white font-display">{item.step}</p>
            <p className="text-[11px] text-[#9a9ba1] leading-relaxed">{item.desc}</p>
          </div>
        ))}
      </div>

      {/* Summary Stats */}
      {statusData && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="glass-panel rounded-2xl p-4 border border-white/10">
            <p className="text-[11px] font-mono uppercase text-[#8e9099]">Total Providers</p>
            <p className="text-2xl font-display font-bold text-white mt-1">
              {statusData.summary.total}
            </p>
          </div>
          <div className="glass-panel rounded-2xl p-4 border border-white/10">
            <p className="text-[11px] font-mono uppercase text-[#8e9099]">Reachable Now</p>
            <p className="text-2xl font-display font-bold text-emerald-400 mt-1">
              {statusData.summary.reachable} / {statusData.summary.total}
            </p>
          </div>
          <div className="glass-panel rounded-2xl p-4 border border-white/10">
            <p className="text-[11px] font-mono uppercase text-[#8e9099]">Direct Providers</p>
            <p className="text-2xl font-display font-bold text-white mt-1">
              {statusData.summary.direct_providers}
            </p>
          </div>
          <div className="glass-panel rounded-2xl p-4 border border-white/10">
            <p className="text-[11px] font-mono uppercase text-[#8e9099]">Embed Providers</p>
            <p className="text-2xl font-display font-bold text-white mt-1">
              {statusData.summary.embed_providers}
            </p>
          </div>
        </div>
      )}

      {/* Playback Preferences Panel */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6 border border-white/10 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Languages className="w-4 h-4 text-white" />
            <h2 className="font-display font-semibold text-base text-white">
              Multi-Audio, Subtitles &amp; Fallback Preferences
            </h2>
          </div>
          {prefsSavedNotice && (
            <span className="text-xs font-mono text-emerald-300">Preferences saved</span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Preferred Audio */}
          <div className="space-y-2">
            <label className="text-[11px] font-mono uppercase text-[#9a9ba1] block">
              Preferred Audio Language
            </label>
            <select
              value={preferences.preferred_audio_language}
              onChange={(e) =>
                handlePreferencePatch({
                  preferred_audio_language: e.target.value as PlaybackPreferences['preferred_audio_language'],
                })
              }
              className="glass-control w-full rounded-xl px-3 py-2.5 text-xs text-white bg-[#0d0f17] border border-white/15 focus:outline-none"
            >
              {AUDIO_LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code} className="bg-[#0d0f17] text-white">
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-[#8e9099]">
              Auto-selected when available in a direct HLS manifest; falls back to original audio.
            </p>
          </div>

          {/* Subtitles */}
          <div className="space-y-2">
            <label className="text-[11px] font-mono uppercase text-[#9a9ba1] block">
              Subtitles (Direct Streams)
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  handlePreferencePatch({ subtitles_enabled: !preferences.subtitles_enabled })
                }
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-medium border cursor-pointer ${
                  preferences.subtitles_enabled
                    ? 'bg-white text-black border-white'
                    : 'bg-white/5 text-white border-white/15'
                }`}
              >
                <Subtitles className="w-3.5 h-3.5" />
                {preferences.subtitles_enabled ? 'Enabled' : 'Off'}
              </button>
              <select
                value={preferences.preferred_subtitle_language}
                onChange={(e) =>
                  handlePreferencePatch({ preferred_subtitle_language: e.target.value })
                }
                aria-label="Preferred subtitle language"
                className="glass-control flex-1 rounded-xl px-3 py-2.5 text-xs text-white bg-[#0d0f17] border border-white/15 focus:outline-none"
              >
                <option value="en" className="bg-[#0d0f17]">English (en)</option>
                <option value="hi" className="bg-[#0d0f17]">Hindi (hi)</option>
                <option value="fr" className="bg-[#0d0f17]">French (fr)</option>
                <option value="es" className="bg-[#0d0f17]">Spanish (es)</option>
                <option value="pt" className="bg-[#0d0f17]">Portuguese (pt)</option>
                <option value="de" className="bg-[#0d0f17]">German (de)</option>
                <option value="ja" className="bg-[#0d0f17]">Japanese (ja)</option>
              </select>
            </div>
          </div>

          {/* Automatic Fallback */}
          <div className="space-y-2">
            <label className="text-[11px] font-mono uppercase text-[#9a9ba1] block">
              Pre-Start Auto-Fallback
            </label>
            <button
              type="button"
              onClick={() =>
                handlePreferencePatch({ auto_fallback: !preferences.auto_fallback })
              }
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium border cursor-pointer ${
                preferences.auto_fallback
                  ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30'
                  : 'bg-white/5 text-white/80 border-white/15'
              }`}
            >
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4" />
                {preferences.auto_fallback ? 'Active (Before Playback Starts)' : 'Manual Only'}
              </span>
              <span className="font-mono text-[10px] uppercase">
                {preferences.auto_fallback ? 'ON' : 'OFF'}
              </span>
            </button>
            <p className="text-[11px] text-[#8e9099]">
              Never switches providers while you are actively watching a video.
            </p>
          </div>
        </div>
      </section>

      {/* Provider Diagnostics Grid */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display font-semibold text-lg text-white">
            Registered Playback Providers
          </h2>
          {statusData && (
            <span className="text-[11px] font-mono text-[#8e9099]">
              Updated {formatTimestamp(statusData.checked_at)}
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="glass-panel rounded-2xl p-12 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-7 h-7 text-white animate-spin" />
            <p className="text-xs font-mono text-[#9a9ba1]">Probing registered providers…</p>
          </div>
        ) : error ? (
          <div className="glass-panel rounded-2xl p-6 border border-red-400/30 text-sm text-red-200">
            {error}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {(statusData?.providers || []).map((p) => (
              <div
                key={p.provider}
                className="glass-panel rounded-2xl p-5 border border-white/10 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-mono text-[#8e9099]">
                          #{p.priority}
                        </span>
                        <h3 className="font-display font-semibold text-base text-white">
                          {p.name}
                        </h3>
                        <span
                          className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded-full border ${
                            p.provider_type === 'direct'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                              : 'bg-white/8 text-white/80 border-white/15'
                          }`}
                        >
                          {p.provider_type}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono text-[#8e9099] mt-0.5">
                        ID: {p.provider} · Modes: {p.playback_modes.join(', ').toUpperCase()}
                      </p>
                    </div>
                    {renderStatusBadge(p)}
                  </div>

                  {/* Capability Chips */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {[
                      { label: 'Movies', ok: p.capabilities.movies },
                      { label: 'TV Shows', ok: p.capabilities.tv },
                      { label: 'Multi-Audio API', ok: p.capabilities.multi_audio_api },
                      { label: 'Subtitle API', ok: p.capabilities.subtitle_api },
                    ].map((cap) => (
                      <div
                        key={cap.label}
                        className="rounded-lg bg-white/[0.03] border border-white/8 px-2.5 py-1.5 flex items-center justify-between gap-1.5"
                      >
                        <span className="text-[#b8bac4]">{cap.label}</span>
                        <span className={cap.ok ? 'text-emerald-400 font-mono' : 'text-[#6c6e78] font-mono'}>
                          {cap.ok ? 'Yes' : 'No'}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Telemetry Row */}
                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono bg-white/[0.02] rounded-xl p-2.5 border border-white/8">
                    <div>
                      <span className="text-[#7c7e87] block">Latency</span>
                      <span className="text-white">
                        {p.response_time_ms !== null ? `${p.response_time_ms} ms` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#7c7e87] block">Circuit</span>
                      <span className="text-white uppercase">{p.circuit_state}</span>
                    </div>
                    <div>
                      <span className="text-[#7c7e87] block">Last Success</span>
                      <span className="text-white">{formatTimestamp(p.last_successful_check)}</span>
                    </div>
                  </div>

                  <p className="text-xs text-[#9a9ba1] leading-relaxed">{p.capabilities.notes}</p>

                  {p.last_error && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-400/20 px-3 py-2 text-[11px] text-amber-200">
                      Note: {p.last_error}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/8">
                  <a
                    href={p.capabilities.documentation_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-[#b8bac4] hover:text-white transition-colors"
                  >
                    <span>Provider Docs</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>

                  <button
                    type="button"
                    onClick={() => handleCheckSingleProvider(p.provider)}
                    disabled={checkingProvider === p.provider}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/15 border border-white/10 text-xs text-white cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${checkingProvider === p.provider ? 'animate-spin' : ''}`}
                    />
                    <span>Check Now</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Live Source Discovery & Direct Multi-Audio Tester */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6 border border-white/10 space-y-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-white" />
            <h2 className="font-display font-semibold text-base text-white">
              Live Source Tester (VidRift &amp; HDPlay4u)
            </h2>
          </div>
          <p className="text-xs text-[#9a9ba1]">
            Query CRATOR’s provider API for any TMDB Movie or TV Episode and inspect the
            normalized embed responses from VidRift and HDPlay4u.
          </p>
        </div>

        {/* Quick Verified Presets */}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => runSourceTest('movie', '550')}
            className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-xs text-white cursor-pointer"
          >
            Test Movie (Fight Club · 550)
          </button>
          <button
            type="button"
            onClick={() => runSourceTest('tv', '1396', '1', '1')}
            className="px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/15 border border-white/15 text-xs text-white cursor-pointer"
          >
            Test TV Episode (Breaking Bad · 1396 S1E1)
          </button>
        </div>

        {/* Custom Query Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSourceTest(testType, testTmdbId, testSeason, testEpisode);
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div>
            <label className="text-[10px] font-mono uppercase text-[#8e9099] block mb-1">
              Type
            </label>
            <select
              value={testType}
              onChange={(e) => setTestType(e.target.value as 'movie' | 'tv')}
              className="rounded-xl px-3 py-2 text-xs text-white bg-[#0d0f17] border border-white/15"
            >
              <option value="movie">Movie</option>
              <option value="tv">TV Episode</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] font-mono uppercase text-[#8e9099] block mb-1">
              TMDB ID
            </label>
            <input
              type="text"
              value={testTmdbId}
              onChange={(e) => setTestTmdbId(e.target.value)}
              className="w-28 rounded-xl px-3 py-2 text-xs text-white bg-[#0d0f17] border border-white/15 font-mono"
              placeholder="550"
            />
          </div>
          {testType === 'tv' && (
            <>
              <div>
                <label className="text-[10px] font-mono uppercase text-[#8e9099] block mb-1">
                  Season
                </label>
                <input
                  type="number"
                  min={1}
                  value={testSeason}
                  onChange={(e) => setTestSeason(e.target.value)}
                  className="w-20 rounded-xl px-3 py-2 text-xs text-white bg-[#0d0f17] border border-white/15 font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] font-mono uppercase text-[#8e9099] block mb-1">
                  Episode
                </label>
                <input
                  type="number"
                  min={1}
                  value={testEpisode}
                  onChange={(e) => setTestEpisode(e.target.value)}
                  className="w-20 rounded-xl px-3 py-2 text-xs text-white bg-[#0d0f17] border border-white/15 font-mono"
                />
              </div>
            </>
          )}

          <GlassButton variant="primary" size="sm" shape="pill" loading={isTesting} type="submit">
            Resolve Sources
          </GlassButton>

          {testTmdbId && /^\d+$/.test(testTmdbId) && (
            <GlassButton
              variant="secondary"
              size="sm"
              shape="pill"
              leftIcon={<Play className="w-3.5 h-3.5 fill-current" />}
              onClick={() => {
                if (testType === 'tv') {
                  onNavigate(`/watch/tv/${testTmdbId}/${testSeason || '1'}/${testEpisode || '1'}`);
                } else {
                  onNavigate(`/watch/movie/${testTmdbId}`);
                }
              }}
            >
              Launch in Player
            </GlassButton>
          )}
        </form>

        {testError && (
          <div className="rounded-xl bg-red-500/10 border border-red-400/25 p-3 text-xs text-red-200">
            {testError}
          </div>
        )}

        {testResult && (
          <div className="space-y-3 pt-2 border-t border-white/10">
            <div className="flex items-center justify-between flex-wrap gap-2 text-xs font-mono">
              <span className="text-white">
                Resolved {testResult.available_count} available source(s) · Recommended:{' '}
                <strong className="text-emerald-300">
                  {testResult.recommended_provider || 'none'}
                </strong>
              </span>
              <span className="text-[#8e9099]">
                {testResult.cached ? 'Cached' : 'Fresh'} · {formatTimestamp(testResult.resolved_at)}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {testResult.sources.map((src) => (
                <div
                  key={src.provider}
                  className="rounded-xl bg-white/[0.03] border border-white/10 p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">
                      #{src.priority} {src.provider_name}
                    </span>
                    <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-white/10 text-white/90">
                      {src.provider_type} · {src.playback_mode}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[#9a9ba1] truncate">
                    {src.playback_url || src.embed_url}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
