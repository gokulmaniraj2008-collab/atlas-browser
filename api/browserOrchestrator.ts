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
      return result;
    } catch (error) {
      return failure('PROVIDER_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create browser session.', true);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string, providerId?: BrowserProviderId) {
    const provider = this.resolve(providerId);
    if (!provider) return failure('PROVIDER_UNAVAILABLE', 'The selected browser provider is not configured.');
    return provider.closeSession(principal, sessionId);
  }

  async execute(principal: BrowserPrincipal, sessionId: string, action: ProviderAction, providerId?: BrowserProviderId, tabId?: string) {
    const provider = this.resolve(providerId);
    if (!provider) return failure('PROVIDER_UNAVAILABLE', 'The selected browser provider is not configured.');
    return provider.execute(principal, sessionId, tabId, action);
  }
}
