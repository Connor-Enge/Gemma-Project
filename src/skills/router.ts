// Contract §3 — Router (C provides, A calls). See contracts.md §3.
//
// The router picks the best skill (and its domain) for a user message. The
// implementation is deliberately hybrid:
//
//   1. If `configureRouter()` has been given a RouterBridge AND the bridge is
//      alive AND a remote call returns a decision with confidence above the
//      accept threshold, use it.
//   2. Otherwise fall back to rule-based keyword scoring against the loaded
//      skills' `trigger-phrases` and `priority`.
//
// Rule (2) is the load-bearing path for V1 — the FunctionGemma-270M remote
// path is an optimization, not a dependency. `route()` MUST always resolve.
// Per contract, on total failure we return a neutral decision with domain=null
// and confidence=0 so callers never have to handle a reject.

import type { ChatMessage } from '../types';
import type { SkillRecord } from './loader';
import { domainOf } from './loader';
import type { RouterBridge } from './routerBridge';
import { scoreDomains, isKnownDomain } from './domains';
import { biasFor } from './personas';

export interface RouteDecision {
  domain: string | null;
  skillName: string | null;
  confidence: number;
  reason: string;
}

export interface RouteInput {
  message: string;
  recentMessages?: ChatMessage[];
  activePersona?: string;
  activeSkill?: string | null;
}

export interface RouterConfig {
  /** Currently-loaded skills (from loader.loadSkills). */
  skills: readonly SkillRecord[];
  /** Optional accelerator. Bridge failures silently fall back to rule-based. */
  bridge?: RouterBridge | null;
  /**
   * Domains the user has enabled. Empty/undefined = all. Honors
   * `gemmaChatExp.skills.enabledDomains`.
   */
  enabledDomains?: readonly string[];
  /** Confidence threshold below which rule-based still wins. Default 0.55. */
  remoteAcceptThreshold?: number;
  /** Score threshold below which we return null (no-match). Default 1.0. */
  ruleMinScore?: number;
}

let config: RouterConfig | null = null;

export function configureRouter(cfg: RouterConfig): void {
  config = cfg;
}

export function isRouterConfigured(): boolean {
  return config !== null;
}

export async function route(input: RouteInput): Promise<RouteDecision> {
  const cfg = config;
  if (!cfg) {
    return {
      domain: null,
      skillName: null,
      confidence: 0,
      reason: 'router not configured'
    };
  }

  const visibleSkills = filterByDomain(cfg.skills, cfg.enabledDomains);
  if (visibleSkills.length === 0) {
    return {
      domain: null,
      skillName: null,
      confidence: 0,
      reason: 'no skills match enabledDomains'
    };
  }

  // 1. Remote path (best-effort).
  const remote = await tryRemote(cfg, input, visibleSkills);
  if (remote) return remote;

  // 2. Hierarchical rule-based: shrink the candidate pool to the top
  // matching domains before scoring individual skills. Keeps routing fast
  // and stable as the catalog grows past the 28-skill V1.
  return hierarchicalRoute(input, visibleSkills, cfg.ruleMinScore ?? 1.0);
}

/**
 * Two-stage rule-based router:
 *   1. Domain classifier — score each domain by keyword overlap from
 *      `domains.ts`. Keep the top ≤ 3 domains.
 *   2. Skill scorer — run ruleBased() against just the skills in those
 *      domains (plus any domain-less skills as a fallback pool).
 *
 * When no domain scores, falls through to a flat ruleBased() pass so the
 * router still produces a decision.
 */
export function hierarchicalRoute(
  input: RouteInput,
  skills: readonly SkillRecord[],
  minScore = 1.0
): RouteDecision {
  const domainScores = scoreDomains(input.message);
  const topDomains = new Set(domainScores.slice(0, 3).map(d => d.domain));

  if (topDomains.size === 0) {
    // No domain signal — flat route.
    const flat = ruleBased(input, skills, minScore);
    return flat;
  }

  const pool = skills.filter(s => {
    const d = domainOf(s);
    if (d === null) return true; // domain-less skills always in pool
    return isKnownDomain(d) ? topDomains.has(d) : true;
  });

  const decision = ruleBased(input, pool, minScore);
  if (decision.skillName === null) {
    // Second-stage empty — try the full catalog before giving up.
    return ruleBased(input, skills, minScore);
  }

  // Annotate reason with the domain hop so traces are readable.
  const firstDomain = domainScores[0]?.domain;
  return {
    ...decision,
    reason: `domain=${firstDomain} → ${decision.reason}`
  };
}

// ---------------- rule-based ----------------

interface ScoredSkill {
  skill: SkillRecord;
  score: number;
  matchedPhrases: string[];
}

export function ruleBased(
  input: RouteInput,
  skills: readonly SkillRecord[],
  minScore = 1.0
): RouteDecision {
  const text = input.message.toLowerCase();
  const scored: ScoredSkill[] = [];
  const activeSkill = input.activeSkill ?? null;

  for (const skill of skills) {
    const matched: string[] = [];
    let score = 0;

    for (const phrase of skill.frontmatter.triggerPhrases) {
      if (containsPhrase(text, phrase.toLowerCase())) {
        matched.push(phrase);
        score += 1;
      }
    }
    if (matched.length === 0) continue;

    // Priority boost — high/medium/low = 1.5/1.0/0.6 multiplier.
    const priorityMult =
      skill.frontmatter.priority === 'high' ? 1.5
      : skill.frontmatter.priority === 'low' ? 0.6
      : 1.0;
    score *= priorityMult;

    // Sticky bonus — if the skill is already active, bias 20% toward staying
    // on it to avoid thrashing mid-conversation.
    if (activeSkill && activeSkill === skill.id) score *= 1.2;

    // Persona bias — user profile tilts the router toward the domains the
    // persona favors. Neutral (1.0x) when no persona is active.
    score *= biasFor(input.activePersona, domainOf(skill));

    scored.push({ skill, score, matchedPhrases: matched });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score < minScore) {
    return {
      domain: null,
      skillName: null,
      confidence: top ? Math.min(top.score / minScore, 0.4) : 0,
      reason: top
        ? `weak rule-based match: "${top.skill.id}" scored ${top.score.toFixed(2)} < ${minScore}`
        : 'no rule-based trigger-phrase match'
    };
  }

  // Confidence = top score scaled, capped at 0.95 (rule-based can't be certain).
  // If the runner-up is close, confidence decays further.
  const second = scored[1]?.score ?? 0;
  const margin = top.score - second;
  const raw = Math.min(top.score / 3, 0.95);
  const confidence = Math.max(0.5, raw - (second > 0 ? 0.15 : 0) + Math.min(margin * 0.05, 0.15));

  return {
    domain: domainOf(top.skill),
    skillName: top.skill.id,
    confidence: round3(Math.min(confidence, 0.95)),
    reason: `rule-based match on phrases: ${top.matchedPhrases.join(', ')}`
  };
}

function containsPhrase(text: string, phrase: string): boolean {
  if (!phrase) return false;
  // Word-boundary match for single-word phrases, with a small suffix
  // tolerance for English plurals / present participles — so "test"
  // matches "tests" and "testing" without matching "tester" or "airplane".
  // Multi-word phrases use strict substring.
  if (!/\s/.test(phrase)) {
    const re = new RegExp(`\\b${escapeRegex(phrase)}(s|es|ed|ing)?\\b`, 'i');
    return re.test(text);
  }
  return text.includes(phrase);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function filterByDomain(
  skills: readonly SkillRecord[],
  enabledDomains: readonly string[] | undefined
): SkillRecord[] {
  if (!enabledDomains || enabledDomains.length === 0) return [...skills];
  const allowed = new Set(enabledDomains);
  return skills.filter(s => {
    const d = domainOf(s);
    return d === null || allowed.has(d);
  });
}

// ---------------- remote (bridge) ----------------

interface RemoteRouteParams extends Record<string, unknown> {
  message: string;
  candidates: Array<{
    name: string;
    domain: string | null;
    description: string;
    triggerPhrases: string[];
    priority: string;
  }>;
  activePersona?: string;
  activeSkill?: string | null;
}

interface RemoteRouteResult {
  domain: string | null;
  skillName: string | null;
  confidence: number;
  reason: string;
}

async function tryRemote(
  cfg: RouterConfig,
  input: RouteInput,
  skills: readonly SkillRecord[]
): Promise<RouteDecision | null> {
  const bridge = cfg.bridge;
  if (!bridge || bridge.isPermanentlyUnavailable()) return null;

  const params: RemoteRouteParams = {
    message: input.message,
    candidates: skills.map(s => ({
      name: s.id,
      domain: domainOf(s),
      description: s.frontmatter.description,
      triggerPhrases: s.frontmatter.triggerPhrases,
      priority: s.frontmatter.priority
    })),
    activePersona: input.activePersona,
    activeSkill: input.activeSkill ?? null
  };

  const reply = await bridge.call<RemoteRouteResult>('route', params);
  if (!reply.ok) return null;

  const { skillName, domain, confidence, reason } = reply.result;
  const threshold = cfg.remoteAcceptThreshold ?? 0.55;
  if (confidence < threshold) return null;

  // Verify the skill the remote chose actually exists locally. If not,
  // degrade gracefully — stale router state is a real hazard.
  if (skillName && !skills.some(s => s.id === skillName)) return null;

  return {
    domain,
    skillName,
    confidence,
    reason: `remote: ${reason}`
  };
}
