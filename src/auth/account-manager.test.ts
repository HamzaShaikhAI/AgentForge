import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountManager } from './account-manager.js';
import { MemoryCredentialStore } from './credential-store.js';

describe('AccountManager (Product-Grade Multi-Account Management)', () => {
  let tempDir: string;
  let memoryStore: MemoryCredentialStore;
  let accountManager: AccountManager;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'agentforge-account-test-'));
    memoryStore = new MemoryCredentialStore();
    accountManager = new AccountManager(memoryStore, tempDir);
  });

  afterEach(async () => {
    delete process.env.AGY_ACCOUNT;
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('automatically discovers and adopts existing legacy accounts as default', async () => {
    // Pre-populate legacy credentials in memory store
    await memoryStore.save('google', {
      provider: 'google',
      userEmail: 'primary@example.com',
      refreshToken: 'sample-refresh-token',
      updatedAt: new Date().toISOString(),
    });

    await accountManager.init();

    const accounts = await accountManager.listAccounts('google');
    expect(accounts.length).toBe(1);
    expect(accounts[0].accountId).toBe('default');
    expect(accounts[0].isDefault).toBe(true);
    expect(accounts[0].userEmail).toBe('primary@example.com');
    expect(accounts[0].storageKey).toBe('google');

    // Fetch credentials via default
    const creds = await accountManager.getCredentials('google');
    expect(creds?.userEmail).toBe('primary@example.com');
  });

  it('adds multiple accounts for a single provider and manages active default', async () => {
    // 1. Add Personal Account
    const personal = await accountManager.saveAccount(
      'google',
      'personal',
      'Personal Gmail & YouTube',
      {
        provider: 'google',
        userEmail: 'personal@gmail.com',
        accessToken: 'token-personal',
        refreshToken: 'refresh-personal',
        updatedAt: new Date().toISOString(),
      },
      { isDefault: true, userEmail: 'personal@gmail.com' }
    );
    expect(personal.accountId).toBe('personal');
    expect(personal.isDefault).toBe(true);

    // 2. Add Work Account
    const work = await accountManager.saveAccount(
      'google',
      'work',
      'Enterprise Agency Channel',
      {
        provider: 'google',
        userEmail: 'agency@company.com',
        accessToken: 'token-work',
        refreshToken: 'refresh-work',
        updatedAt: new Date().toISOString(),
      },
      { isDefault: false, userEmail: 'agency@company.com' }
    );
    expect(work.accountId).toBe('work');
    expect(work.isDefault).toBe(false);

    // 3. List accounts
    const all = await accountManager.listAccounts('google');
    expect(all.length).toBe(2);
    expect(all.map(a => a.accountId)).toContain('personal');
    expect(all.map(a => a.accountId)).toContain('work');

    // 4. Default credentials return personal
    const defaultCreds = await accountManager.getCredentials('google');
    expect(defaultCreds?.userEmail).toBe('personal@gmail.com');

    // 5. Explicit account returns work
    const workCreds = await accountManager.getCredentials('google', 'work');
    expect(workCreds?.userEmail).toBe('agency@company.com');

    // 6. Switch default to work
    const switchSuccess = await accountManager.setDefaultAccount('google', 'work');
    expect(switchSuccess).toBe(true);

    const newDefaultCreds = await accountManager.getCredentials('google');
    expect(newDefaultCreds?.userEmail).toBe('agency@company.com');
  });

  it('respects AGY_ACCOUNT environment variable for dynamic agent account routing', async () => {
    await accountManager.saveAccount('linkedin', 'creator', 'Creator Profile', {
      provider: 'linkedin',
      userEmail: 'creator@example.com',
      updatedAt: new Date().toISOString(),
    });

    await accountManager.saveAccount('linkedin', 'brand', 'Corporate Brand Page', {
      provider: 'linkedin',
      userEmail: 'brand@enterprise.com',
      updatedAt: new Date().toISOString(),
    });

    // Default without env is 'creator' (first added)
    let active = await accountManager.getCredentials('linkedin');
    expect(active?.userEmail).toBe('creator@example.com');

    // Set AGY_ACCOUNT=brand
    process.env.AGY_ACCOUNT = 'brand';
    active = await accountManager.getCredentials('linkedin');
    expect(active?.userEmail).toBe('brand@enterprise.com');
  });

  it('supports renaming / labeling accounts', async () => {
    await accountManager.saveAccount('x', 'bot1', 'Initial Bot', {
      provider: 'x',
      userId: '12345',
      updatedAt: new Date().toISOString(),
    });

    const renamed = await accountManager.renameAccount('x', 'bot1', 'Production Trading News Bot');
    expect(renamed).toBe(true);

    const account = await accountManager.getAccount('x', 'bot1');
    expect(account?.label).toBe('Production Trading News Bot');
  });

  it('removes accounts and reassigns default if necessary', async () => {
    await accountManager.saveAccount('google-flow', 'pro', 'Pro Account 1', {
      provider: 'google-flow',
      extraData: { credits: 1000 },
      updatedAt: new Date().toISOString(),
    }, { isDefault: true });

    await accountManager.saveAccount('google-flow', 'secondary', 'Secondary Account', {
      provider: 'google-flow',
      extraData: { credits: 50 },
      updatedAt: new Date().toISOString(),
    });

    // Remove the default account
    const removed = await accountManager.removeAccount('google-flow', 'pro');
    expect(removed).toBe(true);

    const remaining = await accountManager.listAccounts('google-flow');
    expect(remaining.length).toBe(1);
    expect(remaining[0].accountId).toBe('secondary');
    expect(remaining[0].isDefault).toBe(true); // Auto-reassigned
  });

  it('generates complete summary across all providers', async () => {
    await accountManager.saveAccount('google', 'acc1', 'Account 1', { provider: 'google', updatedAt: '' });
    await accountManager.saveAccount('linkedin', 'acc2', 'Account 2', { provider: 'linkedin', updatedAt: '' });

    const summary = await accountManager.getSummary();
    expect(summary.google).toBeDefined();
    expect(summary.linkedin).toBeDefined();
    expect(summary.google.totalAccounts).toBe(1);
    expect(summary.linkedin.totalAccounts).toBe(1);
  });
});
