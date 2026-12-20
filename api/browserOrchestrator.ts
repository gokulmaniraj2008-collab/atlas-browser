import type {
  BrowserPrincipal, BrowserProvider, BrowserProviderId, BrowserProviderRegistry,
  ProviderAction, ProviderActionResult, ProviderSession,
} from './provider-contract.js';

function failure<T>(code: string, message: string, retryable = false): ProviderActionResult<T> {
  return { ok: false, verified: false, error: { code, message, retryable } };
}

/**
 * Provider orchestration boundary. Every operation requires an explicit
 * provider choice (or a documented deployment default); unavailable providers
 * fail closed and are never silently substituted.
 */
export class BrowserOrchestrator {
  constructor(
    private readonly registry: BrowserProviderRegistry,
    private readonly defaultProvider: BrowserProviderId,
  ) {}

  private readonly sessionBindings = new Map<string, { providerId: BrowserProviderId; ownerId: string }>();

  private resolveSession(principal: BrowserPrincipal, sessionId: string, requested?: BrowserProviderId): BrowserProvider | undefined {
    const binding = this.sessionBindings.get(sessionId);
    if (!binding) return this.resolve(requested);
    if (binding.ownerId !== principal.userId) return undefined;
    if (requested && requested !== binding.providerId) return undefined;
    return this.registry.get(binding.providerId);
  }

  resolve(providerId?: BrowserProviderId): BrowserProvider | undefined {
    return this.registry.get(providerId ?? this.defaultProvider);
  }

  async capabilities(principal: BrowserPrincipal, providerId?: BrowserProviderId) {
    const provider = this.resolve(providerId);
    if (!provider) return failure<never>('PROVIDER_UNAVAILABLE', 'The selected browser provider is not configured.');
    try {
      return { ok: true as const, verified: true, result: await provider.capabilities(principal) };
    } catch (error) {
      return failure<never>('PROVIDER_UNAVAILABLE', error instanceof Error ? error.message : 'Selected provider is unavailable.', true);
    }
  }

  async createSession(principal: BrowserPrincipal, options: { startUrl?: string } = {}, providerId?: BrowserProviderId): Promise<ProviderActionResult<ProviderSession>> {
    const provider = this.resolve(providerId);
    if (!provider) return failure('PROVIDER_UNAVAILABLE', 'The selected browser provider is not configured.');
    if (options.startUrl && !/^https?:\/\//i.test(options.startUrl)) return failure('INVALID_START_URL', 'Only HTTP and HTTPS start URLs are supported.');
    try {
      const capabilities = await provider.capabilities(principal);
      if (!capabilities.tabs) return failure('CAPABILITY_MISMATCH', 'The selected provider cannot manage browser tabs.');
    } catch (error) {
      return failure('PROVIDER_UNAVAILABLE', error instanceof Error ? error.message : 'Selected provider is unavailable.', true);
    }
    try {
      const result = await provider.createSession(principal, options);
      if (result.ok && result.result?.provider !== provider.id) {
        if (result.result?.sessionId) await provider.closeSession(principal, result.result.sessionId).catch(() => undefined);
        return failure('PROVIDER_MISMATCH', 'The provider returned a session for a different execution location.');
      }
      if (result.ok && result.result?.sessionId) this.sessionBindings.set(result.result.sessionId, { providerId: provider.id, ownerId: principal.userId });
      return result;
    } catch (error) {
      return failure('PROVIDER_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create browser session.', true);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string, providerId?: BrowserProviderId) {
    const provider = this.resolveSession(principal, sessionId, providerId);
    if (!provider) return failure(this.sessionBindings.has(sessionId) ? 'SESSION_PROVIDER_MISMATCH' : 'PROVIDER_UNAVAILABLE', 'The selected provider does not match this session or is not configured.');
    const result = await provider.closeSession(principal, sessionId);
    if (result.ok) this.sessionBindings.delete(sessionId);
    return result;
  }

  async execute(principal: BrowserPrincipal, sessionId: string, action: ProviderAction, providerId?: BrowserProviderId, tabId?: string) {
    const provider = this.resolveSession(principal, sessionId, providerId);
    if (!provider) return failure(this.sessionBindings.has(sessionId) ? 'SESSION_PROVIDER_MISMATCH' : 'PROVIDER_UNAVAILABLE', 'The selected provider does not match this session or is not configured.');
    return provider.execute(principal, sessionId, tabId, action);
  }
}
