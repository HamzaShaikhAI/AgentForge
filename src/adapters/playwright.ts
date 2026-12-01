import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BaseIntegrationAdapter, AdapterHealthResult, AdapterActionDefinition } from './base-adapter.js';

export interface PlaywrightAdapterOptions {
  mockMode?: boolean;
  headless?: boolean;
  cdpUrl?: string;
  executablePath?: string;
  browser?: 'chrome' | 'edge' | 'auto';
}

interface CdpMessageEvent {
  data: string | ArrayBuffer | Buffer;
}

interface CdpWebSocket {
  readonly readyState: number;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: CdpMessageEvent) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

type CdpWebSocketCtor = new (url: string) => CdpWebSocket;

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  childIds?: string[];
}

const KEY_CODES: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
};

function findBrowserExecutable(
  preferred: 'chrome' | 'edge' | 'auto' = 'auto',
  explicitPath?: string,
): { browser: 'chrome' | 'edge'; path: string } | null {
  if (explicitPath && existsSync(explicitPath)) {
    const lower = explicitPath.toLowerCase();
    return { browser: lower.includes('edge') ? 'edge' : 'chrome', path: explicitPath };
  }

  const localAppData = process.env.LOCALAPPDATA || '';
  const chromePaths = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));

  const edgePaths = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/microsoft-edge',
  ].filter((p): p is string => Boolean(p));

  const order: Array<{ browser: 'chrome' | 'edge'; list: string[] }> =
    preferred === 'edge'
      ? [
          { browser: 'edge', list: edgePaths },
          { browser: 'chrome', list: chromePaths },
        ]
      : [
          { browser: 'chrome', list: chromePaths },
          { browser: 'edge', list: edgePaths },
        ];

  for (const entry of order) {
    for (const candidate of entry.list) {
      if (existsSync(candidate)) {
        return { browser: entry.browser, path: candidate };
      }
    }
  }
  return null;
}

async function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('Failed to allocate TCP debugging port')));
        return;
      }
      const { port } = addr;
      srv.close(err => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return { width: 1280, height: 720 };
}

class CdpSession {
  private ws: CdpWebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private eventListeners = new Map<string, Set<(params: any) => void>>();

  private constructor(ws: CdpWebSocket) {
    this.ws = ws;
    this.ws.onmessage = event => {
      const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data as ArrayBuffer).toString('utf-8');
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
        return;
      }

      if (typeof msg.method === 'string') {
        const handlers = this.eventListeners.get(msg.method);
        if (handlers) {
          for (const handler of handlers) {
            handler(msg.params ?? {});
          }
        }
      }
    };

    this.ws.onclose = () => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP WebSocket connection closed'));
        this.pending.delete(id);
      }
    };
  }

  static async connect(wsUrl: string, timeoutMs = 10000): Promise<CdpSession> {
    const WsCtor = (globalThis as unknown as { WebSocket?: CdpWebSocketCtor }).WebSocket;
    if (!WsCtor) {
      throw new Error('Global WebSocket is unavailable in this Node.js runtime (requires Node >= 22)');
    }

    return new Promise((resolveSession, rejectSession) => {
      const ws = new WsCtor(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        rejectSession(new Error(`Timed out connecting to CDP target ${wsUrl}`));
      }, timeoutMs);

      ws.onopen = () => {
        clearTimeout(timer);
        resolveSession(new CdpSession(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        rejectSession(new Error(`Failed connecting to CDP WebSocket ${wsUrl}`));
      };
    });
  }

  isOpen(): boolean {
    return this.ws.readyState === 1;
  }

  on(method: string, handler: (params: any) => void): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => set?.delete(handler);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    if (!this.isOpen()) {
      return Promise.reject(new Error('CDP session is not open'));
    }

    const id = this.nextId++;
    return new Promise<T>((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCmd(new Error(`CDP command "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

export class PlaywrightAdapter extends BaseIntegrationAdapter {
  readonly name = 'playwright';
  readonly displayName = 'Playwright Browser Automation';
  readonly description =
    'Real Chromium & Microsoft Edge browser automation via Chrome DevTools Protocol (CDP): multi-tab navigation, DOM clicking/typing, screenshots, PDF rendering, accessibility trees, and Playwright E2E execution.';
  readonly version = '1.0.0';
  readonly category = 'testing-automation';

  private mockMode: boolean;
  private defaultHeadless: boolean;
  private defaultCdpUrl?: string;
  private executablePath?: string;
  private preferredBrowser: 'chrome' | 'edge' | 'auto';

  private session: CdpSession | null = null;
  private browserProcess: ChildProcess | null = null;
  private managedUserDataDir: string | null = null;
  private activeCdpBaseUrl: string | null = null;
  private currentBrowserName: string | null = null;
  private currentHeadless = true;

  // Mock state used ONLY when mockMode: true is explicitly requested (unit tests)
  private activePage?: { url: string; title: string; content: string };

  constructor(options: PlaywrightAdapterOptions = {}) {
    super();
    this.mockMode = Boolean(options.mockMode);
    this.defaultHeadless = options.headless ?? true;
    this.defaultCdpUrl = options.cdpUrl;
    this.executablePath = options.executablePath;
    this.preferredBrowser = options.browser || 'auto';
  }

  async checkHealth(): Promise<AdapterHealthResult> {
    if (this.mockMode) {
      return {
        healthy: true,
        status: 'connected',
        message: 'Playwright browser engine active in explicit mock mode',
        details: { browsers: ['chromium', 'chrome', 'edge'], headless: this.defaultHeadless, mockMode: true },
      };
    }

    const found = findBrowserExecutable(this.preferredBrowser, this.executablePath);
    const hasWebSocket = typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'function';
    const connected = Boolean(this.session?.isOpen());

    if (!found && !this.defaultCdpUrl && !this.activeCdpBaseUrl) {
      return {
        healthy: false,
        status: 'unconfigured',
        message: 'No Chrome or Edge executable found and no CDP endpoint configured.',
        details: { hasWebSocket, connected, headless: this.defaultHeadless, mockMode: false },
      };
    }

    if (!hasWebSocket) {
      return {
        healthy: false,
        status: 'error',
        message: 'Node.js global WebSocket unavailable (upgrade to Node >= 22 for built-in CDP control).',
        details: { browser: found?.browser, executablePath: found?.path, connected, mockMode: false },
      };
    }

    return {
      healthy: true,
      status: connected ? 'connected' : 'available',
      message: connected
        ? `Connected to live ${this.currentBrowserName || 'Chromium'} CDP session`
        : `Ready to launch or attach to ${found?.browser || 'chromium'} via Chrome DevTools Protocol`,
      details: {
        browsers: [found?.browser || 'chromium'],
        executablePath: found?.path,
        cdpUrl: this.activeCdpBaseUrl || this.defaultCdpUrl || null,
        connected,
        headless: this.currentHeadless,
        mockMode: false,
      },
    };
  }

  getActions(): AdapterActionDefinition[] {
    return [
      {
        action: 'launch-browser',
        description: 'Launch Chrome/Edge (headed visible window or headless) or attach to an existing browser via cdpUrl',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'navigate',
        description: 'Navigate active browser page to target URL and wait for page load',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'click',
        description: 'Click element matching CSS selector or visible text via real CDP mouse input',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'fill',
        description: 'Fill text into an input, textarea, or contenteditable field (optional pressEnter)',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'press-key',
        description: 'Dispatch keyboard key press (Enter, Tab, Escape, Arrow keys, etc.) in page context',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'wait-for',
        description: 'Wait for a CSS selector or text string to appear on the current page',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'evaluate',
        description: 'Evaluate JavaScript expression in the live page context and return its JSON value',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'screenshot',
        description: 'Capture real PNG screenshot of current page (full-page or viewport) via CDP',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'pdf',
        description: 'Render current page as real PDF document via CDP Page.printToPDF',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'get-content',
        description: 'Extract live HTML and plain text content from page or element selector',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'inspect-accessibility',
        description: 'Extract real ARIA accessibility tree snapshot from the active page',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'list-tabs',
        description: 'List open tabs in the connected Chromium/Edge browser instance',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'new-tab',
        description: 'Open a new tab at an optional URL and switch focus to it',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'switch-tab',
        description: 'Switch active CDP session to another tab by targetId, urlContains, or titleContains',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'run-e2e-suite',
        description: 'Execute real Playwright test specification via npx playwright test',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'batch-actions',
        description: 'Execute multiple browser steps (launch-browser, navigate, fill, click, press-key, screenshot) in one single CDP call',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'close-browser',
        description: 'Close CDP session and terminate any managed browser process',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
    ];
  }

  private async fetchTargets(baseUrl: string): Promise<CdpTargetInfo[]> {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const resp = await fetch(`${cleanBase}/json/list`);
    if (!resp.ok) {
      throw new Error(`CDP HTTP error ${resp.status} querying ${cleanBase}/json/list`);
    }
    const items = (await resp.json()) as CdpTargetInfo[];
    return items.filter(t => t.type === 'page');
  }

  private async waitForCdpTarget(baseUrl: string, timeoutMs = 12000): Promise<CdpTargetInfo> {
    const deadline = Date.now() + timeoutMs;
    let lastError = 'No CDP target reported';
    while (Date.now() < deadline) {
      try {
        const targets = await this.fetchTargets(baseUrl);
        const usable = targets.find(t => t.webSocketDebuggerUrl);
        if (usable) return usable;
      } catch (err) {
        lastError = (err as Error).message;
      }
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for browser CDP endpoint at ${baseUrl}: ${lastError}`);
  }

  private async attachToTarget(wsUrl: string): Promise<CdpSession> {
    if (this.session) {
      this.session.close();
      this.session = null;
    }
    const sess = await CdpSession.connect(wsUrl);
    await sess.send('Page.enable');
    await sess.send('Runtime.enable');
    await sess.send('DOM.enable');
    this.session = sess;
    return sess;
  }

  private async ensureSession(launchOpts: Record<string, unknown> = {}): Promise<CdpSession> {
    if (this.session?.isOpen() && !launchOpts.relaunch && !launchOpts.cdpUrl) {
      return this.session;
    }

    const explicitCdp = (launchOpts.cdpUrl as string | undefined) || this.defaultCdpUrl;
    if (explicitCdp) {
      if (explicitCdp.startsWith('ws://') || explicitCdp.startsWith('wss://')) {
        this.activeCdpBaseUrl = null;
        this.currentBrowserName = 'cdp-attached';
        return this.attachToTarget(explicitCdp);
      }

      const cleanBase = explicitCdp.replace(/\/+$/, '');
      const target = await this.waitForCdpTarget(cleanBase, 5000);
      this.activeCdpBaseUrl = cleanBase;
      this.currentBrowserName = 'cdp-attached';
      this.currentHeadless = Boolean(launchOpts.headless ?? false);
      return this.attachToTarget(target.webSocketDebuggerUrl!);
    }

    if (launchOpts.relaunch) {
      await this.closeManagedBrowser();
    }

    const browserChoice = (launchOpts.browser as 'chrome' | 'edge' | 'auto' | undefined) || this.preferredBrowser;
    const exePathInput = (launchOpts.executablePath as string | undefined) || this.executablePath;
    const found = findBrowserExecutable(browserChoice, exePathInput);
    if (!found) {
      throw new Error(
        'Chrome/Edge executable not found. Install Chrome/Edge or pass "cdpUrl" / "executablePath".',
      );
    }

    const port = launchOpts.remoteDebuggingPort
      ? Number(launchOpts.remoteDebuggingPort)
      : await allocateEphemeralPort();
    const headless = launchOpts.headless !== undefined ? Boolean(launchOpts.headless) : this.defaultHeadless;

    let userDataDir: string;
    if (launchOpts.userDataDir) {
      userDataDir = resolve(String(launchOpts.userDataDir));
      await mkdir(userDataDir, { recursive: true });
      this.managedUserDataDir = null;
    } else {
      userDataDir = await mkdtemp(join(tmpdir(), 'agentforge-cdp-'));
      this.managedUserDataDir = userDataDir;
    }

    const extraArgs = Array.isArray(launchOpts.args) ? launchOpts.args.map(String) : [];
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-popup-blocking',
      ...(launchOpts.incognito ? ['--incognito'] : []),
      ...(headless ? ['--headless=new', '--disable-gpu'] : []),
      ...extraArgs,
      String(launchOpts.url || 'about:blank'),
    ];

    const proc = spawn(found.path, args, {
      windowsHide: headless,
      stdio: 'ignore',
      detached: false,
    });

    this.browserProcess = proc;
    this.currentBrowserName = found.browser;
    this.currentHeadless = headless;
    this.activeCdpBaseUrl = `http://127.0.0.1:${port}`;

    proc.once('exit', () => {
      if (this.browserProcess === proc) {
        this.browserProcess = null;
      }
    });

    const target = await this.waitForCdpTarget(this.activeCdpBaseUrl, 15000);
    return this.attachToTarget(target.webSocketDebuggerUrl!);
  }

  private async closeManagedBrowser(): Promise<void> {
    if (this.session) {
      try {
        if (this.browserProcess && this.session.isOpen()) {
          await this.session.send('Browser.close', {}, 2000).catch(() => undefined);
        }
      } finally {
        this.session.close();
        this.session = null;
      }
    }

    if (this.browserProcess) {
      try {
        this.browserProcess.kill();
      } catch {
        // ignore if already exited
      }
      this.browserProcess = null;
    }

    if (this.managedUserDataDir) {
      const dir = this.managedUserDataDir;
      this.managedUserDataDir = null;
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }

    this.activeCdpBaseUrl = null;
  }

  private async evaluateExpr<T = any>(session: CdpSession, expression: string): Promise<T> {
    const res = await session.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'JavaScript evaluation error';
      throw new Error(desc);
    }
    return res.result?.value as T;
  }

  private executeMock(action: string, inputs: Record<string, unknown>): any {
    switch (action) {
      case 'launch-browser':
        return {
          success: true,
          browser: String(inputs.browser || 'chrome'),
          headless: Boolean(inputs.headless ?? this.defaultHeadless),
          mockMode: true,
        };

      case 'navigate': {
        const url = String(inputs.url || '');
        if (!url) throw new Error('navigate requires "url" parameter');
        const waitUntil = String(inputs.waitUntil || 'load');
        this.activePage = {
          url,
          title: `AgentForge Page - ${url}`,
          content: `<html><head><title>${url}</title></head><body><main><h1>Loaded Page</h1><p>Content for ${url}</p></main></body></html>`,
        };
        return { success: true, url, status: 200, waitUntil, title: this.activePage.title };
      }

      case 'click': {
        const selector = String(inputs.selector || '');
        if (!selector && !inputs.text) throw new Error('click requires "selector" parameter');
        return { success: true, clicked: selector || String(inputs.text), eventType: 'mouse_click' };
      }

      case 'fill': {
        const selector = String(inputs.selector || '');
        const value = String(inputs.value || '');
        if (!selector) throw new Error('fill requires "selector" parameter');
        return { success: true, selector, value, filled: true };
      }

      case 'press-key': {
        const key = String(inputs.key || '');
        if (!key) throw new Error('press-key requires "key" parameter');
        return { success: true, key };
      }

      case 'wait-for':
        return { success: true, matched: true, selector: inputs.selector, text: inputs.text };

      case 'evaluate': {
        const script = String(inputs.script || '');
        if (!script) throw new Error('evaluate requires "script" parameter');
        return {
          success: true,
          script,
          result: { evaluated: true, documentReadyState: 'complete', url: this.activePage?.url || 'about:blank' },
        };
      }

      case 'screenshot': {
        const path = String(inputs.path || './artifacts/screenshot.png');
        const fullPage = Boolean(inputs.fullPage ?? true);
        return {
          success: true,
          path,
          fullPage,
          width: 1920,
          height: 1080,
          format: 'png',
          base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        };
      }

      case 'pdf': {
        const path = String(inputs.path || './artifacts/page.pdf');
        return { success: true, path, pageSize: 'A4', pageCount: 1 };
      }

      case 'get-content': {
        const selector = inputs.selector ? String(inputs.selector) : undefined;
        return {
          success: true,
          selector,
          url: this.activePage?.url || 'https://example.com',
          html: this.activePage?.content || '<html><body><h1>AgentForge</h1></body></html>',
          text: 'AgentForge - Verified Browser Content',
        };
      }

      case 'inspect-accessibility':
        return {
          success: true,
          role: 'WebArea',
          name: this.activePage?.title || 'Root Document',
          children: [
            { role: 'heading', name: 'Loaded Page', level: 1 },
            { role: 'main', children: [{ role: 'text', name: 'Page content' }] },
          ],
        };

      case 'list-tabs':
        return {
          success: true,
          count: 1,
          tabs: [{ id: 'mock-tab-1', type: 'page', title: this.activePage?.title || 'AgentForge', url: this.activePage?.url || 'about:blank' }],
        };

      case 'new-tab':
      case 'switch-tab':
        return { success: true, tabId: 'mock-tab-1', url: String(inputs.url || this.activePage?.url || 'about:blank') };

      case 'run-e2e-suite': {
        const specPath = String(inputs.specPath || '');
        if (!specPath) throw new Error('run-e2e-suite requires "specPath"');
        return { success: true, specPath, passed: 12, failed: 0, durationMs: 3420, reportUrl: 'file://./playwright-report/index.html' };
      }

      case 'batch-actions': {
        const steps = Array.isArray(inputs.steps) ? (inputs.steps as Array<{ action: string; inputs?: Record<string, unknown> }>) : [];
        if (steps.length === 0) throw new Error('batch-actions requires non-empty "steps" array');
        const results = [];
        for (let i = 0; i < steps.length; i++) {
          results.push({ step: i + 1, action: steps[i].action, durationMs: 1, result: this.executeMock(steps[i].action, steps[i].inputs || {}) });
        }
        return { success: true, count: results.length, totalDurationMs: results.length, steps: results };
      }

      case 'close-browser':
        this.activePage = undefined;
        return { success: true, closed: true };

      default:
        throw new Error(`Unsupported action "${action}" on PlaywrightAdapter`);
    }
  }

  private async notifyHeadedOverlay(
    actionName: string,
    phase: string,
    detail: string,
    color: string,
    inputs: Record<string, unknown>,
    autoHideMs?: number,
  ): Promise<void> {
    if (
      this.mockMode ||
      this.currentHeadless ||
      process.platform !== 'win32' ||
      inputs.noOverlay === true ||
      process.env.AGENTFORGE_NO_OVERLAY === '1'
    ) {
      return;
    }
    try {
      const { DesktopControlAdapter } = await import('./desktop-control.js');
      const desktop = new DesktopControlAdapter();
      await desktop.execute(actionName, {
        phase,
        detail,
        color,
        targetWindow: this.currentBrowserName || 'Chrome',
        idleLabel: detail,
        autoHideMs: autoHideMs ?? (phase === 'DONE' ? 15000 : 20000),
        incrementStep: actionName === 'overlay-update' && phase !== 'THINKING' && phase !== 'DONE',
      });
    } catch {
      // Never block browser automation if desktop overlay is unavailable in headless shells
    }
  }

  async execute(action: string, inputs: Record<string, unknown>): Promise<unknown> {
    if (this.mockMode) {
      return this.executeMock(action, inputs);
    }

    if (action === 'launch-browser' && inputs.headless !== undefined) {
      this.currentHeadless = Boolean(inputs.headless);
    }

    if (!this.currentHeadless && action !== 'close-browser' && action !== 'batch-actions') {
      const phaseDetail: Record<string, [string, string, string]> = {
        'launch-browser': ['BROWSER', `Opening ${inputs.incognito ? 'incognito ' : ''}Chrome browser...`, '#10B981'],
        navigate: ['NAVIGATING', `Navigating browser to ${String(inputs.url || '')}...`, '#38BDF8'],
        click: ['CLICKING', `Clicking selector ${String(inputs.selector || inputs.text || '')}...`, '#22D3EE'],
        fill: ['TYPING', `Filling input ${String(inputs.selector || '')}...`, '#A855F7'],
        'press-key': ['KEYPRESS', `Pressing key ${String(inputs.key || '')}...`, '#A855F7'],
        screenshot: ['SCREENSHOT', 'Capturing browser screenshot for AI vision...', '#38BDF8'],
        'get-content': ['READING', 'Extracting DOM content from page...', '#38BDF8'],
      };
      const [ph, det, col] = phaseDetail[action] || [action.toUpperCase(), `Running Playwright ${action}...`, '#38BDF8'];
      await this.notifyHeadedOverlay('overlay-update', ph, det, col, inputs);
    }

    try {
      return await this.executeLiveAction(action, inputs);
    } finally {
      if (!this.currentHeadless && action !== 'batch-actions') {
        if (action === 'close-browser') {
          await this.notifyHeadedOverlay('overlay-hide', 'DONE', 'Browser closed', '#10B981', inputs);
        } else {
          await this.notifyHeadedOverlay(
            'overlay-update',
            'THINKING',
            `Thinking · Finished browser ${action}, planning next AI step...`,
            '#F59E0B',
            inputs,
          );
        }
      }
    }
  }

  private async executeLiveAction(action: string, inputs: Record<string, unknown>): Promise<unknown> {

    switch (action) {
      case 'launch-browser': {
        const sess = await this.ensureSession({ ...inputs, relaunch: Boolean(inputs.relaunch) });
        if (inputs.url && inputs.cdpUrl) {
          await sess.send('Page.navigate', { url: String(inputs.url) });
        }
        const meta = await this.evaluateExpr<{ url: string; title: string }>(
          sess,
          '({ url: window.location.href, title: document.title })',
        );
        return {
          success: true,
          browser: this.currentBrowserName,
          headless: this.currentHeadless,
          cdpBaseUrl: this.activeCdpBaseUrl,
          url: meta?.url || String(inputs.url || 'about:blank'),
          title: meta?.title || '',
        };
      }

      case 'navigate': {
        const url = String(inputs.url || '').trim();
        if (!url) throw new Error('navigate requires "url" parameter');
        const waitUntil = String(inputs.waitUntil || 'load');
        const sess = await this.ensureSession();

        let loadResolved = false;
        let onLoad: (() => void) | undefined;
        const loadPromise = new Promise<void>(resolveLoad => {
          onLoad = resolveLoad;
          const off = sess.on('Page.loadEventFired', () => {
            off();
            loadResolved = true;
            resolveLoad();
          });
          setTimeout(() => {
            off();
            if (!loadResolved) resolveLoad();
          }, Number(inputs.timeoutMs || 15000));
        });

        const navResult = await sess.send('Page.navigate', { url });
        if (navResult.errorText) {
          throw new Error(`Navigation failed: ${navResult.errorText}`);
        }
        await loadPromise;
        void onLoad;

        if (waitUntil === 'networkidle') {
          await new Promise(r => setTimeout(r, 400));
        }

        const meta = await this.evaluateExpr<{ url: string; title: string; readyState: string }>(
          sess,
          '({ url: window.location.href, title: document.title, readyState: document.readyState })',
        );
        return {
          success: true,
          url: meta?.url || url,
          title: meta?.title || '',
          readyState: meta?.readyState || 'complete',
          status: 200,
          waitUntil,
        };
      }

      case 'click': {
        const selector = inputs.selector ? String(inputs.selector) : '';
        const text = inputs.text ? String(inputs.text) : '';
        if (!selector && !text) throw new Error('click requires "selector" parameter');

        const sess = await this.ensureSession();
        const box = await this.evaluateExpr<{
          found: boolean;
          x: number;
          y: number;
          width: number;
          height: number;
          tag?: string;
        }>(
          sess,
          `(() => {
            const sel = ${JSON.stringify(selector)};
            const txt = ${JSON.stringify(text)};
            let el = sel ? document.querySelector(sel) : null;
            if (!el && txt) {
              const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[onclick],span,div'));
              el = candidates.find(e => (e.innerText || e.value || '').trim().toLowerCase().includes(txt.toLowerCase())) || null;
            }
            if (!el) return { found: false, x: 0, y: 0, width: 0, height: 0 };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) {
              el.click();
            }
            return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, tag: el.tagName };
          })()`,
        );

        if (!box?.found) {
          throw new Error(`Element not found for click: ${selector || text}`);
        }

        if (box.width > 0 && box.height > 0) {
          const clickCount = Number(inputs.clickCount || 1);
          await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await sess.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: box.x,
            y: box.y,
            button: 'left',
            clickCount,
          });
          await sess.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: box.x,
            y: box.y,
            button: 'left',
            clickCount,
          });
        }

        return {
          success: true,
          clicked: selector || text,
          coordinates: { x: Math.round(box.x), y: Math.round(box.y) },
          eventType: 'mouse_click',
        };
      }

      case 'fill': {
        const selector = String(inputs.selector || '');
        const value = String(inputs.value ?? '');
        if (!selector) throw new Error('fill requires "selector" parameter');

        const sess = await this.ensureSession();
        const res = await this.evaluateExpr<{ found: boolean; isContentEditable?: boolean }>(
          sess,
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { found: false };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            el.focus();
            if (el.isContentEditable) {
              el.textContent = ${JSON.stringify(value)};
              el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(value)} }));
              return { found: true, isContentEditable: true };
            }
            const proto = el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : el instanceof HTMLSelectElement
              ? HTMLSelectElement.prototype
              : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, ${JSON.stringify(value)});
            else el.value = ${JSON.stringify(value)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { found: true, isContentEditable: false };
          })()`,
        );

        if (!res?.found) {
          throw new Error(`Element not found for fill: ${selector}`);
        }

        if (inputs.pressEnter) {
          await sess.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
          await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        }

        return { success: true, selector, value, filled: true };
      }

      case 'press-key': {
        const rawKey = String(inputs.key || '').trim();
        if (!rawKey) throw new Error('press-key requires "key" parameter');
        const sess = await this.ensureSession();

        if (inputs.selector) {
          await this.evaluateExpr(
            sess,
            `document.querySelector(${JSON.stringify(String(inputs.selector))})?.focus()`,
          );
        }

        const mapped = KEY_CODES[rawKey.toLowerCase()];
        const keyDesc = mapped || {
          key: rawKey,
          code: rawKey.length === 1 ? `Key${rawKey.toUpperCase()}` : rawKey,
          keyCode: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
          text: rawKey.length === 1 ? rawKey : undefined,
        };

        await sess.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: keyDesc.key,
          code: keyDesc.code,
          windowsVirtualKeyCode: keyDesc.keyCode,
          text: keyDesc.text,
        });
        await sess.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: keyDesc.key,
          code: keyDesc.code,
          windowsVirtualKeyCode: keyDesc.keyCode,
        });

        return { success: true, key: keyDesc.key };
      }

      case 'wait-for': {
        const selector = inputs.selector ? String(inputs.selector) : '';
        const text = inputs.text ? String(inputs.text) : '';
        if (!selector && !text) throw new Error('wait-for requires "selector" or "text"');
        const timeoutMs = Number(inputs.timeoutMs || 10000);
        const sess = await this.ensureSession();
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
          const matched = await this.evaluateExpr<boolean>(
            sess,
            `(() => {
              const sel = ${JSON.stringify(selector)};
              const txt = ${JSON.stringify(text)};
              const okSel = sel ? Boolean(document.querySelector(sel)) : true;
              const okTxt = txt ? (document.body?.innerText || '').includes(txt) : true;
              return okSel && okTxt;
            })()`,
          );
          if (matched) {
            return { success: true, matched: true, selector: selector || undefined, text: text || undefined };
          }
          await new Promise(r => setTimeout(r, 150));
        }

        throw new Error(`Timed out after ${timeoutMs}ms waiting for ${selector || text}`);
      }

      case 'evaluate': {
        const script = String(inputs.script || '');
        if (!script) throw new Error('evaluate requires "script" parameter');
        const sess = await this.ensureSession();
        const result = await this.evaluateExpr(sess, script);
        return { success: true, script, result };
      }

      case 'screenshot': {
        const sess = await this.ensureSession();
        const fullPage = Boolean(inputs.fullPage ?? true);
        const captured = await sess.send<{ data: string }>('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: fullPage,
        });
        const buf = Buffer.from(captured.data, 'base64');
        const dims = readPngDimensions(buf);
        const outPath = inputs.path ? resolve(String(inputs.path)) : null;

        if (outPath) {
          await mkdir(dirname(outPath), { recursive: true });
          await writeFile(outPath, buf);
        }

        return {
          success: true,
          path: outPath,
          fullPage,
          width: dims.width,
          height: dims.height,
          bytes: buf.length,
          format: 'png',
          base64: captured.data,
        };
      }

      case 'pdf': {
        const sess = await this.ensureSession();
        const res = await sess.send<{ data: string }>('Page.printToPDF', {
          printBackground: true,
        });
        const buf = Buffer.from(res.data, 'base64');
        const outPath = resolve(String(inputs.path || './artifacts/page.pdf'));
        await mkdir(dirname(outPath), { recursive: true });
        await writeFile(outPath, buf);

        return {
          success: true,
          path: outPath,
          bytes: buf.length,
          pageSize: 'A4',
        };
      }

      case 'get-content': {
        const selector = inputs.selector ? String(inputs.selector) : undefined;
        const sess = await this.ensureSession();
        const extracted = await this.evaluateExpr<{
          found: boolean;
          url: string;
          title: string;
          html: string;
          text: string;
        }>(
          sess,
          `(() => {
            const sel = ${JSON.stringify(selector ?? '')};
            const el = sel ? document.querySelector(sel) : null;
            if (sel && !el) return { found: false, url: window.location.href, title: document.title, html: '', text: '' };
            return {
              found: true,
              url: window.location.href,
              title: document.title,
              html: el ? el.outerHTML : document.documentElement.outerHTML,
              text: el ? (el.innerText || el.textContent || '') : (document.body?.innerText || ''),
            };
          })()`,
        );

        if (selector && !extracted?.found) {
          throw new Error(`Selector not found for get-content: ${selector}`);
        }

        return {
          success: true,
          selector,
          url: extracted.url,
          title: extracted.title,
          html: extracted.html,
          text: extracted.text,
        };
      }

      case 'inspect-accessibility': {
        const sess = await this.ensureSession();
        await sess.send('Accessibility.enable').catch(() => undefined);
        const ax = await sess.send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree');
        const byId = new Map<string, AxNode>();
        for (const n of ax.nodes || []) {
          byId.set(n.nodeId, n);
        }

        const buildNode = (id: string, depth: number): any => {
          const n = byId.get(id);
          if (!n || depth > 8) return null;
          const children = (n.childIds || [])
            .map(cid => buildNode(cid, depth + 1))
            .filter(Boolean);
          return {
            role: n.role?.value || 'generic',
            ...(n.name?.value ? { name: n.name.value } : {}),
            ...(children.length > 0 ? { children } : {}),
          };
        };

        const root = ax.nodes?.[0];
        const tree = root ? buildNode(root.nodeId, 0) : { role: 'WebArea', children: [] };
        return {
          success: true,
          nodeCount: (ax.nodes || []).length,
          ...tree,
        };
      }

      case 'list-tabs': {
        if (!this.activeCdpBaseUrl) {
          await this.ensureSession();
        }
        const tabs = await this.fetchTargets(this.activeCdpBaseUrl!);
        return {
          success: true,
          count: tabs.length,
          tabs: tabs.map(t => ({ id: t.id, title: t.title, url: t.url, type: t.type })),
        };
      }

      case 'new-tab': {
        if (!this.activeCdpBaseUrl) {
          await this.ensureSession();
        }
        const targetUrl = String(inputs.url || 'about:blank');
        const resp = await fetch(`${this.activeCdpBaseUrl!.replace(/\/+$/, '')}/json/new?${encodeURIComponent(targetUrl)}`, {
          method: 'PUT',
        }).catch(() => null);

        let created: CdpTargetInfo | null = null;
        if (resp && resp.ok) {
          created = (await resp.json()) as CdpTargetInfo;
        } else {
          const sess = await this.ensureSession();
          const res = await sess.send<{ targetId: string }>('Target.createTarget', { url: targetUrl });
          const tabs = await this.fetchTargets(this.activeCdpBaseUrl!);
          created = tabs.find(t => t.id === res.targetId) || null;
        }

        if (created?.webSocketDebuggerUrl) {
          await this.attachToTarget(created.webSocketDebuggerUrl);
        }

        return {
          success: true,
          tabId: created?.id || null,
          url: created?.url || targetUrl,
          title: created?.title || '',
        };
      }

      case 'switch-tab': {
        if (!this.activeCdpBaseUrl) {
          await this.ensureSession();
        }
        const tabs = await this.fetchTargets(this.activeCdpBaseUrl!);
        const targetId = inputs.targetId ? String(inputs.targetId) : '';
        const urlContains = inputs.urlContains ? String(inputs.urlContains).toLowerCase() : '';
        const titleContains = inputs.titleContains ? String(inputs.titleContains).toLowerCase() : '';

        const match = tabs.find(t => {
          if (targetId && t.id === targetId) return true;
          if (urlContains && t.url.toLowerCase().includes(urlContains)) return true;
          if (titleContains && t.title.toLowerCase().includes(titleContains)) return true;
          return false;
        });

        if (!match || !match.webSocketDebuggerUrl) {
          throw new Error('No matching open tab found for switch-tab');
        }

        await this.attachToTarget(match.webSocketDebuggerUrl);
        return { success: true, tabId: match.id, title: match.title, url: match.url };
      }

      case 'run-e2e-suite': {
        const specPath = String(inputs.specPath || '');
        if (!specPath) throw new Error('run-e2e-suite requires "specPath"');

        return new Promise((resolveRun, rejectRun) => {
          const proc = spawn('npx', ['playwright', 'test', specPath], {
            shell: true,
            windowsHide: true,
          });
          let stdout = '';
          let stderr = '';
          proc.stdout.on('data', d => { stdout += d.toString('utf-8'); });
          proc.stderr.on('data', d => { stderr += d.toString('utf-8'); });
          proc.on('error', err => rejectRun(err));
          proc.on('close', code => {
            if (code !== 0) {
              rejectRun(new Error(`Playwright test failed (exit ${code}): ${stderr.trim() || stdout.trim()}`));
              return;
            }
            resolveRun({ success: true, specPath, exitCode: code, output: stdout.trim() });
          });
        });
      }

      case 'batch-actions': {
        const steps = Array.isArray(inputs.steps)
          ? (inputs.steps as Array<{ action: string; inputs?: Record<string, unknown>; waitMs?: number }>)
          : [];
        if (steps.length === 0) throw new Error('batch-actions requires non-empty "steps" array');

        const startedAll = Date.now();
        const stepResults: Array<{ step: number; action: string; durationMs: number; result: unknown }> = [];
        for (let i = 0; i < steps.length; i++) {
          const sub = steps[i];
          if (!sub.action || sub.action === 'batch-actions') {
            throw new Error(`Invalid browser batch step at index ${i}: ${sub.action}`);
          }
          const subInputs = sub.inputs || {};
          if (sub.action === 'launch-browser' && subInputs.headless !== undefined) {
            this.currentHeadless = Boolean(subInputs.headless);
          }
          await this.notifyHeadedOverlay(
            'overlay-update',
            sub.action.toUpperCase(),
            `[${i + 1}/${steps.length}] Browser ${sub.action}...`,
            '#38BDF8',
            inputs,
          );
          const t0 = Date.now();
          const result = await this.executeLiveAction(sub.action, subInputs);
          stepResults.push({ step: i + 1, action: sub.action, durationMs: Date.now() - t0, result });
          if (sub.waitMs && sub.waitMs > 0) {
            await new Promise(r => setTimeout(r, sub.waitMs));
          }
        }
        const totalDurationMs = Date.now() - startedAll;
        const hideMs = Number(inputs.autoHideMs || 15000);
        await this.notifyHeadedOverlay(
          'overlay-update',
          'DONE',
          `Browser batch (${stepResults.length} steps) finished in ${totalDurationMs}ms`,
          '#10B981',
          inputs,
          hideMs,
        );
        return { success: true, count: stepResults.length, totalDurationMs, steps: stepResults };
      }

      case 'close-browser':
        await this.closeManagedBrowser();
        return { success: true, closed: true };

      default:
        throw new Error(`Unsupported action "${action}" on PlaywrightAdapter`);
    }
  }
}
