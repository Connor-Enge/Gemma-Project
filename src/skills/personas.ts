// Persona system — biases the router toward certain domains for the
// user's current work mode. Vertical C week 9+.
//
// A persona is NOT a persona the agent plays; it's a *user profile* that
// shapes which skills surface first. Research §31.3 calls this out as
// the mechanism that makes a 128-skill catalog usable.
//
// Personas are purely additive: a persona never hides a skill, only
// biases toward its preferred domains via a multiplier.

export interface PersonaSpec {
  id: string;
  label: string;
  description: string;
  /** Per-domain score multiplier applied in the router. 1.0 = neutral. */
  domainBias: Record<string, number>;
  /** Domains the persona enables by default on first setup. */
  defaultEnabled: string[];
}

export const PERSONAS: PersonaSpec[] = [
  {
    id: 'solo-founder',
    label: 'Solo founder',
    description: 'Building a startup solo — wears every hat.',
    domainBias: {
      engineering: 1.3,
      product: 1.3,
      marketing: 1.2,
      finance: 1.2,
      strategy: 1.1
    },
    defaultEnabled: ['engineering', 'product', 'marketing', 'finance', 'strategy',
                     'document', 'communication', 'personal']
  },
  {
    id: 'startup-cto',
    label: 'Startup CTO',
    description: 'Heads engineering at an early-stage startup.',
    domainBias: {
      engineering: 1.5,
      strategy: 1.2,
      product: 1.1,
      finance: 0.9
    },
    defaultEnabled: ['engineering', 'product', 'strategy', 'communication',
                     'document', 'meta']
  },
  {
    id: 'freelance-developer',
    label: 'Freelance developer',
    description: 'Ships client projects; owns codebase end-to-end.',
    domainBias: {
      engineering: 1.5,
      communication: 1.2,
      finance: 1.1
    },
    defaultEnabled: ['engineering', 'communication', 'finance', 'document',
                     'personal']
  },
  {
    id: 'enterprise-engineer',
    label: 'Enterprise engineer',
    description: 'Works on a large codebase within a bigger organization.',
    domainBias: {
      engineering: 1.5,
      regulatory: 1.3,
      communication: 1.1
    },
    defaultEnabled: ['engineering', 'regulatory', 'communication', 'document']
  },
  {
    id: 'growth-marketer',
    label: 'Growth marketer',
    description: 'Runs acquisition, content, and SEO.',
    domainBias: {
      marketing: 1.5,
      research: 1.3,
      product: 1.1,
      design: 1.1
    },
    defaultEnabled: ['marketing', 'research', 'product', 'design',
                     'document', 'communication']
  },
  {
    id: 'researcher',
    label: 'Researcher',
    description: 'Academic or applied researcher — sources and citations matter.',
    domainBias: {
      research: 1.5,
      document: 1.3,
      finance: 0.8,
      marketing: 0.8
    },
    defaultEnabled: ['research', 'document', 'communication', 'personal']
  },
  {
    id: 'product-manager',
    label: 'Product manager',
    description: 'Defines roadmap, writes PRDs, prioritizes.',
    domainBias: {
      product: 1.5,
      research: 1.2,
      strategy: 1.2,
      engineering: 1.1
    },
    defaultEnabled: ['product', 'research', 'strategy', 'engineering',
                     'document', 'communication']
  },
  {
    id: 'custom',
    label: 'Custom',
    description: 'No bias — every domain equal.',
    domainBias: {},
    defaultEnabled: []
  }
];

const BY_ID = new Map(PERSONAS.map(p => [p.id, p]));

export function personaSpec(id: string | undefined): PersonaSpec | undefined {
  if (!id) return undefined;
  return BY_ID.get(id);
}

/** 1.0 when no persona is active or the domain has no bias. */
export function biasFor(personaId: string | undefined, domain: string | null): number {
  if (!personaId || !domain) return 1.0;
  const p = BY_ID.get(personaId);
  if (!p) return 1.0;
  return p.domainBias[domain] ?? 1.0;
}
