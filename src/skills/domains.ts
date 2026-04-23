// 12-domain taxonomy — source of truth for hierarchical routing.
// See research doc §30. Router keywords are used as the first-stage
// domain classifier in hierarchicalRoute().
//
// Skills opt into a domain by sitting under `<root>/<domain>/<skill-name>/`
// in the filesystem. See loader.domainOf().

export interface DomainSpec {
  id: string;
  description: string;
  keywords: string[];
  /** True if users opt-in explicitly (e.g. regulatory). */
  optIn?: boolean;
}

export const DOMAINS: DomainSpec[] = [
  {
    id: 'engineering',
    description: 'Coding, debugging, testing, refactoring, deployment, code review.',
    keywords: ['code', 'function', 'bug', 'debug', 'crash', 'error',
               'refactor', 'rename', 'extract', 'test', 'deploy', 'build',
               'patch', 'diff', 'lint', 'typecheck', 'compile', 'api', 'endpoint',
               'migration', 'import', 'export', 'class', 'method', 'variable',
               '.ts', '.js', '.py', '.go', '.rs', '.tsx', '.jsx',
               'stack trace', 'implement', 'edit']
  },
  {
    id: 'product',
    description: 'Roadmaps, user stories, prioritization, requirements, PRDs.',
    keywords: ['roadmap', 'feature', 'user story', 'prioritize', 'requirements',
               'prd', 'mvp', 'launch plan', 'user research', 'persona']
  },
  {
    id: 'marketing',
    description: 'Blog posts, SEO, copy, launch campaigns, email sequences.',
    keywords: ['blog', 'seo', 'copy', 'campaign', 'landing page', 'brand',
               'audience', 'growth', 'email sequence', 'content']
  },
  {
    id: 'design',
    description: 'UI/UX design, mockups, posters, themes, brand assets.',
    keywords: ['design', 'poster', 'logo', 'mockup', 'ui', 'ux', 'typography',
               'colors', 'figma', 'theme']
  },
  {
    id: 'document',
    description: 'Word docs, PDFs, slide decks, spreadsheets, reports.',
    keywords: ['word doc', 'docx', 'pdf', 'slides', 'spreadsheet', 'report',
               'pptx', 'xlsx', 'deck']
  },
  {
    id: 'communication',
    description: 'Emails, memos, status updates, meeting summaries, slack.',
    keywords: ['email', 'memo', 'status update', 'announce', 'summarize',
               'slack', 'newsletter', 'draft']
  },
  {
    id: 'finance',
    description: 'Revenue, budgets, forecasts, SaaS metrics, pitch financials.',
    keywords: ['revenue', 'budget', 'forecast', 'mrr', 'arr', 'dcf', 'cash',
               'runway', 'expenses', 'valuation']
  },
  {
    id: 'strategy',
    description: 'OKRs, board decks, competitive analysis, vision docs.',
    keywords: ['strategy', 'okr', 'board', 'competitor', 'vision',
               'positioning', 'market']
  },
  {
    id: 'research',
    description: 'Web/academic research, comparisons, benchmarks, data analysis.',
    keywords: ['research', 'analyze', 'find out', 'compare', 'benchmark',
               'literature', 'survey', 'data analysis']
  },
  {
    id: 'regulatory',
    description: 'Compliance audits, GDPR, HIPAA, ISO standards.',
    keywords: ['compliance', 'audit', 'regulation', 'gdpr', 'hipaa',
               'iso', 'mdr', 'privacy'],
    optIn: true
  },
  {
    id: 'personal',
    description: 'Scheduling, journaling, travel, reading summaries, planning.',
    keywords: ['schedule', 'plan my day', 'personal', 'remind', 'journal',
               'travel', 'bookmarks']
  },
  {
    id: 'meta',
    description: 'Authoring skills, auditing skills, router training, agent self-improvement.',
    keywords: ['create skill', 'audit skill', 'test skill', 'new skill',
               'router train']
  }
];

const BY_ID = new Map(DOMAINS.map(d => [d.id, d]));

export function domainSpec(id: string): DomainSpec | undefined {
  return BY_ID.get(id);
}

export function isKnownDomain(id: string): boolean {
  return BY_ID.has(id);
}

/**
 * Score domains by keyword overlap with the message. Returns a sorted
 * list of (domain, score) — top entry is the first-stage pick.
 */
export function scoreDomains(message: string): Array<{ domain: string; score: number; matched: string[] }> {
  const text = message.toLowerCase();
  const out: Array<{ domain: string; score: number; matched: string[] }> = [];
  for (const d of DOMAINS) {
    const matched: string[] = [];
    for (const k of d.keywords) {
      if (containsKeyword(text, k)) matched.push(k);
    }
    if (matched.length > 0) {
      out.push({ domain: d.id, score: matched.length, matched });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function containsKeyword(text: string, k: string): boolean {
  if (!k) return false;
  if (!/\s/.test(k)) {
    const re = new RegExp(`\\b${escape(k)}\\b`, 'i');
    return re.test(text);
  }
  return text.includes(k);
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
