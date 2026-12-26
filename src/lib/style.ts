export const LIVE_VOICES = ['Aoede', 'Kore', 'Puck', 'Charon'] as const;
export type LiveVoice = (typeof LIVE_VOICES)[number];

export const PERSONALITIES: [string, string, string][] = [
  ['balanced', 'Balanced', 'Warm, precise and practical'],
  ['focus', 'Short and direct', 'Leads with the answer'],
  ['coach', 'Encouraging coach', 'Names the next concrete step'],
  ['creative', 'Creative', 'Strong idea, then how to use it'],
  ['professional', 'Professional', 'Polished and board-ready'],
];

export const MOODS: [string, string, string][] = [
  ['steady', 'Steady', 'Even, composed, no drama'],
  ['calm', 'Calm', 'Unhurried and spacious'],
  ['focused', 'Focused', 'Tight and task-first'],
  ['warm', 'Warm', 'Genuine care, still precise'],
  ['serious', 'Serious', 'Formal and careful'],
  ['bright', 'Bright', 'Upbeat without being silly'],
];

export const THEMES: [string, string, string][] = [
  ['midnight', 'Midnight', 'Deep blue and violet'],
  ['aurora', 'Aurora', 'Teal and emerald glow'],
  ['dawn', 'Dawn', 'Warm rose and amber'],
  ['light', 'Light', 'Bright, clear daylight'],
  ['neu', 'Neumorph', 'Soft raised surfaces'],
  ['glass', 'Glass', 'Frosted, translucent panels'],
];
