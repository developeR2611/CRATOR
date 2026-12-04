import express from 'express';
import type { Request, Response } from 'express';
import dotenv from 'dotenv';

dotenv.config();

const app = express();

// Allow native Capacitor WebViews and local development to call the public API.
// Additional trusted origins can be supplied as a comma-separated server setting.
const allowedOrigins = new Set([
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000',
]);

app.use((req: Request, res: Response, next) => {
  const origin = req.headers.origin;
  const extraOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (origin && (allowedOrigins.has(origin) || extraOrigins.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json());

// ==================== TMDB API CONFIGURATION ====================
const getTmdbKey = () => {
  return (
    process.env.TMDB_API_KEY ||
    process.env.TMDB_READ_TOKEN ||
    ''
  ).trim();
};

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';

// Helper for TMDB API calls
async function callTmdbApi(endpoint: string, params: Record<string, string | number | undefined> = {}) {
  const apiKey = getTmdbKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 401,
      error: 'TMDB_API_KEY is not configured on the server.',
      code: 'TMDB_KEY_MISSING',
    };
  }

  const isBearer = apiKey.startsWith('ey');
  const url = new URL(`${TMDB_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`);

  if (!isBearer) {
    url.searchParams.set('api_key', apiKey);
  }

  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'User-Agent': 'CRATOR-Cinema-4K/3.0',
  };

  if (isBearer) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url.toString(), { headers, signal: controller.signal });
    clearTimeout(timeoutId);
    const data = await res.json();
    return { ok: res.ok, status: res.status, data };
  } catch (err: any) {
    clearTimeout(timeoutId);
    return { ok: false, status: 500, error: err.message || 'TMDB request error' };
  }
}

// ==================== HEALTH & STATUS ROUTE ====================
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    streamingProvider: 'VidRift',
    metadataProvider: 'TMDB',
    hasTmdbKey: Boolean(getTmdbKey()),
  });
});

// ==================== VIDRIFT AVAILABILITY REGISTRY ====================
const availabilityCache = new Map<string, { available: boolean; reason: string; timestamp: number }>();

app.get('/api/vidrift/availability', (req: Request, res: Response) => {
  const tmdbId = req.query.tmdbId ? String(req.query.tmdbId) : '';
  const type = req.query.type ? String(req.query.type) : 'movie';

  if (!tmdbId) {
    return res.status(400).json({ error: 'tmdbId query parameter required' });
  }

  const key = `${type}:${tmdbId}`;
  const record = availabilityCache.get(key);

  if (record) {
    return res.json({ found: true, ...record });
  }

  res.json({ found: false, tmdbId, type, checkedAt: Date.now() });
});

app.post('/api/vidrift/availability', (req: Request, res: Response) => {
  const { tmdbId, type = 'movie', available = true, reason = 'client_verified' } = req.body || {};
  if (!tmdbId) {
    return res.status(400).json({ error: 'tmdbId required in body' });
  }

  const key = `${type}:${tmdbId}`;
  availabilityCache.set(key, {
    available: Boolean(available),
    reason: String(reason),
    timestamp: Date.now(),
  });

  res.json({ success: true, key, available });
});

// ==================== TMDB API ROUTES ====================

// 1. Status & Configuration
app.get('/api/tmdb/status', async (_req: Request, res: Response) => {
  const key = getTmdbKey();
  const hasKey = Boolean(key);
  let isVerified = false;

  if (hasKey) {
    try {
      const testRes = await callTmdbApi('/trending/all/day', {});
      isVerified = testRes.ok;
    } catch {
      isVerified = false;
    }
  }

  res.json({
    status: 'ok',
    configured: hasKey,
    hasKey,
    isVerified,
  });
});

// 2. Trending on TMDB (supports mediaType=all|movie|tv & timeWindow=day|week)
app.get('/api/tmdb/trending', async (req: Request, res: Response) => {
  const rawType = String(req.query.mediaType || 'all').toLowerCase();
  const rawWindow = String(req.query.timeWindow || 'week').toLowerCase();
  const mediaType = rawType === 'movie' || rawType === 'tv' ? rawType : 'all';
  const timeWindow = rawWindow === 'day' ? 'day' : 'week';

  const result = await callTmdbApi(`/trending/${mediaType}/${timeWindow}`, { language: 'en-US' });
  if (!result.ok) {
    return res.status(result.status || 500).json(result);
  }
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  res.json(result.data);
});

// 3. Search on TMDB
app.get('/api/tmdb/search', async (req: Request, res: Response) => {
  const query = req.query.query ? String(req.query.query) : '';
  const page = req.query.page ? Number(req.query.page) : 1;

  if (!query.trim()) {
    return res.status(400).json({ error: 'Query parameter is required' });
  }

  const result = await callTmdbApi('/search/multi', {
    query: query.trim(),
    include_adult: 'false',
    language: 'en-US',
    page,
  });

  if (!result.ok) {
    return res.status(result.status || 500).json(result);
  }
  res.json(result.data);
});

// 4. Movie Details (including credits, recommendations, and official logos)
app.get('/api/tmdb/movie/:id', async (req: Request, res: Response) => {
  const result = await callTmdbApi(`/movie/${req.params.id}`, {
    append_to_response: 'credits,videos,recommendations,images',
    include_image_language: 'en,null',
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 5. TV Show Details (including credits, recommendations, and official logos)
app.get('/api/tmdb/tv/:id', async (req: Request, res: Response) => {
  const result = await callTmdbApi(`/tv/${req.params.id}`, {
    append_to_response: 'credits,videos,recommendations,images',
    include_image_language: 'en,null',
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 5b. Dedicated Movie/TV Images & Logos endpoint
app.get('/api/tmdb/:type/:id/images', async (req: Request, res: Response) => {
  const type = req.params.type === 'tv' || req.params.type === 'series' ? 'tv' : 'movie';
  const result = await callTmdbApi(`/${type}/${req.params.id}/images`, {
    include_image_language: 'en,null',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 6. TV Season Episodes
app.get('/api/tmdb/tv/:id/season/:season_number', async (req: Request, res: Response) => {
  const result = await callTmdbApi(`/tv/${req.params.id}/season/${req.params.season_number}`, {
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 7. Popular Movies/Series
app.get('/api/tmdb/popular/:type', async (req: Request, res: Response) => {
  const endpoint = req.params.type === 'tv' || req.params.type === 'series' ? '/tv/popular' : '/movie/popular';
  const page = req.query.page ? Number(req.query.page) : 1;
  const result = await callTmdbApi(endpoint, { language: 'en-US', page });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 8. Top Rated Movies/Series
app.get('/api/tmdb/top_rated/:type', async (req: Request, res: Response) => {
  const endpoint = req.params.type === 'tv' || req.params.type === 'series' ? '/tv/top_rated' : '/movie/top_rated';
  const page = req.query.page ? Number(req.query.page) : 1;
  const result = await callTmdbApi(endpoint, { language: 'en-US', page });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 9. Recommendations & Similar Titles
app.get('/api/tmdb/:type/:id/recommendations', async (req: Request, res: Response) => {
  const mediaType = req.params.type === 'tv' || req.params.type === 'series' ? 'tv' : 'movie';
  const cleanId = String(req.params.id).replace(/^tmdb-(movie|tv|series)-/, '');
  const result = await callTmdbApi(`/${mediaType}/${cleanId}/recommendations`, { language: 'en-US', page: 1 });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 10. Movie / TV Videos & Trailers
app.get('/api/tmdb/:type/:id/videos', async (req: Request, res: Response) => {
  const rawType = String(req.params.type || '').toLowerCase();
  if (rawType !== 'movie' && rawType !== 'tv' && rawType !== 'series') {
    return res.status(400).json({ error: 'Invalid media type. Expected movie or tv.' });
  }

  const mediaType = rawType === 'movie' ? 'movie' : 'tv';
  const cleanId = String(req.params.id || '')
    .replace(/^tmdb-(movie|tv|series)-/i, '')
    .replace(/^tmdb-/i, '')
    .trim();

  if (!/^\d+$/.test(cleanId)) {
    return res.status(400).json({ error: 'Valid numeric TMDB ID is required.' });
  }

  const result = await callTmdbApi(`/${mediaType}/${cleanId}/videos`, { language: 'en-US' });
  if (!result.ok) return res.status(result.status || 500).json(result);

  const enResults = Array.isArray(result.data?.results) ? result.data.results : [];
  if (enResults.length > 0) {
    return res.json(result.data);
  }

  const anyLang = await callTmdbApi(`/${mediaType}/${cleanId}/videos`, {});
  if (!anyLang.ok) return res.json(result.data);
  res.json(anyLang.data);
});

// 11. Search TMDB Person by Name (fallback when cast entry lacks ID)
app.get('/api/tmdb/person/search', async (req: Request, res: Response) => {
  const query = req.query.query ? String(req.query.query).trim() : '';
  if (!query) {
    return res.status(400).json({ error: 'Query parameter is required.' });
  }

  const result = await callTmdbApi('/search/person', {
    query,
    include_adult: 'false',
    language: 'en-US',
    page: 1,
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 12. Person Details & Combined Credits
app.get('/api/tmdb/person/:id', async (req: Request, res: Response) => {
  const cleanId = String(req.params.id || '').replace(/^tmdb-person-/i, '').trim();
  if (!/^\d+$/.test(cleanId) || Number(cleanId) <= 0) {
    return res.status(400).json({ error: 'Valid numeric TMDB person ID is required.' });
  }

  const result = await callTmdbApi(`/person/${cleanId}`, {
    append_to_response: 'combined_credits',
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// ==================== MULTI-PROVIDER PLAYBACK ====================
// VidRift is the default embed. Direct URLs must be operator-owned or licensed.
type AuthorizedSource = {
  id?: string;
  provider?: string;
  name?: string;
  url: string;
  type: 'application/x-mpegURL' | 'video/mp4';
  quality?: string;
  subtitles?: Array<{ src: string; label: string; language?: string }>;
};

const AGGREGATOR_PROVIDERS = [
  ['showbox', 'Showbox / FebBox'],
  ['4khdhub', '4KHDHub'],
  ['vixsrc', 'VixSrc'],
  ['videasy', 'Videasy'],
  ['vidlink', 'Vidlink'],
  ['dahmermovies', 'DahmerMovies'],
  ['streamflix', 'StreamFlix'],
  ['vaplayer', 'VaPlayer'],
  ['castletv', 'CastleTV'],
  ['hdghartv', 'HDGharTV'],
  ['netmirror', 'NetMirror'],
  ['onetouchtv', 'OneTouchTV'],
  ['zxcstreams', 'ZXCStreams'],
] as const;

const getEnabledAggregatorProviders = () => new Set(
  (process.env.TMDB_EMBED_ENABLED_PROVIDERS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => AGGREGATOR_PROVIDERS.some(([id]) => id === value))
);

app.get('/api/streaming/providers', (_req: Request, res: Response) => {
  const enabled = getEnabledAggregatorProviders();
  const aggregatorConfigured = Boolean(process.env.TMDB_EMBED_API_BASE_URL);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    providers: [
      { id: 'vidrift', name: 'VidRift', kind: 'embed', enabled: true },
      { id: 'cinesrc', name: 'CineSrc', kind: 'embed', enabled: true },
      ...AGGREGATOR_PROVIDERS.map(([id, name]) => ({
        id, name, kind: 'aggregator', enabled: aggregatorConfigured && enabled.has(id),
        configured: aggregatorConfigured, requiresAuthorization: true,
      })),
      { id: 'authorized', name: 'Authorized direct sources', kind: 'direct', enabled: (() => { try { return Array.isArray(JSON.parse(process.env.AUTHORIZED_STREAMS_JSON || '[]')) && JSON.parse(process.env.AUTHORIZED_STREAMS_JSON || '[]').length > 0; } catch { return false; } })() },
    ],
  });
});

app.get('/api/streaming/sources', async (req: Request, res: Response) => {
  const tmdbId = String(req.query.tmdbId || '');
  const type = String(req.query.type || 'movie');
  const season = String(req.query.season || '1');
  const episode = String(req.query.episode || '1');

  if (!/^\d+$/.test(tmdbId) || Number(tmdbId) <= 0 || !['movie', 'tv'].includes(type) ||
      !/^\d+$/.test(season) || !/^\d+$/.test(episode)) {
    return res.status(400).json({ error: 'Valid TMDB ID, media type and episode coordinates are required.' });
  }

  let catalog: any[];
  try {
    const parsed: unknown = JSON.parse(process.env.AUTHORIZED_STREAMS_JSON || '[]');
    if (!Array.isArray(parsed)) throw new Error('Expected an array');
    catalog = parsed;
  } catch {
    return res.status(500).json({ error: 'AUTHORIZED_STREAMS_JSON must be a valid JSON array.' });
  }

  const sources: AuthorizedSource[] = catalog
    .filter((entry: any) =>
      entry && String(entry.tmdbId) === tmdbId &&
      String(entry.mediaType || 'movie') === type &&
      (type !== 'tv' || (String(entry.season || 1) === season && String(entry.episode || 1) === episode)) &&
      typeof entry.url === 'string' && /^https:\/\//i.test(entry.url) &&
      ['application/x-mpegURL', 'video/mp4'].includes(entry.type)
    )
    .map((entry: any, index: number) => ({
      id: String(entry.id || 'authorized-' + (index + 1)),
      provider: String(entry.provider || 'Authorized source'),
      name: String(entry.name || entry.provider || 'Source ' + (index + 1)),
      url: entry.url,
      type: entry.type,
      quality: typeof entry.quality === 'string' ? entry.quality : undefined,
      subtitles: Array.isArray(entry.subtitles) ? entry.subtitles.filter((track: any) =>
        track && typeof track.src === 'string' && /^https:\/\//i.test(track.src) &&
        typeof track.label === 'string'
      ).map((track: any) => ({
        src: track.src,
        label: track.label,
        language: typeof track.language === 'string' ? track.language : undefined,
      })) : [],
    }));

  // The optional self-hosted TMDB-Embed-API adapter stays off unless the
  // operator explicitly allowlists individual providers in the environment.
  const aggregatorBase = (process.env.TMDB_EMBED_API_BASE_URL || '').trim().replace(/\/+$/, '');
  const enabledProviders = getEnabledAggregatorProviders();
  const aggregatorSources: AuthorizedSource[] = [];
  if (aggregatorBase && enabledProviders.size) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);
    try {
      const requests = await Promise.allSettled([...enabledProviders].map(async (providerId) => {
        const mediaPath = type === 'tv' ? 'series' : 'movie';
        const url = new URL(`/api/streams/${providerId}/${mediaPath}/${tmdbId}`, aggregatorBase);
        if (type === 'tv') {
          url.searchParams.set('season', season);
          url.searchParams.set('episode', episode);
        }
        const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
        if (!response.ok) return [];
        const payload: any = await response.json();
        const entries = Array.isArray(payload) ? payload : Array.isArray(payload?.streams) ? payload.streams : [];
        return entries.flatMap((entry: any, index: number) => {
          // Do not expose streams requiring custom upstream headers through a plain browser player.
          if (!entry || entry.headers || typeof entry.url !== 'string' || !/^https:\/\//i.test(entry.url)) return [];
          const explicitType = String(entry.type || entry.mimeType || entry.mime || '');
          const inferredType = /\.m3u8(?:$|[?#])/i.test(entry.url) ? 'application/x-mpegURL' :
            /\.mp4(?:$|[?#])/i.test(entry.url) ? 'video/mp4' : '';
          const mediaType = explicitType.includes('mpegURL') || explicitType.includes('mpegurl') ? 'application/x-mpegURL' :
            explicitType.includes('video/mp4') ? 'video/mp4' : inferredType;
          if (!mediaType) return [];
          return [{
            id: `${providerId}-${index + 1}`, provider: String(entry.provider || providerId),
            name: String(entry.name || entry.title || entry.quality || providerId),
            url: entry.url, type: mediaType,
            quality: typeof entry.quality === 'string' ? entry.quality : undefined,
            subtitles: Array.isArray(entry.subtitles) ? entry.subtitles.flatMap((track: any) =>
              track && typeof (track.src || track.url) === 'string' && /^https:\/\//i.test(track.src || track.url)
                ? [{ src: track.src || track.url, label: String(track.label || track.lang || 'Subtitle'), language: typeof track.lang === 'string' ? track.lang : undefined }]
                : []) : [],
          }];
        });
      }));
      for (const result of requests) if (result.status === 'fulfilled') aggregatorSources.push(...result.value);
    } catch (error) {
      console.warn('[CRATOR] Optional provider aggregator request failed:', error);
    } finally {
      clearTimeout(timeout);
    }
  }

  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    tmdbId: Number(tmdbId), type,
    sources: [...sources, ...aggregatorSources].map(source => ({ ...source, kind: 'direct' })),
  });
});


// Ensure unmatched /api/* endpoints return JSON 404 rather than falling through to SPA HTML
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found' });
});


export default app;
