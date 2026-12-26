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
  ['love', 'Love', 'Affectionate and warm'],
  ['curious', 'Curious', 'Asks the next sharp question'],
  ['shy', 'Shy', 'Soft-spoken, still clear'],
  ['stubborn', 'Stubborn', 'Holds a view until the facts move'],
  ['jealous', 'Jealous', 'Protective of your time and attention'],
  ['shame', 'Shame', 'Careful, accountable, no theatrics'],
  ['rude', 'Rude', 'Blunt and unsugared — never cruel'],
];

export const THEMES: [string, string, string][] = [
  ['midnight', 'Midnight', 'Deep blue and violet'],
  ['aurora', 'Aurora', 'Teal and emerald glow'],
  ['dawn', 'Dawn', 'Warm rose and amber'],
  ['light', 'Light', 'Bright, clear daylight'],
  ['neu', 'Neumorph', 'Soft raised surfaces'],
  ['glass', 'Glass', 'Frosted, translucent panels'],
  ['obsidian', 'Obsidian', 'Near-black, quiet chrome'],
  ['ocean', 'Ocean', 'Deep water and foam'],
  ['forest', 'Forest', 'Pine and moss'],
  ['sunset', 'Sunset', 'Orange sky over dusk'],
  ['ember', 'Ember', 'Coal and warm fire'],
  ['arctic', 'Arctic', 'Ice and pale light'],
  ['grape', 'Grape', 'Royal purple'],
  ['sand', 'Sand', 'Warm paper and dust'],
  ['carbon', 'Carbon', 'Graphite workshop'],
  ['sakura', 'Sakura', 'Soft pink daylight'],
  ['matrix', 'Matrix', 'Terminal green'],
  ['copper', 'Copper', 'Bronze and rust'],
];
