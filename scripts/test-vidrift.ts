import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import app from '../src/server/app';
import {
  VIDRIFT_ORIGIN,
  buildVidRiftEmbedUrl,
  isTrustedVidRiftOrigin,
  parseVidRiftProgressMessage,
} from '../src/services/vidrift';
import type { Episode, MediaItem } from '../src/types';

function makeMedia(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: 'tmdb-movie-550',
    title: 'Fight Club',
    type: 'movie',
    synopsis: 'Test synopsis',
    posterUrl: '',
    backdropUrl: '',
    rating: 8.4,
    voteCount: '28K',
    releaseYear: 1999,
    ageRating: 'R',
    quality: '4K Ultra HD',
    audio: 'Dolby Atmos',
    genres: ['Drama'],
    platform: 'Netflix',
    industry: 'Hollywood',
    language: 'English',
    cast: [],
    tmdbId: 550,
    ...overrides,
  };
}

function makeEpisode(seasonNumber: number, episodeNumber: number): Episode {
  return {
    id: `ep-${seasonNumber}-${episodeNumber}`,
    seasonNumber,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    runtime: '48m',
    synopsis: 'Episode synopsis',
    thumbnail: '',
  };
}

async function runTests() {
  // 1. Unit tests for VidRift URL generation
  const movieUrl = buildVidRiftEmbedUrl(makeMedia({ tmdbId: 550 }), undefined, {
    autoPlay: true,
    autonext: false,
    startAt: 120,
  });
  assert.ok(movieUrl, 'Movie embed URL should be generated');
  assert.ok(
    movieUrl.startsWith(`${VIDRIFT_ORIGIN}/embed/movie/550`),
    `Expected movie embed URL, got: ${movieUrl}`
  );
  assert.equal(new URL(movieUrl).searchParams.get('progress'), '120');
  assert.equal(new URL(movieUrl).searchParams.get('autonext'), '0');

  const tvUrl = buildVidRiftEmbedUrl(
    makeMedia({ id: 'tmdb-tv-1396', title: 'Breaking Bad', type: 'series', tmdbId: 1396 }),
    makeEpisode(1, 2)
  );
  assert.ok(tvUrl, 'TV embed URL should be generated');
  assert.ok(
    tvUrl.startsWith(`${VIDRIFT_ORIGIN}/embed/tv/1396/1/2`),
    `Expected TV embed URL, got: ${tvUrl}`
  );

  const animeUrl = buildVidRiftEmbedUrl(
    makeMedia({ id: 'anime-1535', title: 'Death Note', type: 'anime', tmdbId: undefined, anilistId: 1535 }),
    makeEpisode(1, 3)
  );
  assert.ok(animeUrl, 'Anime embed URL should be generated');
  assert.ok(
    animeUrl.startsWith(`${VIDRIFT_ORIGIN}/embed/anilist/1535/3`),
    `Expected AniList embed URL, got: ${animeUrl}`
  );

  const missingIdUrl = buildVidRiftEmbedUrl(
    makeMedia({ id: 'custom-unlinked', tmdbId: undefined, anilistId: undefined })
  );
  assert.equal(missingIdUrl, null, 'Missing TMDB/AniList ID should return null');

  // 2. Origin verification tests
  assert.equal(isTrustedVidRiftOrigin('https://embed.vidrift.net'), true);
  assert.equal(isTrustedVidRiftOrigin('http://embed.vidrift.net'), false);
  assert.equal(isTrustedVidRiftOrigin('https://embed.vidrift.net.evil.com'), false);
  assert.equal(isTrustedVidRiftOrigin('https://evil.example.com'), false);

  // 3. postMessage progress parser tests
  const parsedObj = parseVidRiftProgressMessage({
    type: 'vidrift:progress',
    currentTime: 120,
    duration: 600,
    season: 1,
    episode: 2,
  });
  assert.deepEqual(parsedObj, {
    currentTime: 120,
    duration: 600,
    progressPercent: 20,
    season: 1,
    episode: 2,
  });

  const parsedStr = parseVidRiftProgressMessage(
    JSON.stringify({
      type: 'PLAYER_EVENT',
      data: { currentTime: 300, duration: 600 },
    })
  );
  assert.equal(parsedStr?.progressPercent, 50);

  assert.equal(parseVidRiftProgressMessage({ currentTime: 10, duration: 0 }), null);
  assert.equal(parseVidRiftProgressMessage('not-json'), null);

  // 4. Express API integration tests
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');
    assert.ok(String(healthJson.streamingProvider).includes('VidRift'));

    const movieAvailRes = await fetch(`${base}/api/vidrift/availability?tmdbId=550&mediaType=movie`);
    assert.equal(movieAvailRes.status, 200);
    const movieAvail = await movieAvailRes.json();
    assert.equal(movieAvail.available, true);
    assert.equal(movieAvail.provider, 'VidRift');
    assert.equal(movieAvail.embedUrl, 'https://embed.vidrift.net/embed/movie/550');

    const tvAvailRes = await fetch(`${base}/api/vidrift/availability`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tmdbId: 1396, mediaType: 'tv', season: 1, episode: 2 }),
    });
    assert.equal(tvAvailRes.status, 200);
    const tvAvail = await tvAvailRes.json();
    assert.equal(tvAvail.available, true);
    assert.equal(tvAvail.embedUrl, 'https://embed.vidrift.net/embed/tv/1396/1/2');

    const invalidRes = await fetch(`${base}/api/vidrift/availability?tmdbId=invalid`);
    assert.equal(invalidRes.status, 400);

    const removedStreamingRes = await fetch(`${base}/api/streaming/status`);
    assert.equal(removedStreamingRes.status, 404, 'Removed /api/streaming/status should return 404');

    const tmdbStatusRes = await fetch(`${base}/api/tmdb/status`);
    assert.equal(tmdbStatusRes.status, 200);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }

  console.log('ALL VIDRIFT TESTS PASSED');
}

runTests().catch((err) => {
  console.error('VIDRIFT TESTS FAILED:', err);
  process.exit(1);
});
