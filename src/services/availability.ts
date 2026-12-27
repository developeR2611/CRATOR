import { MediaItem } from '../types';

export interface AvailabilityResult {
  isAvailable: boolean;
  confidence: 'confirmed' | 'probable' | 'unreleased' | 'unavailable';
  reason: string;
  checkedAt: number;
}

const STORAGE_KEY = 'crator_vidrift_availability_cache';

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isFutureIsoDate(dateStr?: string | null): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const normalized = dateStr.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false;
  return normalized > getTodayIsoDate();
}

export function formatReleaseDate(dateStr?: string, fallbackYear?: number): string {
  if (dateStr) {
    const clean = dateStr.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      const [y, m, d] = clean.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });
    }
  }
  return fallbackYear ? String(fallbackYear) : 'TBA';
}

export function isMediaUnreleased(item: Partial<MediaItem> | null | undefined): boolean {
  if (!item) return false;

  if (item.releaseDate && isFutureIsoDate(item.releaseDate)) {
    return true;
  }

  const currentYear = new Date().getFullYear();
  if (!item.releaseDate && item.releaseYear && item.releaseYear > currentYear) {
    return true;
  }

  if (item.tmdbStatus) {
    const st = item.tmdbStatus.trim().toLowerCase();
    if (st === 'rumored' || st === 'planned' || st === 'in production' || st === 'post production') {
      return true;
    }
    if (st === 'pilot' && (!item.totalSeasons || item.totalSeasons < 1)) {
      return true;
    }
  }

  if ((item.type === 'series' || item.type === 'anime') && item.totalSeasons !== undefined && item.totalSeasons < 1) {
    return true;
  }

  return false;
}

class AvailabilityService {
  private cache: Map<string, AvailabilityResult> = new Map();

  constructor() {
    this.loadCache();
  }

  private loadCache() {
    if (typeof window === 'undefined') return;
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        Object.entries(parsed).forEach(([key, val]) => {
          this.cache.set(key, val as AvailabilityResult);
        });
      }
    } catch (e) {
      console.warn('[Availability] Failed to load local cache', e);
    }
  }

  private persistCache() {
    if (typeof window === 'undefined') return;
    try {
      const obj: Record<string, AvailabilityResult> = {};
      this.cache.forEach((val, key) => {
        obj[key] = val;
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch (e) {
      console.warn('[Availability] Failed to persist cache', e);
    }
  }

  private getCacheKey(item: MediaItem): string {
    const numericId = this.getNumericTmdbId(item);
    return `${item.type}:${numericId || item.id}`;
  }

  public getNumericTmdbId(item: MediaItem): number | null {
    if (typeof item.tmdbId === 'number' && !isNaN(item.tmdbId) && item.tmdbId > 0) {
      return item.tmdbId;
    }
    if (typeof item.tmdbId === 'string') {
      const parsed = parseInt(item.tmdbId.replace(/\D/g, ''), 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    const cleanFromId = parseInt(item.id.replace(/^tmdb-(movie|tv|series)-/, '').replace(/\D/g, ''), 10);
    if (!isNaN(cleanFromId) && cleanFromId > 0) return cleanFromId;
    return null;
  }

  /**
   * Check VidRift playback availability for a TMDB title.
   */
  public checkAvailability(item: MediaItem): AvailabilityResult {
    const key = this.getCacheKey(item);
    const now = Date.now();

    if (isMediaUnreleased(item)) {
      const label = formatReleaseDate(item.releaseDate, item.releaseYear);
      return {
        isAvailable: false,
        confidence: 'unreleased',
        reason: `Releases ${label}. Not out yet.`,
        checkedAt: now,
      };
    }

    const cached = this.cache.get(key);
    if (cached && now - cached.checkedAt < 6 * 60 * 60 * 1000) {
      return cached;
    }

    const numericId = this.getNumericTmdbId(item);

    const currentYear = new Date().getFullYear();
    if (item.releaseYear > currentYear) {
      const res: AvailabilityResult = {
        isAvailable: false,
        confidence: 'unreleased',
        reason: `Release scheduled for ${item.releaseYear}. Not out yet.`,
        checkedAt: now,
      };
      this.cache.set(key, res);
      this.persistCache();
      return res;
    }

    if (item.type === 'series' || item.type === 'anime') {
      if (item.totalSeasons !== undefined && item.totalSeasons < 1) {
        const res: AvailabilityResult = {
          isAvailable: false,
          confidence: 'unreleased',
          reason: 'No aired episodes found yet.',
          checkedAt: now,
        };
        this.cache.set(key, res);
        this.persistCache();
        return res;
      }
    }

    const hasValidMetadata = Boolean(numericId && numericId > 0 && item.posterUrl);
    const res: AvailabilityResult = {
      isAvailable: hasValidMetadata,
      confidence: hasValidMetadata ? 'confirmed' : 'unavailable',
      reason: hasValidMetadata
        ? 'Available on VidRift'
        : 'Missing TMDB identifier for VidRift playback',
      checkedAt: now,
    };

    this.cache.set(key, res);
    this.persistCache();
    return res;
  }

  public markVerifiedAvailable(item: MediaItem) {
    const key = this.getCacheKey(item);
    const res: AvailabilityResult = {
      isAvailable: true,
      confidence: 'confirmed',
      reason: 'Verified VidRift playback',
      checkedAt: Date.now(),
    };
    this.cache.set(key, res);
    this.persistCache();
  }

  public markUnavailable(item: MediaItem, reason: string = 'Stream currently unavailable') {
    const key = this.getCacheKey(item);
    const res: AvailabilityResult = {
      isAvailable: false,
      confidence: 'unavailable',
      reason,
      checkedAt: Date.now(),
    };
    this.cache.set(key, res);
    this.persistCache();
  }

  public filterPlayableTitles(items: MediaItem[]): MediaItem[] {
    return items.filter((item) => {
      const check = this.checkAvailability(item);
      return check.isAvailable;
    });
  }
}

export const availabilityService = new AvailabilityService();
