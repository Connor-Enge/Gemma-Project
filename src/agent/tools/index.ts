// Entry point for registering the core tool set. Called once at extension activation
// after Vertical A's agent loop wires in. Third-party / skill tools register themselves
// separately via the public registerTool() API.

import { registerTool } from '../toolRegistry';
import { readFileTool } from './readFile';
import { writeFileTool } from './writeFile';
import { bashTool } from './bash';
import { finishTool } from './finish';
import { listDirTool } from './listDir';
import { editFileTool } from './editFile';
import { grepTool } from './grep';
import { activateSkillTool } from './activateSkill';

export const CORE_TOOLS = [
  readFileTool,
  writeFileTool,
  bashTool,
  finishTool,
  listDirTool,
  editFileTool,
  grepTool,
  activateSkillTool
] as const;

export function registerCoreTools(): void {
  for (const tool of CORE_TOOLS) {
    registerTool(tool);
  }
}

export {
  readFileTool,
  writeFileTool,
  bashTool,
  finishTool,
  listDirTool,
  editFileTool,
  grepTool,
  activateSkillTool
};
