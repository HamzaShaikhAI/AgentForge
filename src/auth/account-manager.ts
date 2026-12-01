/**
 * AgentForge Product-Grade Multi-Account Management Engine
 *
 * Provides enterprise-grade multi-account connectivity, labeling, credential isolation,
 * and dynamic account switching across all AgentForge bridges and providers.
 *
 * Fully backward-compatible with legacy single-account stores (google.dat, linkedin.dat, x.dat, etc.)
 */

import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CredentialStore, StoredCredentials } from './types.js';
import { getDefaultCredentialStore, getAgentForgeDataDir } from './credential-store.js';

export interface ConnectedAccount {
  /** Unique account identifier per provider (e.g. "personal", "work", "agency-primary") */
  accountId: string;
  /** Provider identifier (e.g. "google", "linkedin", "x", "google-flow", "cloudflare") */
  provider: string;
  /** Human-readable user label (e.g. "Personal Workspace", "Agency Production Account") */
  label: string;
  /** Whether this is currently the default active account for the provider */
  isDefault: boolean;
  /** Associated email address if known */
  userEmail?: string;
  /** Associated user identifier / URN if known */
  userId?: string;
  /** Display name if known */
  userName?: string;
  /** Granted scopes or permissions */
  scopes?: string[];
  /** When this account was first connected (ISO string) */
  connectedAt: string;
  /** When this account was last accessed (ISO string) */
  lastUsedAt: string;
  /** Storage key in CredentialStore */
  storageKey: string;
  /** Extra provider-specific metadata (e.g. tier, credits, project ID) */
  metadata?: Record<string, unknown>;
}

export interface ProviderAccountsRegistry {
  defaultAccountId: string;
  accounts: ConnectedAccount[];
}

export interface MultiAccountRegistry {
  version: '1.0';
  providers: Record<string, ProviderAccountsRegistry>;
  updatedAt: string;
}

export class AccountManager {
  private registryPath: string;
  private initialized = false;
  private registry: MultiAccountRegistry = {
    version: '1.0',
    providers: {},
    updatedAt: new Date().toISOString(),
  };

  constructor(
    private store: CredentialStore = getDefaultCredentialStore(),
    private dataDir: string = getAgentForgeDataDir(),
  ) {
    this.registryPath = join(this.dataDir, 'accounts-registry.json');
  }

  /**
   * Initializes the registry and adopts any existing legacy credentials into the registry
   * without touching or mutating original credential files.
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    await mkdir(this.dataDir, { recursive: true });

    if (existsSync(this.registryPath)) {
      try {
        const raw = await readFile(this.registryPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === '1.0' && typeof parsed.providers === 'object') {
          this.registry = parsed;
        }
      } catch {
        // Fall back to empty registry if corrupted
      }
    }

    // Auto-discover legacy credentials for primary providers if not already tracked
    await this.autoDiscoverLegacyAccounts();

    this.initialized = true;
  }

  /**
   * Discovers legacy credentials (e.g. google.dat, linkedin.dat, x.dat) and registers them
   * as the 'default' account for each provider if not already present.
   */
  private async autoDiscoverLegacyAccounts(): Promise<void> {
    const knownProviders = ['google', 'linkedin', 'x', 'google-flow'];

    for (const provider of knownProviders) {
      if (!this.registry.providers[provider] || this.registry.providers[provider].accounts.length === 0) {
        const legacyCreds = await this.store.load(provider);
        if (legacyCreds) {
          const accountId = 'default';
          const defaultAccount: ConnectedAccount = {
            accountId,
            provider,
            label: legacyCreds.userEmail || legacyCreds.userId || `${provider.toUpperCase()} Primary Account`,
            isDefault: true,
            userEmail: legacyCreds.userEmail,
            userId: legacyCreds.userId,
            userName: (legacyCreds.extraData?.userName as string) || legacyCreds.userEmail,
            scopes: legacyCreds.scopes,
            connectedAt: legacyCreds.updatedAt || new Date().toISOString(),
            lastUsedAt: new Date().toISOString(),
            storageKey: provider, // Points to legacy key directly
            metadata: legacyCreds.extraData,
          };

          this.registry.providers[provider] = {
            defaultAccountId: accountId,
            accounts: [defaultAccount],
          };
        }
      }
    }

    await this.persistRegistry();
  }

  private async persistRegistry(): Promise<void> {
    try {
      this.registry.updatedAt = new Date().toISOString();
      await writeFile(this.registryPath, JSON.stringify(this.registry, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      });
    } catch {
      // In-memory or restricted filesystem fallback
    }
  }

  /**
   * Helper to derive storage key for an account.
   * 'default' account for a provider maps to legacy '${provider}' for full backward compatibility.
   * Named accounts map to '${provider}__${accountId}'.
   */
  private getStorageKey(provider: string, accountId: string): string {
    const safeProvider = provider.toLowerCase().trim();
    const safeAccount = accountId.toLowerCase().trim();
    if (safeAccount === 'default' || safeAccount === 'primary') {
      return safeProvider;
    }
    return `${safeProvider}__${safeAccount}`;
  }

  /**
   * Lists all connected accounts, optionally filtered by provider.
   */
  async listAccounts(provider?: string): Promise<ConnectedAccount[]> {
    await this.init();

    if (provider) {
      const p = provider.toLowerCase().trim();
      return this.registry.providers[p]?.accounts || [];
    }

    const all: ConnectedAccount[] = [];
    for (const p of Object.values(this.registry.providers)) {
      all.push(...p.accounts);
    }
    return all;
  }

  /**
   * Gets a specific account or the default account for a provider.
   */
  async getAccount(provider: string, accountId?: string): Promise<ConnectedAccount | null> {
    await this.init();
    const p = provider.toLowerCase().trim();
    const providerEntry = this.registry.providers[p];
    if (!providerEntry || providerEntry.accounts.length === 0) {
      return null;
    }

    if (accountId) {
      const targetId = accountId.toLowerCase().trim();
      return providerEntry.accounts.find(a => a.accountId.toLowerCase() === targetId) || null;
    }

    // Default account
    return providerEntry.accounts.find(a => a.accountId === providerEntry.defaultAccountId) ||
           providerEntry.accounts[0] ||
           null;
  }

  /**
   * Retrieves active credentials for a provider, resolving via explicit accountId,
   * environment variable (AGY_ACCOUNT), or the provider's default account.
   */
  async getCredentials(provider: string, accountId?: string): Promise<StoredCredentials | null> {
    await this.init();

    // 1. Determine target accountId (explicit -> AGY_ACCOUNT -> default)
    const effectiveId = accountId || process.env.AGY_ACCOUNT;
    const account = await this.getAccount(provider, effectiveId);

    if (!account) {
      // Fallback: Check if raw legacy provider store has credentials
      return this.store.load(provider);
    }

    // Update last used timestamp
    account.lastUsedAt = new Date().toISOString();
    void this.persistRegistry();

    return this.store.load(account.storageKey);
  }

  /**
   * Connects, updates, or adds a new account for a provider.
   */
  async saveAccount(
    provider: string,
    accountId: string,
    label: string,
    creds: StoredCredentials,
    options?: {
      isDefault?: boolean;
      userEmail?: string;
      userId?: string;
      userName?: string;
      scopes?: string[];
      metadata?: Record<string, unknown>;
    },
  ): Promise<ConnectedAccount> {
    await this.init();

    const p = provider.toLowerCase().trim();
    const safeId = accountId.toLowerCase().trim();
    const storageKey = this.getStorageKey(p, safeId);

    // 1. Save encrypted credentials into storage
    await this.store.save(storageKey, {
      ...creds,
      provider: p,
      updatedAt: new Date().toISOString(),
    });

    if (!this.registry.providers[p]) {
      this.registry.providers[p] = {
        defaultAccountId: safeId,
        accounts: [],
      };
    }

    const providerEntry = this.registry.providers[p];
    const existingIndex = providerEntry.accounts.findIndex(a => a.accountId.toLowerCase() === safeId);

    const isFirstAccount = providerEntry.accounts.length === 0;
    const isDefault = options?.isDefault ?? (isFirstAccount || safeId === providerEntry.defaultAccountId);

    const connectedAccount: ConnectedAccount = {
      accountId: safeId,
      provider: p,
      label: label.trim() || `${p.toUpperCase()} Account (${safeId})`,
      isDefault,
      userEmail: options?.userEmail || creds.userEmail,
      userId: options?.userId || creds.userId,
      userName: options?.userName || (creds.extraData?.userName as string),
      scopes: options?.scopes || creds.scopes,
      connectedAt: existingIndex >= 0 ? providerEntry.accounts[existingIndex].connectedAt : new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      storageKey,
      metadata: options?.metadata || creds.extraData,
    };

    if (existingIndex >= 0) {
      providerEntry.accounts[existingIndex] = connectedAccount;
    } else {
      providerEntry.accounts.push(connectedAccount);
    }

    if (isDefault) {
      providerEntry.defaultAccountId = safeId;
      for (const acc of providerEntry.accounts) {
        acc.isDefault = acc.accountId === safeId;
      }
    }

    await this.persistRegistry();
    return connectedAccount;
  }

  /**
   * Switches the active default account for a provider.
   */
  async setDefaultAccount(provider: string, accountId: string): Promise<boolean> {
    await this.init();
    const p = provider.toLowerCase().trim();
    const targetId = accountId.toLowerCase().trim();
    const providerEntry = this.registry.providers[p];
    if (!providerEntry) return false;

    const exists = providerEntry.accounts.some(a => a.accountId.toLowerCase() === targetId);
    if (!exists) return false;

    providerEntry.defaultAccountId = targetId;
    for (const acc of providerEntry.accounts) {
      acc.isDefault = acc.accountId.toLowerCase() === targetId;
    }

    await this.persistRegistry();
    return true;
  }

  /**
   * Renames/labels a connected account.
   */
  async renameAccount(provider: string, accountId: string, newLabel: string): Promise<boolean> {
    await this.init();
    const p = provider.toLowerCase().trim();
    const targetId = accountId.toLowerCase().trim();
    const providerEntry = this.registry.providers[p];
    if (!providerEntry) return false;

    const account = providerEntry.accounts.find(a => a.accountId.toLowerCase() === targetId);
    if (!account) return false;

    account.label = newLabel.trim();
    await this.persistRegistry();
    return true;
  }

  /**
   * Removes an account and deletes its encrypted credentials from the vault.
   */
  async removeAccount(provider: string, accountId: string): Promise<boolean> {
    await this.init();
    const p = provider.toLowerCase().trim();
    const targetId = accountId.toLowerCase().trim();
    const providerEntry = this.registry.providers[p];
    if (!providerEntry) return false;

    const index = providerEntry.accounts.findIndex(a => a.accountId.toLowerCase() === targetId);
    if (index === -1) return false;

    const [removed] = providerEntry.accounts.splice(index, 1);

    // Delete encrypted credentials
    await this.store.delete(removed.storageKey);

    // If we removed the default account, reassign default to the first remaining account
    if (providerEntry.defaultAccountId === targetId && providerEntry.accounts.length > 0) {
      providerEntry.defaultAccountId = providerEntry.accounts[0].accountId;
      providerEntry.accounts[0].isDefault = true;
    }

    await this.persistRegistry();
    return true;
  }

  /**
   * Exports an overview summary of all providers and their accounts.
   */
  async getSummary(): Promise<Record<string, { defaultAccountId: string; totalAccounts: number; accounts: ConnectedAccount[] }>> {
    await this.init();
    const summary: Record<string, { defaultAccountId: string; totalAccounts: number; accounts: ConnectedAccount[] }> = {};

    for (const [provider, entry] of Object.entries(this.registry.providers)) {
      summary[provider] = {
        defaultAccountId: entry.defaultAccountId,
        totalAccounts: entry.accounts.length,
        accounts: entry.accounts.map(a => ({ ...a })),
      };
    }

    return summary;
  }
}

let defaultAccountManager: AccountManager | null = null;

export function getDefaultAccountManager(): AccountManager {
  if (!defaultAccountManager) {
    defaultAccountManager = new AccountManager();
  }
  return defaultAccountManager;
}
