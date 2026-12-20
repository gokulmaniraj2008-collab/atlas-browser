import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserOrchestrator } from '../api/browserOrchestrator.js';
import { StaticBrowserProviderRegistry } from '../api/providerRegistry.js';
import type { BrowserPrincipal, BrowserProvider, ProviderCapabilities } from '../api/provider-contract.js';

const principal: BrowserPrincipal = { userId: 'user-1', requestId: 'req-1' };
function provider(id: 'local' | 'cloud', fail = false): BrowserProvider {
  const caps: ProviderCapabilities = { tabs:true,screenshots:true,pageInspection:true,accessibilitySnapshot:false,uploads:false,downloads:false,persistentProfile:false,remoteExecution:id==='cloud',maxUploadBytes:0 };
  return {
    id,
    async capabilities() { if(fail) throw new Error('offline'); return caps; },
    async createSession() { return {ok:true,verified:true,result:{sessionId:'session-' + id,provider:id,createdAt:new Date(0).toISOString(),expiresAt:null}}; },
    async closeSession() { return {ok:true,verified:true,result:{closed:true}}; },
    async listTabs() { return {ok:true,verified:true,result:{tabs:[],activeTabId:null}}; },
    async navigate() { return {ok:true,verified:true,result:{url:'https://example.com',title:'Example'}}; },
    async observe() { return {ok:true,verified:true,result:{url:'https://example.com',title:'Example',textExcerpt:'',observedAt:new Date(0).toISOString()}}; },
    async execute() { return {ok:true,verified:true,result:{done:true}}; },
  };
}

test('orchestrator uses an explicit provider and keeps the deployment default', async () => {
  const local=provider('local'), cloud=provider('cloud');
  const orchestrator=new BrowserOrchestrator(new StaticBrowserProviderRegistry([local,cloud]),'cloud');
  assert.equal((await orchestrator.createSession(principal)).result?.provider,'cloud');
  assert.equal((await orchestrator.createSession(principal,{},'local')).result?.provider,'local');
});

test('orchestrator fails closed when the selected provider is missing or offline', async () => {
  const orchestrator=new BrowserOrchestrator(new StaticBrowserProviderRegistry([provider('local'),provider('cloud',true)]),'cloud');
  assert.equal((await orchestrator.createSession(principal)).error?.code,'PROVIDER_UNAVAILABLE');
  assert.equal((await orchestrator.createSession(principal,{},'missing' as 'local')).error?.code,'PROVIDER_UNAVAILABLE');
});

test('orchestrator rejects unsupported start URL schemes before provider execution', async () => {
  const orchestrator=new BrowserOrchestrator(new StaticBrowserProviderRegistry([provider('cloud')]),'cloud');
  assert.equal((await orchestrator.createSession(principal,{startUrl:'file:///etc/passwd'})).error?.code,'INVALID_START_URL');
});

test('orchestrator binds each session to its provider and owner', async () => {
  const orchestrator = new BrowserOrchestrator(new StaticBrowserProviderRegistry([provider('local'), provider('cloud')]), 'cloud');
  const created = await orchestrator.createSession(principal, {}, 'cloud');
  assert.equal(created.result?.sessionId, 'session-cloud');
  const wrongProvider = await orchestrator.execute(principal, 'session-cloud', { name: 'state', args: {} }, 'local');
  assert.equal(wrongProvider.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const wrongOwner = await orchestrator.execute({ userId: 'other-user', requestId: 'req-2' }, 'session-cloud', { name: 'state', args: {} });
  assert.equal(wrongOwner.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const wrongClose = await orchestrator.closeSession(principal, 'session-cloud', 'local');
  assert.equal(wrongClose.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const closed = await orchestrator.closeSession(principal, 'session-cloud');
  assert.equal(closed.ok, true);
});
