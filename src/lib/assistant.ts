export const personalities = [
  { id: 'balanced', name: 'Balanced', description: 'Warm, clear, and practical for everyday work.' },
  { id: 'focus', name: 'Focus', description: 'Direct, concise, and optimized for execution.' },
  { id: 'coach', name: 'Coach', description: 'Encouraging, reflective, and progress-oriented.' },
  { id: 'creative', name: 'Creative', description: 'Imaginative, expansive, and idea-driven.' },
  { id: 'professional', name: 'Professional', description: 'Polished, structured, and business-ready.' },
] as const;
export const agentProfiles = [
  { name: 'Researcher', description: 'Finds reliable sources and synthesizes evidence.', skill: 'Web research' },
  { name: 'Planner', description: 'Turns goals into clear plans and next actions.', skill: 'Planning' },
  { name: 'Writer', description: 'Creates polished messages, documents, and briefs.', skill: 'Writing' },
  { name: 'Developer', description: 'Designs, reviews, tests, and explains software.', skill: 'Engineering' },
];
export const capabilities = ['Long-context reasoning','Web research with citations','Private memory controls','File and PDF intelligence','Live Gemini voice','Task planning and follow-up','Multilingual conversations','Approval-gated actions'];
