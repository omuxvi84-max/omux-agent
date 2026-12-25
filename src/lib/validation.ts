export type Strength = { score: 0 | 1 | 2 | 3 | 4; label: string; hints: string[] };

/** Scores a password 0-4 and lists what is still missing. */
export function passwordStrength(password: string): Strength {
  const hints: string[] = [];
  let score = 0;
  if (password.length >= 8) score++; else hints.push('At least 8 characters');
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++; else hints.push('Upper and lower case letters');
  if (/\d/.test(password)) score++; else hints.push('A number');
  if (/[^A-Za-z0-9]/.test(password)) score++; else hints.push('A symbol');
  const capped = Math.min(4, score) as Strength['score'];
  const label = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'][capped];
  return { score: capped, label, hints };
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

export function validUsername(username: string): boolean {
  return /^[a-z0-9_]{3,30}$/.test(username);
}

export function friendlyAuthError(message: string): string {
  if (/Invalid login credentials/i.test(message)) return 'That email and password do not match.';
  if (/already registered|already exists/i.test(message)) return 'An account with that email already exists. Try signing in.';
  if (/rate limit|too many/i.test(message)) return 'Too many attempts. Wait a moment and try again.';
  if (/fetch|network/i.test(message)) return 'Could not connect. Check your internet and try again.';
  if (/password/i.test(message) && /least|short|weak/i.test(message)) return 'Use a stronger password of at least 8 characters.';
  return message || 'Something went wrong. Please try again.';
}
