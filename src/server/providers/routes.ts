import express from 'express';
import type { Request, Response } from 'express';
import { providerManager } from './providerManager.ts';
import { createProviderRateLimiter, logProviderEvent } from './security.ts';
import type { PreferredAudioLanguage, ProviderId } from './types.ts';

const router = express.Router();

// Rate-limit provider endpoints safely per IP
router.use(
  createProviderRateLimiter({
    windowMs: 60_000,
    maxRequests: 180,
  })
);

function parsePositiveInt(raw: unknown): number | null {
  const clean = String(raw || '')
    .replace(/^tmdb-(movie|tv|series)-/i, '')
    .replace(/^tmdb-/i, '')
    .trim();
  if (!/^\d+$/.test(clean)) return null;
  const parsed = Number.parseInt(clean, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseImdbId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase();
  return /^tt\d{5,12}$/.test(clean) ? clean : undefined;
}

// 1. List registered providers and priority order
router.get('/', (_req: Request, res: Response) => {
  res.json({
    success: true,
    providers: providerManager.listProviders(),
    preferences: providerManager.getPreferences(),
  });
});

// 2. Aggregated provider capabilities matrix
router.get('/capabilities', (_req: Request, res: Response) => {
  res.json({
    success: true,
    capabilities: providerManager.getCapabilitiesList(),
  });
});

// 3. Get / Update playback & provider preferences
router.get('/preferences', (_req: Request, res: Response) => {
  res.json({
    success: true,
    preferences: providerManager.getPreferences(),
  });
});

router.post('/preferences', (req: Request, res: Response) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      error: 'Request body must be a JSON object.',
    });
  }

  const validAudio = new Set<PreferredAudioLanguage>([
    'original',
    'hi',
    'en',
    'ta',
    'te',
    'ml',
    'ja',
    'ko',
  ]);

  if (
    body.preferred_audio_language !== undefined &&
    !validAudio.has(body.preferred_audio_language)
  ) {
    return res.status(400).json({
      success: false,
      error: 'Unsupported preferred_audio_language value.',
    });
  }

  if (body.provider_priority !== undefined && !Array.isArray(body.provider_priority)) {
    return res.status(400).json({
      success: false,
      error: 'provider_priority must be an array of provider IDs.',
    });
  }

  const updated = providerManager.updatePreferences({
    preferred_audio_language: body.preferred_audio_language,
    preferred_subtitle_language: body.preferred_subtitle_language,
    subtitles_enabled: body.subtitles_enabled,
    auto_fallback: body.auto_fallback,
    provider_priority: body.provider_priority as ProviderId[] | undefined,
  });

  res.json({
    success: true,
    preferences: updated,
  });
});

// 4. Health & availability status for all providers
router.get('/status', async (req: Request, res: Response) => {
  const force = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const statuses = await providerManager.checkAllStatus({ force });
    const reachableCount = statuses.filter((s) => s.reachable).length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      summary: {
        total: statuses.length,
        reachable: reachableCount,
        direct_providers: statuses.filter((s) => s.provider_type === 'direct').length,
        embed_providers: statuses.filter((s) => s.provider_type === 'embed').length,
      },
      providers: statuses,
      checked_at: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Status check failed';
    logProviderEvent('error', 'status_check_failed', { error: msg });
    res.status(500).json({ success: false, error: msg });
  }
});

// 5. Movie source discovery across all enabled providers
router.get('/movie/:tmdb_id', async (req: Request, res: Response) => {
  const tmdbId = parsePositiveInt(req.params.tmdb_id);
  if (!tmdbId) {
    return res.status(400).json({
      success: false,
      error: 'Valid positive numeric tmdb_id is required.',
    });
  }

  const startAt = req.query.startAt ? Number(req.query.startAt) : undefined;
  const preferredAudio =
    typeof req.query.lang === 'string' ? (req.query.lang as PreferredAudioLanguage) : undefined;
  const title = typeof req.query.title === 'string' ? req.query.title.slice(0, 140) : undefined;
  const imdbId = parseImdbId(req.query.imdbId);
  const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

  try {
    const resolved = await providerManager.resolveSources({
      contentType: 'movie',
      tmdbId,
      bypassCache,
      context: {
        title,
        imdbId,
        preferredAudio,
        startAt: Number.isFinite(startAt) && (startAt ?? 0) > 5 ? startAt : undefined,
      },
    });
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.json(resolved);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Movie source lookup failed';
    logProviderEvent('error', 'movie_lookup_error', { tmdb_id: tmdbId, error: msg });
    res.status(500).json({ success: false, error: msg });
  }
});

// 6. TV episode source discovery across all enabled providers
router.get('/tv/:tmdb_id/:season/:episode', async (req: Request, res: Response) => {
  const tmdbId = parsePositiveInt(req.params.tmdb_id);
  const season = parsePositiveInt(req.params.season);
  const episode = parsePositiveInt(req.params.episode);

  if (!tmdbId || !season || !episode) {
    return res.status(400).json({
      success: false,
      error: 'Valid positive numeric tmdb_id, season, and episode are required.',
    });
  }

  const startAt = req.query.startAt ? Number(req.query.startAt) : undefined;
  const anilistId = req.query.anilistId ? parsePositiveInt(req.query.anilistId) ?? undefined : undefined;
  const preferredAudio =
    typeof req.query.lang === 'string' ? (req.query.lang as PreferredAudioLanguage) : undefined;
  const title = typeof req.query.title === 'string' ? req.query.title.slice(0, 140) : undefined;
  const imdbId = parseImdbId(req.query.imdbId);
  const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

  try {
    const resolved = await providerManager.resolveSources({
      contentType: 'tv',
      tmdbId,
      season,
      episode,
      bypassCache,
      context: {
        title,
        imdbId,
        anilistId,
        preferredAudio,
        startAt: Number.isFinite(startAt) && (startAt ?? 0) > 5 ? startAt : undefined,
      },
    });
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.json(resolved);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'TV source lookup failed';
    logProviderEvent('error', 'tv_lookup_error', {
      tmdb_id: tmdbId,
      season,
      episode,
      error: msg,
    });
    res.status(500).json({ success: false, error: msg });
  }
});

// 7. Single provider status check (must come after fixed path segments)
router.get('/:provider/status', async (req: Request, res: Response) => {
  const providerId = String(req.params.provider || '').trim().toLowerCase();
  const force = req.query.refresh === '1' || req.query.refresh === 'true';

  const status = await providerManager.checkSingleStatus(providerId, { force });
  if (!status) {
    return res.status(404).json({
      success: false,
      error: `Unknown provider "${providerId}".`,
      available_providers: providerManager.getProviderIds(),
    });
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success: true,
    provider: status,
  });
});

export default router;
