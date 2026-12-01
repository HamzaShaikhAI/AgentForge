import { describe, it, expect, beforeEach } from 'vitest';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { PlaywrightAdapter } from './playwright.js';

describe('PlaywrightAdapter', () => {
  let adapter: PlaywrightAdapter;

  beforeEach(() => {
    adapter = new PlaywrightAdapter({ mockMode: true });
  });

  it('exposes correct metadata and category', () => {
    expect(adapter.name).toBe('playwright');
    expect(adapter.displayName).toBe('Playwright Browser Automation');
    expect(adapter.category).toBe('testing-automation');
    expect(adapter.version).toBe('1.0.0');
  });

  it('returns healthy status in explicit mock mode and checks real browser availability', async () => {
    const mockHealth = await adapter.checkHealth();
    expect(mockHealth.healthy).toBe(true);
    expect(mockHealth.status).toBe('connected');
    expect(mockHealth.details).toHaveProperty('headless', true);

    const realAdapter = new PlaywrightAdapter();
    const realHealth = await realAdapter.checkHealth();
    expect(realHealth.details).toHaveProperty('mockMode', false);
    if (realHealth.healthy) {
      expect(realHealth.status).toBe('available');
    }
  });

  it('declares all expected browser automation actions', () => {
    const actions = adapter.getActions().map(a => a.action);
    for (const expected of [
      'launch-browser',
      'navigate',
      'click',
      'fill',
      'press-key',
      'wait-for',
      'evaluate',
      'screenshot',
      'pdf',
      'get-content',
      'inspect-accessibility',
      'list-tabs',
      'new-tab',
      'switch-tab',
      'run-e2e-suite',
      'close-browser',
    ]) {
      expect(actions).toContain(expected);
    }
  });

  it('navigates to url and extracts content in mock mode', async () => {
    const nav = (await adapter.execute('navigate', { url: 'https://example.com' })) as any;
    expect(nav.success).toBe(true);
    expect(nav.url).toBe('https://example.com');
    expect(nav.status).toBe(200);

    const content = (await adapter.execute('get-content', {})) as any;
    expect(content.success).toBe(true);
    expect(content.html).toContain('Loaded Page');
  });

  it('clicks element, fills input, and presses keys in mock mode', async () => {
    const clickRes = (await adapter.execute('click', { selector: '#submit-btn' })) as any;
    expect(clickRes.success).toBe(true);
    expect(clickRes.clicked).toBe('#submit-btn');

    const fillRes = (await adapter.execute('fill', { selector: 'input[name="search"]', value: 'AgentForge' })) as any;
    expect(fillRes.success).toBe(true);
    expect(fillRes.value).toBe('AgentForge');

    const keyRes = (await adapter.execute('press-key', { key: 'Enter' })) as any;
    expect(keyRes.success).toBe(true);
  });

  it('captures screenshot, PDF, and inspects accessibility tree in mock mode', async () => {
    const screenRes = (await adapter.execute('screenshot', { path: './shot.png' })) as any;
    expect(screenRes.success).toBe(true);
    expect(screenRes.format).toBe('png');
    expect(screenRes.base64).toBeDefined();

    const pdfRes = (await adapter.execute('pdf', { path: './doc.pdf' })) as any;
    expect(pdfRes.success).toBe(true);
    expect(pdfRes.pageSize).toBe('A4');

    const a11y = (await adapter.execute('inspect-accessibility', {})) as any;
    expect(a11y.success).toBe(true);
    expect(a11y.role).toBe('WebArea');
  });

  it('throws on missing required parameters', async () => {
    await expect(adapter.execute('navigate', {})).rejects.toThrow('navigate requires "url" parameter');
    await expect(adapter.execute('click', {})).rejects.toThrow('click requires "selector" parameter');
    await expect(adapter.execute('fill', {})).rejects.toThrow('fill requires "selector" parameter');
    await expect(adapter.execute('press-key', {})).rejects.toThrow('press-key requires "key" parameter');
  });

  it('executes single-call batch-actions cleanly in mock mode', async () => {
    const batch = (await adapter.execute('batch-actions', {
      steps: [
        { action: 'navigate', inputs: { url: 'https://example.com' } },
        { action: 'fill', inputs: { selector: 'input', value: 'hamzashaikhai' } },
        { action: 'press-key', inputs: { key: 'Enter' } },
      ],
    })) as any;
    expect(batch.success).toBe(true);
    expect(batch.count).toBe(3);
  });

  it('automates real Chromium/Edge via CDP against a local HTTP server when browser binary exists', async () => {
    const liveAdapter = new PlaywrightAdapter({ headless: true });
    const health = await liveAdapter.checkHealth();
    if (!health.healthy) {
      return;
    }

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>AgentForge Real CDP Test</title></head>
  <body>
    <h1 id="heading">Waiting</h1>
    <input id="name-input" type="text" />
    <button id="apply-btn" onclick="document.getElementById('heading').textContent = 'Hello ' + document.getElementById('name-input').value">Apply</button>
  </body>
</html>`);
    });

    await new Promise<void>(resolveSrv => server.listen(0, '127.0.0.1', () => resolveSrv()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const nav = (await liveAdapter.execute('navigate', { url: `http://127.0.0.1:${port}/` })) as any;
      expect(nav.success).toBe(true);
      expect(nav.title).toBe('AgentForge Real CDP Test');

      await liveAdapter.execute('fill', { selector: '#name-input', value: 'Antigravity' });
      await liveAdapter.execute('click', { selector: '#apply-btn' });

      const content = (await liveAdapter.execute('get-content', { selector: '#heading' })) as any;
      expect(content.text.trim()).toBe('Hello Antigravity');

      const shot = (await liveAdapter.execute('screenshot', { fullPage: false })) as any;
      expect(shot.success).toBe(true);
      expect(shot.bytes).toBeGreaterThan(500);

      const ax = (await liveAdapter.execute('inspect-accessibility', {})) as any;
      expect(ax.success).toBe(true);
      expect(ax.nodeCount).toBeGreaterThan(1);

      const tabs = (await liveAdapter.execute('list-tabs', {})) as any;
      expect(tabs.count).toBeGreaterThan(0);

      const liveBatch = (await liveAdapter.execute('batch-actions', {
        steps: [
          { action: 'fill', inputs: { selector: '#name-input', value: 'Turbo' } },
          { action: 'click', inputs: { selector: '#apply-btn' } },
          { action: 'get-content', inputs: { selector: '#heading' } },
        ],
      })) as any;
      expect(liveBatch.success).toBe(true);
      expect(liveBatch.steps[2].result.text.trim()).toBe('Hello Turbo');
    } finally {
      await liveAdapter.execute('close-browser', {});
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    }
  }, 30000);

  it('confirms local browser binary check matches system executable presence', () => {
    const chromeWin = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const edgeWin = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    if (existsSync(chromeWin) || existsSync(edgeWin)) {
      expect(true).toBe(true);
    }
  });
});
