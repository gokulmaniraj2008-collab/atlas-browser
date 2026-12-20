export type BrowserProviderId = 'local' | 'cloud';
export interface BrowserPrincipal { userId: string; requestId: string; }
export interface ProviderCapabilities {
  tabs: boolean; screenshots: boolean; pageInspection: boolean;
  accessibilitySnapshot: boolean; uploads: boolean; downloads: boolean;
  persistentProfile: boolean; remoteExecution: boolean; maxUploadBytes: number;
}
export interface ProviderSession { sessionId: string; provider: BrowserProviderId; createdAt: string; expiresAt: string | null; }
export interface ProviderTab { tabId: string; url: string; title: string; active: boolean; loading: boolean; }
export interface ProviderObservation { url: string; title: string; textExcerpt: string; observedAt: string; accessibilitySnapshot?: unknown; }
export interface ProviderAction { name: string; args: Record<string, unknown>; approval?: { approved: true; approvalId: string }; }
export interface ProviderActionResult<T = unknown> {
  ok: boolean; verified: boolean; result?: T;
  error?: { code: string; message: string; retryable: boolean };
}
export interface BrowserProvider {
  readonly id: BrowserProviderId;
  capabilities(principal: BrowserPrincipal): Promise<ProviderCapabilities>;
  createSession(principal: BrowserPrincipal, options?: { startUrl?: string }): Promise<ProviderActionResult<ProviderSession>>;
  closeSession(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ closed: boolean }>>;
  listTabs(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ tabs: ProviderTab[]; activeTabId: string | null }>>;
  navigate(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, url: string): Promise<ProviderActionResult<{ url: string; title: string }>>;
  observe(principal: BrowserPrincipal, sessionId: string, tabId?: string): Promise<ProviderActionResult<ProviderObservation>>;
  execute(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, action: ProviderAction): Promise<ProviderActionResult>;
}
export interface BrowserProviderRegistry {
  get(id: BrowserProviderId): BrowserProvider | undefined;
  available(principal: BrowserPrincipal): Promise<BrowserProviderId[]>;
}
