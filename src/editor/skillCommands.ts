// Vertical B — skill install/uninstall UX.
// See integration-checklist.md §2.7.
//
// Thin UI layer over Vertical C's installSkill / uninstallSkill. Router is
// refreshed by re-running loadSkills + configureRouter (same shape the
// activation code path uses). Once C ships a canonical refreshRouter(), this
// file switches to calling that directly.

import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { getLogger } from '../log';
import {
  installSkill,
  uninstallSkill,
  type InstallOutcome
} from '../skills/install';
import {
  loadSkills,
  defaultRoots,
  type SkillRecord
} from '../skills/loader';
import { configureRouter } from '../skills/router';
import { getBridge } from '../skills/routerBridge';
import { setLoadedSkills, getLoadedSkills } from '../skills/registry';

function userSkillRoot(): string {
  return path.join(os.homedir(), '.config', 'gemma-agent', 'skills');
}

function auditorPath(extensionPath: string): string {
  return path.join(extensionPath, 'python', 'security', 'auditor.py');
}

// Re-load every skill source + push into the router. Called after any
// successful install/uninstall so the new catalog is live immediately.
async function refreshRouter(extensionPath: string): Promise<number> {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const roots = defaultRoots({
    repoRoot: extensionPath,
    homeDir: os.homedir(),
    workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  });
  const { skills, errors } = await loadSkills(roots);
  setLoadedSkills(skills);
  configureRouter({
    skills,
    bridge: getBridge(),
    enabledDomains: cfg.get<string[]>('skills.enabledDomains', [])
  });
  for (const e of errors) getLogger().child('skills').warn(`${e.dir}: ${e.message}`);
  return skills.length;
}

function describeOutcome(outcome: InstallOutcome): { level: 'info' | 'warn' | 'error'; text: string; detail?: string } {
  if (outcome.status === 'installed') {
    const findings = outcome.audit.findings.length;
    return {
      level: 'info',
      text: `Skill installed at ${outcome.installedPath}`,
      detail: findings > 0
        ? `Audit passed with ${findings} non-blocking finding${findings === 1 ? '' : 's'}.`
        : 'Audit passed with no findings.'
    };
  }
  if (outcome.status === 'blocked') {
    return {
      level: 'error',
      text: `Install blocked: ${outcome.reason}`,
      detail: outcome.audit
        ? outcome.audit.findings.map(f => `• ${f.reason}`).join('\n')
        : undefined
    };
  }
  // conflict
  return {
    level: 'warn',
    text: `A skill with this name is already installed at ${outcome.existingPath}`,
    detail: outcome.reason
  };
}

export async function runInstallSkillCommand(extensionPath: string): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Install Skill From Folder',
    title: 'Pick a skill directory (must contain SKILL.md)'
  });
  if (!picked || picked.length === 0) return;

  const source = picked[0].fsPath;
  const outcome = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Auditing "${path.basename(source)}"…` },
    async () => installSkill({
      source,
      userRoot: userSkillRoot(),
      auditorPath: auditorPath(extensionPath)
    })
  );

  // If there's a conflict, offer to overwrite.
  if (outcome.status === 'conflict') {
    const choice = await vscode.window.showWarningMessage(
      outcome.reason,
      'Overwrite',
      'Cancel'
    );
    if (choice !== 'Overwrite') return;
    const retry = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Re-installing "${path.basename(source)}"…` },
      async () => installSkill({
        source,
        userRoot: userSkillRoot(),
        auditorPath: auditorPath(extensionPath),
        overwrite: true
      })
    );
    await reportAndRefresh(retry, extensionPath);
    return;
  }
  await reportAndRefresh(outcome, extensionPath);
}

async function reportAndRefresh(outcome: InstallOutcome, extensionPath: string): Promise<void> {
  const msg = describeOutcome(outcome);
  if (outcome.status === 'installed') {
    const count = await refreshRouter(extensionPath);
    vscode.window.showInformationMessage(
      `${msg.text} · router sees ${count} skill${count === 1 ? '' : 's'}.`
    );
    return;
  }
  const showDetail = msg.detail
    ? await vscode.window.showErrorMessage(msg.text, 'Show Findings')
    : undefined;
  if (showDetail === 'Show Findings' && msg.detail) {
    const channel = getLogger();
    channel.show();
    channel.warn('Skill install blocked:\n' + msg.detail);
  } else if (msg.level === 'warn') {
    vscode.window.showWarningMessage(msg.text);
  } else if (msg.level === 'error' && !msg.detail) {
    vscode.window.showErrorMessage(msg.text);
  }
}

export async function runUninstallSkillCommand(extensionPath: string): Promise<void> {
  // Enumerate user-installed skills via the loaded catalog (origin='user').
  const userSkills: SkillRecord[] = getLoadedSkills().filter(s => s.origin === 'user');
  if (userSkills.length === 0) {
    vscode.window.showInformationMessage('No user-installed skills to uninstall.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    userSkills.map(s => ({
      label: s.frontmatter.name,
      description: s.frontmatter.description?.slice(0, 80) ?? '',
      detail: s.dir,
      skill: s
    })),
    { placeHolder: 'Select a user-installed skill to uninstall', ignoreFocusOut: true }
  );
  if (!picked) return;

  const confirm = await vscode.window.showWarningMessage(
    `Uninstall "${picked.label}"? This removes ${picked.detail}.`,
    { modal: true },
    'Uninstall'
  );
  if (confirm !== 'Uninstall') return;

  const result = await uninstallSkill({
    userRoot: userSkillRoot(),
    name: picked.skill.frontmatter.name
  });
  if (result.status === 'removed') {
    const count = await refreshRouter(extensionPath);
    vscode.window.showInformationMessage(
      `Uninstalled "${picked.label}" (removed ${result.removedPath}) · router sees ${count} skill${count === 1 ? '' : 's'}.`
    );
  } else {
    vscode.window.showWarningMessage(`Uninstall: skill "${picked.label}" not found in user root.`);
  }
}
