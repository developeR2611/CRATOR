import express from 'express';
import type { Request, Response } from 'express';
import dotenv from 'dotenv';
import providersRouter from './providers/routes.ts';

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
    streamingProvider: 'VidRift + HDPlay4u',
    metadataProvider: 'TMDB',
    hasTmdbKey: Boolean(getTmdbKey()),
  });
});

// ==================== UNIFIED PROVIDER ROUTES (VIDRIFT + HDPLAY4U) ====================
app.use('/api/providers', providersRouter);

// ==================== VIDRIFT AVAILABILITY ROUTES ====================
function buildVidRiftAvailabilityPayload(
  rawTmdbId: unknown,
  rawType: unknown,
  rawSeason?: unknown,
  rawEpisode?: unknown
) {
  const cleanId = String(rawTmdbId || '')
    .replace(/^tmdb-(movie|tv|series)-/i, '')
    .replace(/\D/g, '')
    .trim();
  const tmdbId = Number.parseInt(cleanId, 10);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return null;
  }

  const typeStr = String(rawType || 'movie').toLowerCase();
  const mediaType = typeStr === 'tv' || typeStr === 'series' || typeStr === 'anime' ? 'tv' : 'movie';
  const season = Number.parseInt(String(rawSeason || '1'), 10);
  const episode = Number.parseInt(String(rawEpisode || '1'), 10);
  const safeSeason = Number.isInteger(season) && season > 0 ? season : 1;
  const safeEpisode = Number.isInteger(episode) && episode > 0 ? episode : 1;

  const embedUrl =
    mediaType === 'tv'
      ? `https://embed.vidrift.net/embed/tv/${tmdbId}/${safeSeason}/${safeEpisode}`
      : `https://embed.vidrift.net/embed/movie/${tmdbId}`;

  return {
    available: true,
    provider: 'VidRift',
    tmdbId,
    mediaType,
    ...(mediaType === 'tv' ? { season: safeSeason, episode: safeEpisode } : {}),
    embedUrl,
  };
}

app.get('/api/vidrift/availability', (req: Request, res: Response) => {
  const payload = buildVidRiftAvailabilityPayload(
    req.query.tmdbId,
    req.query.type || req.query.mediaType,
    req.query.season,
    req.query.episode
  );
  if (!payload) {
    return res.status(400).json({ available: false, error: 'Valid positive numeric tmdbId is required.' });
  }
  res.json(payload);
});

app.post('/api/vidrift/availability', (req: Request, res: Response) => {
  const payload = buildVidRiftAvailabilityPayload(
    req.body?.tmdbId,
    req.body?.type || req.body?.mediaType,
    req.body?.season,
    req.body?.episode
  );
  if (!payload) {
    return res.status(400).json({ available: false, error: 'Valid positive numeric tmdbId is required.' });
  }
  res.json(payload);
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

function parseTmdbRouteId(rawId: unknown): string | null {
  const clean = String(rawId || '')
    .replace(/^tmdb-(movie|tv|series)-/i, '')
    .replace(/^tmdb-/i, '')
    .trim();
  return /^\d+$/.test(clean) && Number(clean) > 0 ? clean : null;
}

// 4. Movie Details (including credits, recommendations, and official logos)
app.get('/api/tmdb/movie/:id', async (req: Request, res: Response) => {
  const cleanId = parseTmdbRouteId(req.params.id);
  if (!cleanId) {
    return res.status(400).json({ error: 'Valid numeric TMDB movie ID is required.' });
  }
  const result = await callTmdbApi(`/movie/${cleanId}`, {
    append_to_response: 'credits,videos,recommendations,images',
    include_image_language: 'en,null',
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 5. TV Show Details (including credits, recommendations, and official logos)
app.get('/api/tmdb/tv/:id', async (req: Request, res: Response) => {
  const cleanId = parseTmdbRouteId(req.params.id);
  if (!cleanId) {
    return res.status(400).json({ error: 'Valid numeric TMDB TV ID is required.' });
  }
  const result = await callTmdbApi(`/tv/${cleanId}`, {
    append_to_response: 'credits,videos,recommendations,images,external_ids',
    include_image_language: 'en,null',
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 5b. Dedicated Movie/TV Images & Logos endpoint
app.get('/api/tmdb/:type/:id/images', async (req: Request, res: Response) => {
  const cleanId = parseTmdbRouteId(req.params.id);
  if (!cleanId) {
    return res.status(400).json({ error: 'Valid numeric TMDB ID is required.' });
  }
  const type = req.params.type === 'tv' || req.params.type === 'series' ? 'tv' : 'movie';
  const result = await callTmdbApi(`/${type}/${cleanId}/images`, {
    include_image_language: 'en,null',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 6. TV Season Episodes
app.get('/api/tmdb/tv/:id/season/:season_number', async (req: Request, res: Response) => {
  const cleanId = parseTmdbRouteId(req.params.id);
  const seasonNumber = String(req.params.season_number || '').trim();
  if (!cleanId || !/^\d+$/.test(seasonNumber)) {
    return res.status(400).json({ error: 'Valid numeric TMDB TV ID and season number are required.' });
  }
  const result = await callTmdbApi(`/tv/${cleanId}/season/${seasonNumber}`, {
    language: 'en-US',
  });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 7. Popular Movies/Series
app.get('/api/tmdb/popular/:type', async (req: Request, res: Response) => {
  const endpoint = req.params.type === 'tv' || req.params.type === 'series' ? '/tv/popular' : '/movie/popular';
  const rawPage = req.query.page ? Number(req.query.page) : 1;
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const result = await callTmdbApi(endpoint, { language: 'en-US', page });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 8. Top Rated Movies/Series
app.get('/api/tmdb/top_rated/:type', async (req: Request, res: Response) => {
  const endpoint = req.params.type === 'tv' || req.params.type === 'series' ? '/tv/top_rated' : '/movie/top_rated';
  const rawPage = req.query.page ? Number(req.query.page) : 1;
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const result = await callTmdbApi(endpoint, { language: 'en-US', page });
  if (!result.ok) return res.status(result.status || 500).json(result);
  res.json(result.data);
});

// 9. Recommendations & Similar Titles
app.get('/api/tmdb/:type/:id/recommendations', async (req: Request, res: Response) => {
  const cleanId = parseTmdbRouteId(req.params.id);
  if (!cleanId) {
    return res.status(400).json({ error: 'Valid numeric TMDB ID is required.' });
  }
  const mediaType = req.params.type === 'tv' || req.params.type === 'series' ? 'tv' : 'movie';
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

// Ensure unmatched /api/* endpoints return JSON 404 rather than falling through to SPA HTML
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

export default app;
