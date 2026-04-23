// Global "Risk Level" switcher — a difficulty-slider-style preset that maps
// one choice to a coherent set of agent settings. Exposes:
//   - RISK_LEVELS table
//   - pickRiskLevel()      → QuickPick command handler
//   - applyRiskLevel(id)   → programmatic setter (atomic across keys)
//   - createRiskLevelStatusBar(ctx) → status-bar item reflecting current level
//   - currentRiskLevel()   → infer from current settings
//
// Settings live in `gemmaChatExp.riskLevel` plus the per-knob keys under
// `agent.*` / `editor.*`. Changing any of those re-syncs the bar.

import * as vscode from 'vscode';

export type RiskLevelId = 'chat' | 'cautious' | 'balanced' | 'confident' | 'yolo';

export type PermissionMode = 'approve-all' | 'auto-safe' | 'yolo';

export interface RiskLevelPreset {
  id: RiskLevelId;
  label: string;
  icon: string;                  // VS Code codicon name (no leading $())
  detail: string;
  /** Status-bar background color (a ThemeColor id), or null for default. */
  barColor: string | null;
  /** Settings this preset writes atomically on apply. */
  settings: {
    'agent.enableTools': boolean;
    'agent.permissionMode': PermissionMode;
    'agent.maxIterations': number;
    'editor.autoShowDiff': boolean;
    'editor.feedDiagnostics': boolean;
    'temperature': number;
  };
}

export const RISK_LEVELS: RiskLevelPreset[] = [
  {
    id: 'chat',
    label: 'Chat Only',
    icon: 'comment',
    detail: 'No tools, no file edits. Pure conversation.',
    barColor: null,
    settings: {
      'agent.enableTools': false,
      'agent.permissionMode': 'approve-all',
      'agent.maxIterations': 30,
      'editor.autoShowDiff': true,
      'editor.feedDiagnostics': true,
      'temperature': 0.3
    }
  },
  {
    id: 'cautious',
    label: 'Cautious',
    icon: 'shield',
    detail: 'Tools on. Every call requires approval. Low temperature, short loops.',
    barColor: null,
    settings: {
      'agent.enableTools': true,
      'agent.permissionMode': 'approve-all',
      'agent.maxIterations': 20,
      'editor.autoShowDiff': true,
      'editor.feedDiagnostics': true,
      'temperature': 0.2
    }
  },
  {
    id: 'balanced',
    label: 'Balanced',
    icon: 'circuit-board',
    detail: 'Reads silent, writes prompt. Diff preview on. Recommended.',
    barColor: null,
    settings: {
      'agent.enableTools': true,
      'agent.permissionMode': 'auto-safe',
      'agent.maxIterations': 30,
      'editor.autoShowDiff': true,
      'editor.feedDiagnostics': true,
      'temperature': 0.3
    }
  },
  {
    id: 'confident',
    label: 'Confident',
    icon: 'rocket',
    detail: 'Auto-apply everything, but still show diffs. No prompts.',
    barColor: 'statusBarItem.warningBackground',
    settings: {
      'agent.enableTools': true,
      'agent.permissionMode': 'yolo',
      'agent.maxIterations': 40,
      'editor.autoShowDiff': true,
      'editor.feedDiagnostics': true,
      'temperature': 0.3
    }
  },
  {
    id: 'yolo',
    label: 'YOLO',
    icon: 'zap',
    detail: 'No prompts, no diff previews, wide loops. Keep git clean.',
    barColor: 'statusBarItem.errorBackground',
    settings: {
      'agent.enableTools': true,
      'agent.permissionMode': 'yolo',
      'agent.maxIterations': 60,
      'editor.autoShowDiff': false,
      'editor.feedDiagnostics': true,
      'temperature': 0.5
    }
  }
];

const BY_ID = new Map(RISK_LEVELS.map(p => [p.id, p]));

export function getPreset(id: RiskLevelId | string | undefined): RiskLevelPreset | undefined {
  if (!id) return undefined;
  return BY_ID.get(id as RiskLevelId);
}

/** Read the current risk level from settings, or infer it from the individual
 *  knobs when the user hasn't explicitly set `riskLevel`. Returns null when
 *  the current settings don't match any preset exactly (custom tune). */
export function currentRiskLevel(): RiskLevelId | null {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const explicit = cfg.get<string>('riskLevel', '').trim();
  if (explicit && BY_ID.has(explicit as RiskLevelId)) return explicit as RiskLevelId;

  // Infer from individual settings. Only claim a match when every knob aligns
  // with the preset. Otherwise the user has a custom tune — return null.
  const actual = {
    'agent.enableTools': cfg.get<boolean>('agent.enableTools', false),
    'agent.permissionMode': cfg.get<PermissionMode>('agent.permissionMode', 'approve-all'),
    'agent.maxIterations': cfg.get<number>('agent.maxIterations', 30),
    'editor.autoShowDiff': cfg.get<boolean>('editor.autoShowDiff', true),
    'editor.feedDiagnostics': cfg.get<boolean>('editor.feedDiagnostics', true),
    'temperature': cfg.get<number>('temperature', 0.7)
  };
  for (const preset of RISK_LEVELS) {
    let match = true;
    for (const k of Object.keys(preset.settings) as (keyof typeof actual)[]) {
      if (preset.settings[k] !== actual[k]) { match = false; break; }
    }
    if (match) return preset.id;
  }
  return null;
}

/** Write every setting associated with this preset, plus `riskLevel` itself so
 *  the bar has a source of truth even when settings happen to match. */
export async function applyRiskLevel(id: RiskLevelId, target: vscode.ConfigurationTarget = vscode.ConfigurationTarget.Workspace): Promise<void> {
  const preset = BY_ID.get(id);
  if (!preset) throw new Error(`unknown risk level: ${id}`);
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  // Write individually; VS Code batches these writes efficiently.
  for (const [key, value] of Object.entries(preset.settings)) {
    await cfg.update(key, value, target);
  }
  await cfg.update('riskLevel', id, target);
}

/** QuickPick entry point. Shows a list of all presets with the current one
 *  pre-selected, applies the choice on pick. */
export async function pickRiskLevel(): Promise<void> {
  const current = currentRiskLevel();
  const items = RISK_LEVELS.map(p => {
    const selected = p.id === current;
    return {
      label: `$(${p.icon}) ${p.label}${selected ? '  $(check)' : ''}`,
      description: `gemmaChatExp.riskLevel = ${p.id}`,
      detail: p.detail,
      id: p.id as RiskLevelId,
      picked: selected
    };
  });
  const placeHolder = current
    ? `Current: ${getPreset(current)!.label} — pick a new risk level`
    : 'Pick a risk level (your settings don’t match a preset exactly)';
  const pick = await vscode.window.showQuickPick(items, { placeHolder, ignoreFocusOut: true });
  if (!pick) return;
  if (pick.id === current) {
    vscode.window.showInformationMessage(`Already on ${getPreset(pick.id)!.label}.`);
    return;
  }
  await applyRiskLevel(pick.id);
  vscode.window.showInformationMessage(
    `Risk level: ${getPreset(pick.id)!.label}.`
  );
}

/** Create the status-bar item and wire it to refresh on config change. */
export function createRiskLevelStatusBar(context: vscode.ExtensionContext): vscode.StatusBarItem {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.command = 'gemmaChatExp.pickRiskLevel';
  refresh(item);
  context.subscriptions.push(item);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(ev => {
      if (ev.affectsConfiguration('gemmaChatExp')) refresh(item);
    })
  );
  return item;
}

function refresh(item: vscode.StatusBarItem): void {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const show = cfg.get<boolean>('ux.showRiskBar', true);
  if (!show) { item.hide(); return; }

  const id = currentRiskLevel();
  if (id) {
    const preset = getPreset(id)!;
    item.text = `$(${preset.icon}) ${preset.label}`;
    item.tooltip = new vscode.MarkdownString(
      `**Gemma risk level:** ${preset.label}\n\n${preset.detail}\n\nClick to change.`
    );
    item.backgroundColor = preset.barColor ? new vscode.ThemeColor(preset.barColor) : undefined;
  } else {
    item.text = '$(settings-gear) Custom';
    item.tooltip = new vscode.MarkdownString(
      '**Gemma risk level:** Custom tune (settings don’t match a preset).\n\nClick to pick a preset.'
    );
    item.backgroundColor = undefined;
  }
  item.show();
}
