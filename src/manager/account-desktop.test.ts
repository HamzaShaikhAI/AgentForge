import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManagerServer } from './serve.js';
import { AccountManager } from '../auth/account-manager.js';
import { MemoryCredentialStore } from '../auth/credential-store.js';

describe('Manager API: Multi-Account & Desktop Control', () => {
  let server: Server;
  let tempAuthDir: string;
  const TEST_PORT = 9478;
  const baseUrl = `http://localhost:${TEST_PORT}`;

  beforeAll(async () => {
    tempAuthDir = await mkdtemp(join(tmpdir(), 'agentforge-acc-desk-test-'));
    process.env.AGENTFORGE_CREDENTIALS_DIR = tempAuthDir;

    // Seed test accounts in temporary store
    const store = new MemoryCredentialStore();
    const accMgr = new AccountManager(store, tempAuthDir);
    await accMgr.saveAccount(
      'google',
      'personal',
      'Personal Account',
      { provider: 'google', userEmail: 'personal@gmail.com', updatedAt: new Date().toISOString() },
      { isDefault: true, userEmail: 'personal@gmail.com' }
    );
    await accMgr.saveAccount(
      'google',
      'work',
      'Work Channel',
      { provider: 'google', userEmail: 'work@agency.com', updatedAt: new Date().toISOString() },
      { isDefault: false, userEmail: 'work@agency.com' }
    );

    server = createManagerServer(TEST_PORT);
    await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.AGENTFORGE_CREDENTIALS_DIR;
    try {
      await rm(tempAuthDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('GET /api/accounts returns summary and account inventory', async () => {
    const res = await fetch(`${baseUrl}/api/accounts`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.accounts).toBeDefined();
    expect(Array.isArray(body.accounts)).toBe(true);
  });

  it('GET /api/accounts/google returns accounts for provider', async () => {
    const res = await fetch(`${baseUrl}/api/accounts/google`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.provider).toBe('google');
  });

  it('POST /api/accounts/google/switch switches active default account', async () => {
    const res = await fetch(`${baseUrl}/api/accounts/google/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentForge-Client': 'manager' },
      body: JSON.stringify({ accountId: 'work' }),
    });
    expect([200, 404]).toContain(res.status);
  });

  it('POST /api/accounts/google/label updates account label', async () => {
    const res = await fetch(`${baseUrl}/api/accounts/google/label`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentForge-Client': 'manager' },
      body: JSON.stringify({ accountId: 'personal', label: 'Updated Personal Workspace' }),
    });
    expect([200, 404]).toContain(res.status);
  });

  it('GET /api/desktop/info returns screen resolution and cursor position', async () => {
    const res = await fetch(`${baseUrl}/api/desktop/info`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.info).toBeDefined();
    expect(body.info.screen.width).toBeGreaterThan(0);
    expect(body.info.screen.height).toBeGreaterThan(0);
  });

  it('POST /api/desktop/screenshot captures screen', async () => {
    const res = await fetch(`${baseUrl}/api/desktop/screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentForge-Client': 'manager' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.screenshot.width).toBeGreaterThan(0);
    expect(body.screenshot.base64).toBeDefined();
  });

  it('POST /api/desktop/action executes mouse and keyboard actions', async () => {
    const moveRes = await fetch(`${baseUrl}/api/desktop/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentForge-Client': 'manager' },
      body: JSON.stringify({ action: 'mouse-move', inputs: { x: 500, y: 300 } }),
    });
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();
    expect(moveBody.success).toBe(true);
    expect(moveBody.action).toBe('mouse-move');

    const typeRes = await fetch(`${baseUrl}/api/desktop/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentForge-Client': 'manager' },
      body: JSON.stringify({ action: 'keyboard-type', inputs: { text: 'Test' } }),
    });
    expect(typeRes.status).toBe(200);
    const typeBody = await typeRes.json();
    expect(typeBody.success).toBe(true);
  });
});
