/**
 * AgentForge Desktop & Computer Control Bridge Adapter
 *
 * Equips Google Antigravity with OS-level screen capture, cursor tracking,
 * mouse/keyboard scan-code control, window/process management, app & game launching,
 * browser URL launching, and gated system power actions.
 */

import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BaseIntegrationAdapter, AdapterHealthResult, AdapterActionDefinition } from './base-adapter.js';

export interface ScreenDimensions {
  width: number;
  height: number;
  virtualWidth: number;
  virtualHeight: number;
}

export interface CursorPosition {
  x: number;
  y: number;
}

export interface WindowInfo {
  title: string;
  hwnd?: number;
  processId?: number;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

const ADAPTER_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(ADAPTER_DIR, '..', '..');

function resolveDefaultScriptPath(): string {
  const packageCandidate = join(PACKAGE_ROOT, 'scripts', 'desktop_engine.py');
  if (existsSync(packageCandidate)) {
    return packageCandidate;
  }
  const cwdCandidate = join(process.cwd(), 'scripts', 'desktop_engine.py');
  if (existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  return packageCandidate;
}

export class DesktopControlAdapter extends BaseIntegrationAdapter {
  readonly name = 'desktop-control';
  readonly displayName = 'Desktop & Computer Control Bridge';
  readonly description =
    'Full OS-level desktop automation: high-DPI screen capture, scan-code mouse/keyboard control for apps and games, window & process management, app/URL launching, and gated system power control.';
  readonly version = '1.0.0';
  readonly category = 'development';

  private scriptPath: string;
  private screenshotsDir: string;
  private mockMode: boolean;

  // Mock state used ONLY when mockMode: true is explicitly requested (unit tests / CI)
  private simulatedScreen: ScreenDimensions = { width: 1920, height: 1080, virtualWidth: 1920, virtualHeight: 1080 };
  private simulatedCursor: CursorPosition = { x: 500, y: 300 };
  private simulatedActiveWindow: WindowInfo = {
    title: 'Google Antigravity - Project Workspace',
    hwnd: 1024,
    processId: 4096,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  };

  constructor(options?: { scriptPath?: string; screenshotsDir?: string; mockMode?: boolean }) {
    super();
    this.scriptPath = options?.scriptPath || resolveDefaultScriptPath();
    this.screenshotsDir = options?.screenshotsDir || join(PACKAGE_ROOT, 'downloads', 'screenshots');
    this.mockMode = Boolean(options?.mockMode);
  }

  getScriptPath(): string {
    return this.scriptPath;
  }

  async checkHealth(): Promise<AdapterHealthResult> {
    if (this.mockMode) {
      return {
        healthy: true,
        status: 'connected',
        message: 'Desktop control running in explicit mock mode',
        details: { platform: process.platform, scriptPath: this.scriptPath, mockMode: true },
      };
    }

    if (!existsSync(this.scriptPath)) {
      return {
        healthy: false,
        status: 'error',
        message: `Native desktop engine script missing at ${this.scriptPath}`,
        details: { platform: process.platform, scriptPath: this.scriptPath, mockMode: false },
      };
    }

    try {
      const screenInfo = await this.executeNative('get-screen-info', {});
      const desktopAccessible = screenInfo.desktopAccessible !== false;
      return {
        healthy: true,
        status: 'connected',
        message: desktopAccessible
          ? 'Native desktop control engine operational'
          : 'Native desktop engine reachable, but no windows visible (process may run in an isolated desktop sandbox)',
        details: {
          platform: process.platform,
          scriptPath: this.scriptPath,
          desktopAccessible,
          screen: screenInfo.screen,
          warning: screenInfo.warning,
          mockMode: false,
        },
      };
    } catch (err) {
      return {
        healthy: false,
        status: 'error',
        message: `Native desktop engine failed: ${(err as Error).message}`,
        details: { platform: process.platform, scriptPath: this.scriptPath, mockMode: false },
      };
    }
  }

  getActions(): AdapterActionDefinition[] {
    return [
      {
        action: 'take-screenshot',
        description: 'Capture high-DPI desktop screenshot with cursor coordinates and active window info (PNG base64 and saved path)',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'get-screen-size',
        description: 'Retrieve primary and virtual monitor dimensions, cursor coordinates, and desktop accessibility status',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'mouse-move',
        description: 'Move mouse cursor to target coordinates (x, y) with optional smooth movement interpolation',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'mouse-move-relative',
        description: 'Move mouse cursor relatively by (dx, dy) counts via SendInput for 3D games and camera look',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'mouse-click',
        description: 'Click mouse at specified coordinates (left, right, middle, double-click) with optional holdMs',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'mouse-drag',
        description: 'Drag mouse from source coordinates to destination coordinates',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'mouse-scroll',
        description: 'Scroll mouse wheel up or down by specified amount',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'keyboard-type',
        description: 'Type text string into currently active window using Unicode keystrokes',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'keyboard-press',
        description: 'Press a specific key with modifiers, holdMs duration, and optional DirectInput scanCodeMode for games',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'keyboard-shortcut',
        description: 'Execute keyboard shortcut combo (e.g. ctrl+c, alt+tab, win+r, ctrl+shift+esc)',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'get-active-window',
        description: 'Inspect active foreground window title, process ID, and boundary rectangle',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'focus-window',
        description: 'Find visible window matching title substring or hwnd and bring it to foreground',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'window-control',
        description: 'Control an application window (focus, minimize, maximize, restore, close)',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'close-window',
        description: 'Close a window by title/hwnd or forcefully terminate a process by PID',
        permissionLevel: 'destructive',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'list-windows',
        description: 'Enumerate all visible top-level application windows on the desktop',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'list-processes',
        description: 'Enumerate running desktop applications, browsers, games, and processes',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'launch-app',
        description: 'Launch any desktop application, executable, Start Menu shortcut, or game launcher/Steam URI',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'open-url',
        description: 'Open a URL in Chrome, Edge, or default browser (supports newWindow, appMode, remoteDebuggingPort)',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'power-action',
        description: 'Execute system power control (lock, sleep, hibernate, restart, shutdown, cancel-shutdown) — requires explicit approval',
        permissionLevel: 'destructive',
        sideEffects: true,
        requiresApproval: true,
      },
      {
        action: 'overlay-show',
        description: 'Show or update the persistent click-through desktop HUD overlay (status pill, border, click reticle)',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'overlay-update',
        description: 'Update the live status phase or "Thinking..." message shown in the desktop HUD overlay',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'overlay-hide',
        description: 'Hide and close the persistent desktop HUD overlay',
        permissionLevel: 'local-write',
        sideEffects: true,
        requiresApproval: false,
      },
      {
        action: 'overlay-status',
        description: 'Check whether the desktop HUD overlay daemon is running and inspect current phase state',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'wait',
        description: 'Wait specified milliseconds cleanly inside a batch macro sequence',
        permissionLevel: 'read',
        sideEffects: false,
        requiresApproval: false,
      },
      {
        action: 'batch-actions',
        description: 'Execute a superfast multi-step desktop macro (open-url, focus, click, type, screenshot) in one atomic call with targetWindow safety lock and live step trail',
        permissionLevel: 'external-write',
        sideEffects: true,
        requiresApproval: true,
      },
    ];
  }

  private async executeNative(action: string, inputs: Record<string, unknown>): Promise<any> {
    if (this.mockMode) {
      return this.executeMock(action, inputs);
    }

    if (!existsSync(this.scriptPath)) {
      throw new Error(
        `Desktop engine script not found at "${this.scriptPath}". Ensure scripts/desktop_engine.py is installed.`,
      );
    }

    const pythonCmd = process.env.AGENTFORGE_PYTHON || 'python';
    return new Promise((resolvePromise, rejectPromise) => {
      const payload = JSON.stringify({ action, inputs });
      const proc = spawn(pythonCmd, [this.scriptPath], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      proc.stdout.on('data', chunk => {
        stdout += chunk.toString('utf-8');
      });

      proc.stderr.on('data', chunk => {
        stderr += chunk.toString('utf-8');
      });

      proc.on('error', err => {
        rejectPromise(new Error(`Failed to start Python desktop engine (${pythonCmd}): ${err.message}`));
      });

      proc.on('close', code => {
        try {
          const parsed = JSON.parse(stdout);
          if (code !== 0 || parsed?.success === false) {
            rejectPromise(new Error(parsed?.error || stderr || `Desktop engine exited with code ${code}`));
            return;
          }
          resolvePromise(parsed);
        } catch {
          rejectPromise(
            new Error(
              `Desktop engine exited with code ${code}: ${stderr.trim() || stdout.trim() || 'no output'}`,
            ),
          );
        }
      });

      proc.stdin.write(payload);
      proc.stdin.end();
    });
  }

  private executeMock(action: string, inputs: Record<string, unknown>): any {
    switch (action) {
      case 'get-screen-size':
      case 'get-screen-info':
        return {
          success: true,
          screen: this.simulatedScreen,
          cursor: this.simulatedCursor,
          activeWindow: this.simulatedActiveWindow,
          desktopAccessible: true,
        };

      case 'take-screenshot': {
        const dummyBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        return {
          success: true,
          width: this.simulatedScreen.width,
          height: this.simulatedScreen.height,
          format: 'png',
          cursor: this.simulatedCursor,
          activeWindow: this.simulatedActiveWindow,
          base64: dummyBase64,
          savedPath: inputs.savePath ? String(inputs.savePath) : null,
        };
      }

      case 'mouse-move': {
        const prev = { ...this.simulatedCursor };
        const x = Math.max(0, Math.min(Number(inputs.x || 0), this.simulatedScreen.width - 1));
        const y = Math.max(0, Math.min(Number(inputs.y || 0), this.simulatedScreen.height - 1));
        this.simulatedCursor = { x, y };
        return { success: true, previous: prev, current: this.simulatedCursor };
      }

      case 'mouse-move-relative': {
        const dx = Number(inputs.dx || 0);
        const dy = Number(inputs.dy || 0);
        this.simulatedCursor = {
          x: Math.max(0, Math.min(this.simulatedCursor.x + dx, this.simulatedScreen.width - 1)),
          y: Math.max(0, Math.min(this.simulatedCursor.y + dy, this.simulatedScreen.height - 1)),
        };
        return { success: true, dx, dy, current: this.simulatedCursor };
      }

      case 'mouse-click': {
        const btn = String(inputs.button || 'left');
        const count = Number(inputs.clickCount || 1);
        if (inputs.x !== undefined && inputs.y !== undefined) {
          this.simulatedCursor = {
            x: Math.max(0, Math.min(Number(inputs.x), this.simulatedScreen.width - 1)),
            y: Math.max(0, Math.min(Number(inputs.y), this.simulatedScreen.height - 1)),
          };
        }
        return { success: true, button: btn, clickCount: count, cursor: this.simulatedCursor };
      }

      case 'mouse-drag': {
        const from = { x: Number(inputs.fromX || 0), y: Number(inputs.fromY || 0) };
        const to = { x: Number(inputs.toX || 0), y: Number(inputs.toY || 0) };
        this.simulatedCursor = to;
        return { success: true, from, to, cursor: this.simulatedCursor };
      }

      case 'mouse-scroll':
        return { success: true, amount: Number(inputs.amount || 1), direction: String(inputs.direction || 'up') };

      case 'keyboard-type':
        return {
          success: true,
          charactersTyped: String(inputs.text || '').length,
          typedText: String(inputs.text || ''),
        };

      case 'keyboard-press':
        return {
          success: true,
          key: String(inputs.key || 'enter'),
          holdMs: Number(inputs.holdMs || 30),
          modifiers: [
            inputs.ctrl && 'ctrl',
            inputs.alt && 'alt',
            inputs.shift && 'shift',
            inputs.win && 'win',
          ].filter(Boolean),
        };

      case 'keyboard-shortcut':
        return { success: true, shortcut: String(inputs.shortcut || '') };

      case 'get-active-window':
        return { success: true, window: this.simulatedActiveWindow };

      case 'focus-window': {
        const title = String(inputs.title || '');
        this.simulatedActiveWindow.title = title || this.simulatedActiveWindow.title;
        return { success: true, focused: true, activeWindow: this.simulatedActiveWindow };
      }

      case 'window-control':
        return {
          success: true,
          found: true,
          title: String(inputs.title || this.simulatedActiveWindow.title),
          operation: String(inputs.operation || 'focus'),
        };

      case 'close-window':
        return {
          success: true,
          closed: true,
          title: String(inputs.title || this.simulatedActiveWindow.title),
        };

      case 'list-windows':
        return {
          success: true,
          count: 2,
          windows: [
            this.simulatedActiveWindow,
            {
              title: 'Visual Studio Code',
              hwnd: 2048,
              processId: 8192,
              bounds: { x: 100, y: 100, width: 1400, height: 900 },
            },
          ],
        };

      case 'list-processes':
        return {
          success: true,
          count: 2,
          processes: [
            { name: 'chrome.exe', pid: 1001, memory: '250 MB' },
            { name: 'Code.exe', pid: 8192, memory: '420 MB' },
          ],
        };

      case 'launch-app': {
        const target = String(inputs.target || '');
        if (!target) throw new Error('launch-app requires "target"');
        return { success: true, launched: target, method: 'mock', pid: 9001 };
      }

      case 'open-url': {
        const url = String(inputs.url || '');
        if (!url) throw new Error('open-url requires "url"');
        return { success: true, url, browser: String(inputs.browser || 'default'), pid: 9002 };
      }

      case 'power-action': {
        const op = String(inputs.operation || inputs.actionType || '');
        if (!op) throw new Error('power-action requires "operation"');
        return { success: true, operation: op, simulated: true };
      }

      case 'overlay-show':
      case 'overlay-update':
        return {
          success: true,
          visible: true,
          state: {
            active: true,
            phase: String(inputs.phase || 'THINKING').toUpperCase(),
            detail: String(inputs.detail || 'AgentForge control active'),
          },
        };

      case 'overlay-hide':
        return { success: true, hidden: true };

      case 'overlay-status':
        return { success: true, running: false, pid: null, aborted: false, state: null };

      case 'wait':
        return { success: true, waitedMs: Number(inputs.waitMs || 100) };

      case 'batch-actions': {
        const steps = Array.isArray(inputs.steps) ? (inputs.steps as Array<{ action: string; inputs?: Record<string, unknown> }>) : [];
        if (steps.length === 0) throw new Error('batch-actions requires non-empty "steps" array');
        const stepResults = [];
        for (let i = 0; i < steps.length; i++) {
          const s = steps[i];
          if (s.action === 'power-action' || s.action === 'close-window' || s.action === 'batch-actions') {
            throw new Error(`Action "${s.action}" is not allowed inside batch-actions`);
          }
          const result = this.executeMock(s.action, { ...(s.inputs || {}), ...(inputs.targetWindow ? { targetWindow: inputs.targetWindow } : {}) });
          stepResults.push({ step: i + 1, action: s.action, durationMs: 1, result });
        }
        return { success: true, count: stepResults.length, totalDurationMs: stepResults.length, steps: stepResults };
      }

      default:
        throw new Error(`Unknown desktop-control action: ${action}`);
    }
  }

  async execute(action: string, inputs: Record<string, unknown>): Promise<unknown> {
    if (action === 'mouse-move' || action === 'mouse-click') {
      const x = inputs.x !== undefined ? Number(inputs.x) : undefined;
      const y = inputs.y !== undefined ? Number(inputs.y) : undefined;
      if (x === 0 && y === 0 && inputs.failSafeAbort === true) {
        throw new Error('Desktop automation emergency fail-safe triggered at coordinate (0, 0). Execution aborted.');
      }
    }

    // Never allow window-control to silently close a window; force close-window destructive route
    if (action === 'window-control' && String(inputs.operation || '').toLowerCase() === 'close') {
      throw new Error('Use destructive action "close-window" instead of "window-control" with operation="close".');
    }

    if (action === 'take-screenshot') {
      if (!this.mockMode) {
        await mkdir(this.screenshotsDir, { recursive: true });
      }
      if (!inputs.savePath) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        inputs = { ...inputs, savePath: join(this.screenshotsDir, `screen_${timestamp}.png`) };
      }
    }

    if (inputs.noOverlay === undefined && process.env.AGENTFORGE_NO_OVERLAY === '1') {
      inputs = { ...inputs, noOverlay: true };
    }

    if (action === 'get-screen-size') {
      return this.executeNative('get-screen-info', inputs);
    }

    return this.executeNative(action, inputs);
  }
}
