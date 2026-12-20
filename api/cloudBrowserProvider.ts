import type {
  BrowserPrincipal, BrowserProvider, ProviderAction, ProviderActionResult,
  ProviderCapabilities, ProviderObservation, ProviderSession, ProviderTab,
} from './provider-contract.js';

type ManagerResponse = Record<string, any>;

/** Implement with an encrypted, durable per-user store (for example, a server-only
 * database table protected by RLS and application-level encryption). Do not use
 * browser storage or a process-local Map in serverless deployments. */
export interface CloudSessionCredentialStore {
  save(ownerId: string, sessionId: string, token: string, expiresAt: string | null): Promise<void>;
  get(ownerId: string, sessionId: string): Promise<{ token: string; expiresAt: string | null } | null>;
  delete(ownerId: string, sessionId: string): Promise<void>;
}

function failed(code: string, message: string, retryable = false): ProviderActionResult<never> {
  return { ok: false, verified: false, error: { code, message, retryable } };
}
function trusted(principal: BrowserPrincipal): void {
  if (!principal.userId.trim() || !principal.requestId.trim()) throw new Error('A verified user principal and request ID are required.');
}

/** Hosted Render/Playwright adapter. Session access tokens stay server-side in
 * memory and are never returned through the provider-neutral interface. */
export class CloudBrowserProvider implements BrowserProvider {
  readonly id = 'cloud' as const;
  constructor(private readonly credentialStore: CloudSessionCredentialStore) {}

  async capabilities(principal: BrowserPrincipal): Promise<ProviderCapabilities> {
    trusted(principal);
    return {
      tabs: true, screenshots: true, pageInspection: true,
      accessibilitySnapshot: false, uploads: true, downloads: true,
      persistentProfile: false, remoteExecution: true, maxUploadBytes: 3 * 1024 * 1024,
    };
  }

  private config(): { base: URL; token: string } {
    const raw = process.env.SESSION_MANAGER_URL;
    const token = process.env.SESSION_MANAGER_TOKEN;
    if (!raw || !token) throw new Error('Cloud browser is not configured: SESSION_MANAGER_URL and SESSION_MANAGER_TOKEN are required.');
    const base = new URL(raw);
    if (base.protocol !== 'https:') throw new Error('SESSION_MANAGER_URL must use HTTPS.');
    return { base, token };
  }

  private async request(principal: BrowserPrincipal, path: string, method: 'POST' | 'DELETE', body: Record<string, unknown>): Promise<ManagerResponse> {
    trusted(principal);
    const { base, token } = this.config();
    const response = await fetch(new URL(path, base), {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'x-atlas-owner': principal.userId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const data = await response.json().catch(() => ({})) as ManagerResponse;
    if (!response.ok) {
      const error = new Error(String(data.error || 'Cloud browser request failed with HTTP ' + response.status)) as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = String(data.code || 'CLOUD_BROWSER_ERROR');
      throw error;
    }
    return data;
  }

  private async credential(principal: BrowserPrincipal, sessionId: string): Promise<{ token: string; expiresAt: string | null }> {
    const value = await this.credentialStore.get(principal.userId, sessionId);
    if (!value) throw new Error('Cloud session is unavailable to this user; create a new session.');
    if (value.expiresAt && Date.parse(value.expiresAt) <= Date.now()) {
      await this.credentialStore.delete(principal.userId, sessionId);
      throw new Error('Cloud session has expired; create a new session.');
    }
    return value;
  }

  private async action(principal: BrowserPrincipal, sessionId: string, name: string, payload: Record<string, unknown> = {}): Promise<ManagerResponse> {
    const credential = await this.credential(principal, sessionId);
    const data = await this.request(principal, '/v1/sessions/' + encodeURIComponent(sessionId) + '/actions', 'POST', {
      sessionToken: credential.token, action: name, payload,
    });
    // Render extends the session TTL on activity. Mirror that expiry in the
    // durable credential row so an active browser does not expire locally early.
    if (typeof data.expiresAt === 'string') {
      await this.credentialStore.save(principal.userId, sessionId, credential.token, data.expiresAt);
    }
    return data;
  }

  async createSession(principal: BrowserPrincipal, options?: { startUrl?: string }): Promise<ProviderActionResult<ProviderSession>> {
    try {
      const data = await this.request(principal, '/v1/sessions', 'POST', options?.startUrl ? { url: options.startUrl } : {});
      if (!data.sessionId || !data.sessionToken) return failed('INVALID_MANAGER_RESPONSE', 'Cloud session manager did not return session credentials.');
      const expiresAt = typeof data.expiresAt === 'string' ? data.expiresAt : null;
      try {
        await this.credentialStore.save(principal.userId, String(data.sessionId), String(data.sessionToken), expiresAt);
      } catch (storageError) {
        // Do not leave an unmanageable browser session alive if its access
        // credential could not be persisted durably.
        await this.request(principal, '/v1/sessions/' + encodeURIComponent(String(data.sessionId)), 'DELETE', {
          sessionToken: String(data.sessionToken),
        }).catch(() => undefined);
        throw storageError;
      }
      return { ok: true, verified: true, result: {
        sessionId: String(data.sessionId), provider: 'cloud',
        createdAt: new Date().toISOString(), expiresAt,
      } };
    } catch (error) {
      const status = (error as { status?: number }).status;
      return failed((error as { code?: string }).code || 'CLOUD_SESSION_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create cloud session.', status === 429 || !status || status >= 500);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ closed: boolean }>> {
    try {
      const credential = await this.credential(principal, sessionId);
      await this.request(principal, '/v1/sessions/' + encodeURIComponent(sessionId), 'DELETE', { sessionToken: credential.token });
      await this.credentialStore.delete(principal.userId, sessionId);
      return { ok: true, verified: true, result: { closed: true } };
    } catch (error) {
      return failed('CLOUD_SESSION_CLOSE_FAILED', error instanceof Error ? error.message : 'Could not close cloud session.', true);
    }
  }

  async listTabs(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ tabs: ProviderTab[]; activeTabId: string | null }>> {
    try {
      const data = await this.action(principal, sessionId, 'state');
      const tabs = Array.isArray(data.tabs) ? data.tabs.map((tab: ManagerResponse) => ({
        tabId: String(tab.tabId), url: String(tab.url || ''), title: String(tab.title || ''),
        active: tab.active === true, loading: false,
      })) : [];
      return { ok: true, verified: true, result: { tabs, activeTabId: typeof data.activeTabId === 'string' ? data.activeTabId : null } };
    } catch (error) {
      return failed('CLOUD_TABS_FAILED', error instanceof Error ? error.message : 'Could not list cloud tabs.', true);
    }
  }

  async navigate(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, url: string): Promise<ProviderActionResult<{ url: string; title: string }>> {
    try {
      if (tabId) await this.action(principal, sessionId, 'switchTab', { tabId });
      const data = await this.action(principal, sessionId, 'navigate', { url });
      return { ok: true, verified: data.actionStatus === 'ok', result: { url: String(data.currentUrl || url), title: String(data.title || '') } };
    } catch (error) {
      return failed('CLOUD_NAVIGATION_FAILED', error instanceof Error ? error.message : 'Cloud navigation failed.', true);
    }
  }

  async observe(principal: BrowserPrincipal, sessionId: string, tabId?: string): Promise<ProviderActionResult<ProviderObservation>> {
    try {
      if (tabId) await this.action(principal, sessionId, 'switchTab', { tabId });
      const data = await this.action(principal, sessionId, 'state');
      return { ok: true, verified: data.actionStatus === 'ok', result: {
        url: String(data.currentUrl || ''), title: String(data.title || ''),
        textExcerpt: String(data.pageText || '').slice(0, 12_000),
        observedAt: new Date().toISOString(),
      } };
    } catch (error) {
      return failed('CLOUD_OBSERVATION_FAILED', error instanceof Error ? error.message : 'Cloud observation failed.', true);
    }
  }

  async execute(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, action: ProviderAction): Promise<ProviderActionResult> {
    const allowed = new Set(['back', 'forward', 'reload', 'state', 'screenshot', 'click', 'clickAt', 'keyboardType', 'type', 'fill', 'wait', 'select', 'upload', 'download', 'setViewport', 'press', 'hover', 'extract', 'scroll', 'newTab', 'switchTab', 'closeTab', 'youtubePlay']);
    if (!allowed.has(action.name)) return failed('UNSUPPORTED_ACTION', 'The cloud provider does not implement action: ' + action.name);
    // Do not translate caller-controlled booleans into authorization. Until the
    // signed, one-time approval flow is available end-to-end, sensitive actions
    // remain fail-closed in the session manager.
    const args = { ...action.args };
    delete args.confirmedSensitiveAction;
    delete args.approvalToken;
    try {
      if (tabId && action.name !== 'switchTab') await this.action(principal, sessionId, 'switchTab', { tabId });
      const data = await this.action(principal, sessionId, action.name, args);
      return { ok: true, verified: data.actionStatus === 'ok', result: data };
    } catch (error) {
      const status = (error as { status?: number }).status;
      return failed((error as { code?: string }).code || 'CLOUD_ACTION_FAILED', error instanceof Error ? error.message : 'Cloud browser action failed.', status === 429 || !status || status >= 500);
    }
  }
}
