import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import app from '../src/server/app';
import { BaseProvider } from '../src/server/providers/base';
import { VidRiftProvider } from '../src/server/providers/vidrift';
import { HDPlay4uProvider } from '../src/server/providers/hdplay4u';
import { ProviderManager } from '../src/server/providers/providerManager';
import { validateExternalPlaybackUrl } from '../src/server/providers/security';
import type {
  NormalizedSource,
  ProviderAvailabilityCheck,
  ProviderCapabilities,
} from '../src/server/providers/types';

class FailingHDPlay4uProvider extends BaseProvider {
  public readonly id = 'hdplay4u' as const;
  public readonly name = 'Simulated Failing HDPlay4u';
  public readonly providerType = 'embed' as const;
  public readonly allowedHosts = ['hdplay4u.net'] as const;

  public getCapabilities(): ProviderCapabilities {
    return new HDPlay4uProvider().getCapabilities();
  }
  public async checkAvailability(): Promise<ProviderAvailabilityCheck> {
    throw new Error('Simulated timeout');
  }
  public async getMovieSources(): Promise<NormalizedSource> {
    throw new Error('Simulated upstream failure');
  }
  public async getTvSources(): Promise<NormalizedSource> {
    throw new Error('Simulated upstream failure');
  }
}

async function runTests() {
  // 1. Security & SSRF URL Validation Tests
  assert.equal(
    validateExternalPlaybackUrl('https://embed.vidrift.net/embed/movie/550', ['embed.vidrift.net']).valid,
    true
  );
  assert.equal(
    validateExternalPlaybackUrl('https://hdplay4u.net/tt0137523', ['hdplay4u.net']).valid,
    true
  );
  assert.equal(validateExternalPlaybackUrl('http://hdplay4u.net/tt0137523').valid, false);
  assert.equal(validateExternalPlaybackUrl('javascript:alert(1)').valid, false);
  assert.equal(validateExternalPlaybackUrl('https://127.0.0.1/embed/movie/550').valid, false);
  assert.equal(validateExternalPlaybackUrl('https://localhost/embed/movie/550').valid, false);
  assert.equal(validateExternalPlaybackUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(
    validateExternalPlaybackUrl('https://evil.example.com/tt0137523', ['hdplay4u.net']).valid,
    false
  );

  // 2. VidRift Provider Unit Tests
  const vidrift = new VidRiftProvider();
  const movie = await vidrift.getMovieSources(550);
  assert.equal(movie.provider, 'vidrift');
  assert.equal(movie.provider_type, 'embed');
  assert.equal(movie.playback_mode, 'iframe');
  assert.equal(movie.playback_url, null);
  assert.ok(movie.embed_url?.startsWith('https://embed.vidrift.net/embed/movie/550'));
  assert.equal(movie.available, true);

  const tv = await vidrift.getTvSources(1396, 1, 2);
  assert.equal(tv.content_type, 'tv');
  assert.equal(tv.season, 1);
  assert.equal(tv.episode, 2);
  assert.equal(tv.playback_url, null);
  assert.ok(tv.embed_url?.startsWith('https://embed.vidrift.net/embed/tv/1396/1/2'));

  // 3. HDPlay4u Provider Unit Tests
  const hdplay4u = new HDPlay4uProvider();
  const hdMovie = await hdplay4u.getMovieSources(550, { imdbId: 'tt0137523' });
  assert.equal(hdMovie.provider, 'hdplay4u');
  assert.equal(hdMovie.provider_type, 'embed');
  assert.equal(hdMovie.playback_mode, 'iframe');
  assert.equal(hdMovie.playback_url, null);
  assert.equal(hdMovie.embed_url, 'https://hdplay4u.net/tt0137523');
  assert.equal(hdMovie.available, true);

  const hdTv = await hdplay4u.getTvSources(1396, 1, 1, { imdbId: 'tt0903747' });
  assert.equal(hdTv.provider, 'hdplay4u');
  assert.equal(hdTv.provider_type, 'embed');
  assert.equal(hdTv.playback_url, null);
  assert.equal(hdTv.embed_url, 'https://hdplay4u.net/series/tt0903747/s-01/ep-01');
  assert.equal(hdTv.available, true);

  const hdMissing = await hdplay4u.getMovieSources(999999999, { imdbId: 'tt0000001' });
  assert.equal(hdMissing.available, false);

  // 4. Circuit Breaker & Fallback Test (HDPlay4u failing -> falls back to VidRift)
  const fallbackMgr = new ProviderManager([new FailingHDPlay4uProvider(), new VidRiftProvider()]);
  for (let i = 0; i < 3; i++) {
    const res = await fallbackMgr.resolveSources({
      contentType: 'movie',
      tmdbId: 550,
      bypassCache: true,
      context: { imdbId: 'tt0137523' },
    });
    assert.equal(res.recommended_provider, 'vidrift', 'Should fall back to VidRift when HDPlay4u fails');
    assert.equal(res.sources.length, 1);
  }
  assert.equal(
    fallbackMgr.getHealthRegistry().isCircuitOpen('hdplay4u'),
    true,
    'Circuit breaker should open after 3 consecutive failures'
  );

  // 5. Full Express HTTP API Tests
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // GET /api/providers -> HDPlay4u primary, VidRift secondary
    const listRes = await fetch(`${base}/api/providers`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.deepEqual(
      listJson.providers.map((p: { provider: string }) => p.provider),
      ['hdplay4u', 'vidrift']
    );

    // GET /api/providers/movie/550?imdbId=tt0137523 -> HDPlay4u first, VidRift second
    const embedMovieRes = await fetch(`${base}/api/providers/movie/550?imdbId=tt0137523`);
    assert.equal(embedMovieRes.status, 200);
    const embedMovieJson = await embedMovieRes.json();
    assert.equal(embedMovieJson.recommended_provider, 'hdplay4u');
    assert.equal(embedMovieJson.sources.length, 2);
    assert.equal(embedMovieJson.sources[0].provider, 'hdplay4u');
    assert.equal(embedMovieJson.sources[0].embed_url, 'https://hdplay4u.net/tt0137523');
    assert.equal(embedMovieJson.sources[1].provider, 'vidrift');

    // GET /api/providers/tv/1396/1/1?imdbId=tt0903747 -> HDPlay4u first, VidRift second
    const tvEmbedRes = await fetch(`${base}/api/providers/tv/1396/1/1?imdbId=tt0903747`);
    assert.equal(tvEmbedRes.status, 200);
    const tvEmbedJson = await tvEmbedRes.json();
    assert.equal(tvEmbedJson.recommended_provider, 'hdplay4u');
    assert.equal(tvEmbedJson.sources.length, 2);
    assert.equal(tvEmbedJson.sources[0].provider, 'hdplay4u');
    assert.equal(
      tvEmbedJson.sources[0].embed_url,
      'https://hdplay4u.net/series/tt0903747/s-01/ep-01'
    );
    assert.equal(tvEmbedJson.sources[1].provider, 'vidrift');

    // GET /api/providers/status
    const statusRes = await fetch(`${base}/api/providers/status?refresh=1`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.deepEqual(
      statusJson.providers.map((p: { provider: string }) => p.provider),
      ['hdplay4u', 'vidrift']
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }

  console.log('ALL HDPLAY4U-PRIMARY + VIDRIFT-SECONDARY TESTS PASSED');
}

runTests().catch((err) => {
  console.error('PROVIDER TESTS FAILED:', err);
  process.exit(1);
});
