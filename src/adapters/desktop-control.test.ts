import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DesktopControlAdapter } from './desktop-control.js';

describe('DesktopControlAdapter (Antigravity Computer & Desktop Control)', () => {
  let adapter: DesktopControlAdapter;

  beforeEach(() => {
    adapter = new DesktopControlAdapter({ mockMode: true });
  });

  it('resolves desktop_engine.py from package root regardless of process.cwd()', () => {
    const originalCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      const realAdapter = new DesktopControlAdapter();
      expect(existsSync(realAdapter.getScriptPath())).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it('refuses silent mock fallback when scriptPath is invalid in live mode', async () => {
    const brokenAdapter = new DesktopControlAdapter({ scriptPath: 'Z:\\nonexistent\\desktop_engine.py' });
    await expect(brokenAdapter.execute('list-windows', {})).rejects.toThrow('Desktop engine script not found');
    const health = await brokenAdapter.checkHealth();
    expect(health.healthy).toBe(false);
    expect(health.status).toBe('error');
  });

  it('exposes all 25 desktop, app, browser, gaming, power, batch, and overlay actions with safe permission tiers', () => {
    const actions = adapter.getActions();
    expect(actions.length).toBe(25);

    const actionNames = actions.map(a => a.action);
    for (const name of [
      'take-screenshot',
      'get-screen-size',
      'mouse-move',
      'mouse-move-relative',
      'mouse-click',
      'mouse-drag',
      'mouse-scroll',
      'keyboard-type',
      'keyboard-press',
      'keyboard-shortcut',
      'get-active-window',
      'focus-window',
      'window-control',
      'close-window',
      'list-windows',
      'list-processes',
      'launch-app',
      'open-url',
      'power-action',
      'overlay-show',
      'overlay-update',
      'overlay-hide',
      'overlay-status',
      'wait',
      'batch-actions',
    ]) {
      expect(actionNames).toContain(name);
    }

    expect(actions.find(a => a.action === 'take-screenshot')?.permissionLevel).toBe('read');
    expect(actions.find(a => a.action === 'launch-app')?.permissionLevel).toBe('external-write');
    expect(actions.find(a => a.action === 'launch-app')?.requiresApproval).toBe(true);
    expect(actions.find(a => a.action === 'open-url')?.requiresApproval).toBe(true);
    expect(actions.find(a => a.action === 'power-action')?.permissionLevel).toBe('destructive');
    expect(actions.find(a => a.action === 'power-action')?.requiresApproval).toBe(true);
    expect(actions.find(a => a.action === 'close-window')?.permissionLevel).toBe('destructive');
    expect(actions.find(a => a.action === 'close-window')?.requiresApproval).toBe(true);
  });

  it('reports healthy connectivity status', async () => {
    const health = await adapter.checkHealth();
    expect(health.healthy).toBe(true);
    expect(health.status).toBe('connected');
  });

  it('captures desktop screenshot with resolution, cursor position, and base64 data', async () => {
    const result = (await adapter.execute('take-screenshot', {})) as any;
    expect(result.success).toBe(true);
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.base64).toBeDefined();
    expect(result.cursor).toBeDefined();
    expect(result.activeWindow).toBeDefined();
  });

  it('retrieves screen dimensions and active window metadata', async () => {
    const result = (await adapter.execute('get-screen-size', {})) as any;
    expect(result.success).toBe(true);
    expect(result.screen.width).toBe(1920);
    expect(result.screen.height).toBe(1080);
    expect(result.activeWindow.title).toContain('Google Antigravity');
  });

  it('moves cursor absolutely and relatively for 3D camera control', async () => {
    const result = (await adapter.execute('mouse-move', { x: 800, y: 600 })) as any;
    expect(result.success).toBe(true);
    expect(result.current.x).toBe(800);
    expect(result.current.y).toBe(600);

    const clamped = (await adapter.execute('mouse-move', { x: 5000, y: 300 })) as any;
    expect(clamped.current.x).toBe(1919);

    const rel = (await adapter.execute('mouse-move-relative', { dx: -100, dy: 50 })) as any;
    expect(rel.success).toBe(true);
    expect(rel.current.x).toBe(1819);
    expect(rel.current.y).toBe(350);
  });

  it('executes mouse clicks, dragging, scrolling, and game-ready key presses', async () => {
    const leftClick = (await adapter.execute('mouse-click', { x: 400, y: 300, button: 'left' })) as any;
    expect(leftClick.success).toBe(true);
    expect(leftClick.clickCount).toBe(1);

    const doubleClick = (await adapter.execute('mouse-click', { button: 'left', clickCount: 2 })) as any;
    expect(doubleClick.clickCount).toBe(2);

    const drag = (await adapter.execute('mouse-drag', { fromX: 100, fromY: 100, toX: 500, toY: 500 })) as any;
    expect(drag.to.x).toBe(500);

    const scroll = (await adapter.execute('mouse-scroll', { amount: 5, direction: 'down' })) as any;
    expect(scroll.amount).toBe(5);

    const typed = (await adapter.execute('keyboard-type', { text: 'Hello Antigravity Desktop!' })) as any;
    expect(typed.charactersTyped).toBe('Hello Antigravity Desktop!'.length);

    const pressed = (await adapter.execute('keyboard-press', { key: 'w', holdMs: 250, scanCodeMode: true })) as any;
    expect(pressed.holdMs).toBe(250);

    const shortcut = (await adapter.execute('keyboard-shortcut', { shortcut: 'alt+tab' })) as any;
    expect(shortcut.shortcut).toBe('alt+tab');
  });

  it('supports app/game launching, browser URL opening, process listing, window control, and power-action', async () => {
    const procs = (await adapter.execute('list-processes', {})) as any;
    expect(procs.processes.length).toBeGreaterThan(0);

    const launched = (await adapter.execute('launch-app', { target: 'notepad.exe' })) as any;
    expect(launched.success).toBe(true);
    expect(launched.launched).toBe('notepad.exe');

    const opened = (await adapter.execute('open-url', { url: 'https://example.com', browser: 'chrome' })) as any;
    expect(opened.success).toBe(true);

    const minimized = (await adapter.execute('window-control', { operation: 'minimize', title: 'Google Antigravity' })) as any;
    expect(minimized.success).toBe(true);

    await expect(
      adapter.execute('window-control', { operation: 'close', title: 'Google Antigravity' }),
    ).rejects.toThrow('close-window');

    const power = (await adapter.execute('power-action', { operation: 'lock' })) as any;
    expect(power.success).toBe(true);
    expect(power.operation).toBe('lock');

    const shown = (await adapter.execute('overlay-show', { phase: 'THINKING', detail: 'Analyzing screen' })) as any;
    expect(shown.success).toBe(true);
    expect(shown.state.phase).toBe('THINKING');

    const hidden = (await adapter.execute('overlay-hide', {})) as any;
    expect(hidden.hidden).toBe(true);

    const batch = (await adapter.execute('batch-actions', {
      targetWindow: 'Chrome',
      steps: [
        { action: 'open-url', inputs: { url: 'https://google.com', incognito: true } },
        { action: 'mouse-click', inputs: { x: 960, y: 500 } },
        { action: 'keyboard-type', inputs: { text: 'hamzashaikhai', enterAfter: true } },
      ],
    })) as any;
    expect(batch.success).toBe(true);
    expect(batch.count).toBe(3);

    await expect(
      adapter.execute('batch-actions', {
        steps: [{ action: 'power-action', inputs: { operation: 'shutdown' } }],
      }),
    ).rejects.toThrow('not allowed inside batch-actions');
  });

  it('triggers emergency fail-safe when (0, 0) coordinate is encountered with failSafeAbort flag', async () => {
    await expect(
      adapter.execute('mouse-move', { x: 0, y: 0, failSafeAbort: true }),
    ).rejects.toThrow('Desktop automation emergency fail-safe triggered at coordinate (0, 0).');
  });
});
