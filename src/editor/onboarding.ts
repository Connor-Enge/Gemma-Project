// Vertical B — first-run onboarding.
// See delivery-plan-three-verticals.md §5.1 Week 7.
//
// Four checks that drive a walkthrough (see package.json contributes.walkthroughs):
//   1. Endpoint reachable
//   2. Model loaded
//   3. Permission mode picked
//   4. Persona picked (optional)
//
// maybeShowOnboarding runs at activation and opens the walkthrough for a
// first-time user. Each check also has its own command so users can re-run
// it via the command palette.

import * as vscode from 'vscode';
import { listModels, type ApiStyle } from '../gemmaClient';
import { PERSONAS } from '../skills/personas';

const SHOWN_KEY = 'gemmaChatExp.onboardingShown';
const WALKTHROUGH_ID = 'local.gemma-agent.welcome';

export async function maybeShowOnboarding(ctx: vscode.ExtensionContext): Promise<void> {
  if (ctx.globalState.get<boolean>(SHOWN_KEY)) return;
  await ctx.globalState.update(SHOWN_KEY, true);
  // Fire-and-forget. If the walkthrough hasn't been registered (edge case on
  // very old VS Code) this will simply show a warning the user can dismiss.
  try {
    await vscode.commands.executeCommand(
      'workbench.action.openWalkthrough',
      WALKTHROUGH_ID,
      false
    );
  } catch {
    vscode.window.showInformationMessage(
      'Gemma Agent: run "Gemma Chat: Onboarding" from the command palette to set up your endpoint and model.'
    );
  }
}

export async function resetOnboarding(ctx: vscode.ExtensionContext): Promise<void> {
  await ctx.globalState.update(SHOWN_KEY, undefined);
  vscode.window.showInformationMessage(
    'Gemma onboarding flag cleared — it will open again on next activation.'
  );
}

// ---------- Individual steps ----------

export async function checkEndpoint(): Promise<boolean> {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const endpoint = cfg.get<string>('endpoint', 'http://localhost:11434');
  const apiStyle = cfg.get<ApiStyle>('apiStyle', 'ollama');
  try {
    // Reuse listModels as a liveness probe — if it returns, the endpoint is up.
    const apiKey = cfg.get<string>('apiKey') || undefined;
    await listModels(endpoint, apiStyle, apiKey);
    vscode.window.showInformationMessage(
      `Endpoint OK: ${endpoint} (${apiStyle}).`
    );
    return true;
  } catch (e) {
    const msg = (e as Error).message || String(e);
    const action = await vscode.window.showWarningMessage(
      `Endpoint check failed (${endpoint}): ${msg}`,
      'Open Settings',
      'Edit Endpoint'
    );
    if (action === 'Open Settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'gemmaChatExp.endpoint');
    } else if (action === 'Edit Endpoint') {
      const next = await vscode.window.showInputBox({
        prompt: 'New endpoint base URL',
        value: endpoint,
        ignoreFocusOut: true
      });
      if (next) {
        await cfg.update('endpoint', next, vscode.ConfigurationTarget.Global);
      }
    }
    return false;
  }
}

export async function checkModel(): Promise<boolean> {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const endpoint = cfg.get<string>('endpoint', 'http://localhost:11434');
  const apiStyle = cfg.get<ApiStyle>('apiStyle', 'ollama');
  const apiKey = cfg.get<string>('apiKey') || undefined;
  const configured = cfg.get<string>('model', '');
  let models: string[] = [];
  try {
    models = await listModels(endpoint, apiStyle, apiKey);
  } catch (e) {
    vscode.window.showErrorMessage(`Cannot list models: ${(e as Error).message}`);
    return false;
  }
  if (!models.length) {
    vscode.window.showWarningMessage(
      'The endpoint returned no models. Pull one (e.g. `ollama pull gemma3:4b`) and retry.'
    );
    return false;
  }
  if (configured && models.includes(configured)) {
    vscode.window.showInformationMessage(`Model "${configured}" is loaded and available.`);
    return true;
  }
  const pick = await vscode.window.showQuickPick(models, {
    placeHolder: `Select the model for gemmaChatExp.model (current: ${configured || 'unset'})`,
    ignoreFocusOut: true
  });
  if (!pick) return false;
  await cfg.update('model', pick, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Model set to "${pick}".`);
  return true;
}

export async function pickPermissionMode(): Promise<boolean> {
  const choices: Array<{ label: string; detail: string; value: 'approve-all' | 'auto-safe' | 'yolo' }> = [
    { label: 'approve-all', detail: 'Ask for approval on every tool call. Safest default.', value: 'approve-all' },
    { label: 'auto-safe',   detail: 'Auto-approve read-only operations. Prompt for writes.', value: 'auto-safe' },
    { label: 'yolo',        detail: 'Never prompt. Destructive — only with full-workspace git cleanliness.', value: 'yolo' }
  ];
  const pick = await vscode.window.showQuickPick(
    choices.map(c => ({ label: c.label, detail: c.detail })),
    { placeHolder: 'Choose permission mode for the agent', ignoreFocusOut: true }
  );
  if (!pick) return false;
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  await cfg.update('agent.permissionMode', pick.label, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Permission mode set to "${pick.label}".`);
  return true;
}

export async function pickPersona(): Promise<boolean> {
  // Built from C's canonical persona registry (src/skills/personas.ts). Each
  // persona carries a `defaultEnabled` domain set that we write alongside
  // `activePersona` so the router's enabledDomains pool matches the picked
  // mode right away.
  interface Item extends vscode.QuickPickItem {
    personaId?: string;
    custom?: boolean;
    skip?: boolean;
  }
  const items: Item[] = [
    { label: 'Skip', description: 'Leave persona and enabled domains unchanged.', skip: true },
    ...PERSONAS.map<Item>(p => ({
      label: p.label,
      description: p.id,
      detail: p.description,
      personaId: p.id
    })),
    { label: 'Custom…', description: 'Enter a free-form persona id (no default-enabled domains).', custom: true }
  ];
  const pick = await vscode.window.showQuickPick(items, {
    placeHolder: 'Optional persona — biases which skills surface first.',
    ignoreFocusOut: true,
    matchOnDescription: true,
    matchOnDetail: true
  });
  if (!pick) return false;

  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  if (pick.skip) {
    vscode.window.showInformationMessage('Persona left unchanged.');
    return true;
  }
  if (pick.custom) {
    const typed = await vscode.window.showInputBox({
      prompt: 'Custom persona id (saved to gemmaChatExp.skills.activePersona)',
      placeHolder: 'e.g. mobile-dev',
      ignoreFocusOut: true
    });
    if (typed == null) return false;
    await cfg.update('skills.activePersona', typed.trim(), vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(
      typed.trim() ? `Persona set to "${typed.trim()}" (custom — no default-enabled domains written).` : 'Persona cleared.'
    );
    return true;
  }

  const spec = PERSONAS.find(p => p.id === pick.personaId);
  if (!spec) return false;
  await cfg.update('skills.activePersona', spec.id, vscode.ConfigurationTarget.Global);
  await cfg.update('skills.enabledDomains', [...spec.defaultEnabled], vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(
    `Persona "${spec.label}" set · enabled ${spec.defaultEnabled.length} domain${spec.defaultEnabled.length === 1 ? '' : 's'}.`
  );
  return true;
}

// Umbrella command: walks the user through all four checks sequentially.
export async function runOnboarding(): Promise<void> {
  const endpointOk = await checkEndpoint();
  if (!endpointOk) return;
  const modelOk = await checkModel();
  if (!modelOk) return;
  await pickPermissionMode();
  await pickPersona();
  vscode.window.showInformationMessage('Onboarding complete. Try asking Gemma a question.');
}
