import type { Request, Response, NextFunction } from 'express';

const PRIVATE_HOSTNAME_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^0\.0\.0\.0$/,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
  /^::1$/,
  /^\[::1\]$/,
  /^fe80:/i,
  /^\[fe80:/i,
  /^fc00:/i,
  /^fd[0-9a-f]{2}:/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
];

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  origin: string | null;
  reason?: string;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (PRIVATE_HOSTNAME_PATTERNS.some((pattern) => pattern.test(clean))) {
    return true;
  }
  // Block pure decimal/octal/hex encoded IP literals that could obfuscate loopback
  if (/^\d+$/.test(clean) || /^0x[0-9a-f]+$/i.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Validates external playback and embed URLs:
 * - Enforces HTTPS protocol only
 * - Rejects embedded credentials (user:pass@host)
 * - Blocks loopback, private-network, and link-local destinations (SSRF defense)
 * - Enforces optional strict hostname allowlist
 */
export function validateExternalPlaybackUrl(
  rawUrl: string,
  allowedHosts?: readonly string[]
): UrlValidationResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, normalizedUrl: null, origin: null, reason: 'URL is empty' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, normalizedUrl: null, origin: null, reason: 'Malformed URL' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: `Unsupported scheme "${parsed.protocol}" (HTTPS required)`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: 'Embedded credentials in URL are not permitted',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(hostname)) {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: 'Private network and loopback destinations are blocked',
    };
  }

  if (allowedHosts && allowedHosts.length > 0) {
    const normalizedAllowed = allowedHosts.map((h) => h.toLowerCase());
    if (!normalizedAllowed.includes(hostname)) {
      return {
        valid: false,
        normalizedUrl: null,
        origin: null,
        reason: `Host "${hostname}" is not in provider allowlist`,
      };
    }
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
  };
}

export interface SafeFetchResult {
  ok: boolean;
  status: number | null;
  responseTimeMs: number;
  finalUrl: string | null;
  error?: string;
}

/**
 * Performs a bounded HTTPS fetch with per-request timeout, retry cap, and host validation.
 */
export async function safeProbeUrl(
  rawUrl: string,
  allowedHosts: readonly string[],
  options: { timeoutMs?: number; retries?: number; method?: 'GET' | 'HEAD' } = {}
): Promise<SafeFetchResult> {
  const validation = validateExternalPlaybackUrl(rawUrl, allowedHosts);
  if (!validation.valid || !validation.normalizedUrl) {
    return {
      ok: false,
      status: null,
      responseTimeMs: 0,
      finalUrl: null,
      error: validation.reason || 'Blocked URL',
    };
  }

  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 4500, 500), 10000);
  const retries = Math.min(Math.max(options.retries ?? 1, 0), 2);
  const method = options.method ?? 'GET';

  let lastError = 'Probe failed';
  let lastStatus: number | null = null;
  let lastDuration = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(validation.normalizedUrl, {
        method,
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      clearTimeout(timer);

      lastDuration = Date.now() - startedAt;
      lastStatus = res.status;

      // Consume/cancel body promptly to avoid socket leaks
      try {
        await res.body?.cancel();
      } catch {
        // ignore cancel errors
      }

      // Treat 2xx and 3xx redirects on allowlisted hosts as reachable
      if (res.status >= 200 && res.status < 400) {
        return {
          ok: true,
          status: res.status,
          responseTimeMs: lastDuration,
          finalUrl: res.headers.get('location') || validation.normalizedUrl,
        };
      }

      lastError = `HTTP ${res.status}`;
      // Do not retry deterministic 4xx statuses (e.g. 403 bot protection or 404)
      if (res.status >= 400 && res.status < 500) {
        break;
      }
    } catch (err: unknown) {
      clearTimeout(timer);
      lastDuration = Date.now() - startedAt;
      if (err instanceof Error && err.name === 'AbortError') {
        lastError = `Request timed out after ${timeoutMs}ms`;
      } else {
        lastError = err instanceof Error ? err.message : 'Network error';
      }
    }
  }

  return {
    ok: false,
    status: lastStatus,
    responseTimeMs: lastDuration,
    finalUrl: null,
    error: lastError,
  };
}

/**
 * Simple in-memory sliding-window rate limiter for /api/providers/* routes.
 */
export function createProviderRateLimiter(config: {
  windowMs: number;
  maxRequests: number;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const forwarded = req.headers['x-forwarded-for'];
    const rawIp =
      (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';
    const key = String(rawIp).trim();

    const entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + config.windowMs });
      // Bound map growth under high unique-IP traffic
      if (buckets.size > 5000) {
        for (const [k, v] of buckets.entries()) {
          if (now >= v.resetAt) buckets.delete(k);
        }
      }
      return next();
    }

    if (entry.count >= config.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        success: false,
        error: 'Rate limit exceeded for provider endpoints. Please try again shortly.',
        retry_after_seconds: retryAfterSec,
      });
    }

    entry.count += 1;
    return next();
  };
}

/**
 * Structured JSON logger for provider operations. Never logs secrets or API keys.
 */
export function logProviderEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta: Record<string, unknown> = {}
): void {
  const record = {
    ts: new Date().toISOString(),
    scope: 'crator.providers',
    level,
    event,
    ...meta,
  };
  if (level === 'error') {
    console.error(JSON.stringify(record));
  } else if (level === 'warn') {
    console.warn(JSON.stringify(record));
  } else {
    console.log(JSON.stringify(record));
  }
}
