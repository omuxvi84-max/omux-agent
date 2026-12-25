import { describe, expect, it } from 'vitest';
import { friendlyAuthError, passwordStrength, validEmail, validUsername } from '../../src/lib/validation';

describe('password strength', () => {
  it('scores a short password as very weak and lists what is missing', () => {
    const s = passwordStrength('abc');
    expect(s.score).toBe(0);
    expect(s.label).toBe('Very weak');
    expect(s.hints).toContain('At least 8 characters');
  });

  it('scores a long mixed password as strong', () => {
    const s = passwordStrength('Mvuu-2031-Lake!');
    expect(s.score).toBe(4);
    expect(s.label).toBe('Strong');
    expect(s.hints).toEqual([]);
  });

  it('gives partial credit for length and case', () => {
    const s = passwordStrength('abcdefgh');
    expect(s.score).toBe(1);
    expect(s.hints).toContain('Upper and lower case letters');
  });
});

describe('field validation', () => {
  it('accepts real emails and rejects malformed ones', () => {
    expect(validEmail('you@example.com')).toBe(true);
    expect(validEmail('you@example')).toBe(false);
    expect(validEmail('not an email')).toBe(false);
  });

  it('accepts usernames of 3-30 lowercase letters, numbers and underscores', () => {
    expect(validUsername('omux_84')).toBe(true);
    expect(validUsername('ab')).toBe(false);
    expect(validUsername('Bad Name')).toBe(false);
  });
});

describe('auth error messages', () => {
  it('turns provider errors into plain language', () => {
    expect(friendlyAuthError('Invalid login credentials')).toBe('That email and password do not match.');
    expect(friendlyAuthError('User already registered')).toContain('already exists');
    expect(friendlyAuthError('Failed to fetch')).toContain('Could not connect');
  });

  it('passes through an unknown message and never returns an empty string', () => {
    expect(friendlyAuthError('Something odd')).toBe('Something odd');
    expect(friendlyAuthError('')).toBe('Something went wrong. Please try again.');
  });
});
