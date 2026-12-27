import { BaseProvider } from './base.ts';
import { logProviderEvent } from './security.ts';
import type {
  CircuitState,
  ProviderAvailabilityCheck,
  ProviderHealthStatus,
  ProviderId,
} from './types.ts';

interface ProviderHealthRecord {
  reachable: boolean;
  circuitState: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  responseTimeMs: number | null;
  lastCheckedAt: string | null;
  lastCheckedMs: number;
  lastSuccessfulCheck: string | null;
  lastError: string | null;
  botProtected: boolean;
}

const HEALTH_CACHE_TTL_MS = 60_000;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;

export class ProviderHealthRegistry {
  private readonly records = new Map<ProviderId, ProviderHealthRecord>();

  private getOrCreate(id: ProviderId): ProviderHealthRecord {
    let rec = this.records.get(id);
    if (!rec) {
      rec = {
        reachable: true,
        circuitState: 'closed',
        consecutiveFailures: 0,
        openedAt: null,
        responseTimeMs: null,
        lastCheckedAt: null,
        lastCheckedMs: 0,
        lastSuccessfulCheck: null,
        lastError: null,
        botProtected: false,
      };
      this.records.set(id, rec);
    }
    return rec;
  }

  public isCircuitOpen(id: ProviderId): boolean {
    const rec = this.getOrCreate(id);
    if (rec.circuitState !== 'open') return false;
    if (rec.openedAt && Date.now() - rec.openedAt >= CIRCUIT_COOLDOWN_MS) {
      rec.circuitState = 'half-open';
      return false;
    }
    return true;
  }

  public recordSuccess(id: ProviderId, responseTimeMs: number, botProtected = false, note?: string | null): void {
    const rec = this.getOrCreate(id);
    const nowIso = new Date().toISOString();
    rec.reachable = true;
    rec.circuitState = 'closed';
    rec.consecutiveFailures = 0;
    rec.openedAt = null;
    rec.responseTimeMs = responseTimeMs;
    rec.lastCheckedAt = nowIso;
    rec.lastCheckedMs = Date.now();
    rec.lastSuccessfulCheck = nowIso;
    rec.lastError = note || null;
    rec.botProtected = botProtected;
  }

  public recordFailure(id: ProviderId, error: string, responseTimeMs?: number | null): void {
    const rec = this.getOrCreate(id);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    rec.reachable = false;
    rec.consecutiveFailures += 1;
    rec.responseTimeMs = responseTimeMs ?? rec.responseTimeMs;
    rec.lastCheckedAt = nowIso;
    rec.lastCheckedMs = now;
    rec.lastError = error;

    if (rec.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      rec.circuitState = 'open';
      rec.openedAt = now;
      logProviderEvent('warn', 'circuit_opened', {
        provider: id,
        consecutiveFailures: rec.consecutiveFailures,
        error,
      });
    }
  }

  public async checkProvider(
    provider: BaseProvider,
    options: { force?: boolean } = {}
  ): Promise<ProviderAvailabilityCheck> {
    const rec = this.getOrCreate(provider.id);
    const now = Date.now();

    if (!options.force && rec.lastCheckedMs > 0 && now - rec.lastCheckedMs < HEALTH_CACHE_TTL_MS) {
      return {
        provider: provider.id,
        reachable: rec.reachable,
        http_status: rec.reachable ? 200 : null,
        response_time_ms: rec.responseTimeMs ?? 0,
        bot_protected: rec.botProtected,
        error: rec.lastError,
        checked_at: rec.lastCheckedAt || new Date().toISOString(),
      };
    }

    try {
      const result = await provider.checkAvailability();
      if (result.reachable) {
        this.recordSuccess(
          provider.id,
          result.response_time_ms,
          Boolean(result.bot_protected),
          result.error
        );
      } else {
        this.recordFailure(
          provider.id,
          result.error || 'Provider unreachable',
          result.response_time_ms
        );
      }
      return result;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Health check error';
      this.recordFailure(provider.id, msg, null);
      return {
        provider: provider.id,
        reachable: false,
        http_status: null,
        response_time_ms: 0,
        error: msg,
        checked_at: new Date().toISOString(),
      };
    }
  }

  public getStatusSnapshot(
    provider: BaseProvider,
    priority: number,
    enabled: boolean
  ): ProviderHealthStatus {
    const rec = this.getOrCreate(provider.id);
    const open = this.isCircuitOpen(provider.id);
    const capabilities = provider.getCapabilities();

    let connectionStatus: ProviderHealthStatus['connection_status'] = 'reachable';
    if (open) {
      connectionStatus = 'circuit-open';
    } else if (!rec.reachable) {
      connectionStatus = 'unreachable';
    } else if (rec.botProtected || rec.lastError) {
      connectionStatus = 'degraded';
    }

    return {
      provider: provider.id,
      name: provider.name,
      provider_type: provider.providerType,
      playback_modes: capabilities.playback_modes,
      enabled,
      priority,
      reachable: rec.reachable && !open,
      connection_status: connectionStatus,
      circuit_state: rec.circuitState,
      consecutive_failures: rec.consecutiveFailures,
      response_time_ms: rec.responseTimeMs,
      last_checked_at: rec.lastCheckedAt,
      last_successful_check: rec.lastSuccessfulCheck,
      last_error: rec.lastError,
      capabilities,
    };
  }
}
