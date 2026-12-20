import type { BrowserPrincipal, BrowserProvider, BrowserProviderId, BrowserProviderRegistry } from './provider-contract.js';

export class StaticBrowserProviderRegistry implements BrowserProviderRegistry {
  private readonly providers = new Map<BrowserProviderId, BrowserProvider>();
  constructor(providers: BrowserProvider[]) { for (const provider of providers) this.providers.set(provider.id, provider); }
  get(id: BrowserProviderId): BrowserProvider | undefined { return this.providers.get(id); }
  async available(principal: BrowserPrincipal): Promise<BrowserProviderId[]> {
    const ids: BrowserProviderId[] = [];
    for (const [id, provider] of this.providers) {
      try { await provider.capabilities(principal); ids.push(id); } catch { /* unavailable */ }
    }
    return ids;
  }
}
