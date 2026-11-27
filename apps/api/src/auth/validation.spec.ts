import { describe, expect, it } from 'vitest';
import { validateLogin, validateRegistration } from './validation.js';

describe('auth validation', () => {
  it('accepts valid student data and normalizes email', () => {
    expect(validateRegistration({ email: ' USER@Example.com ', password: 'Example123', fullName: 'Иван Иванов', role: 'student', code: 'TUT-123', consent: true }).email).toBe('user@example.com');
  });
  it('rejects privileged roles, missing consent and weak passwords', () => {
    const input = { email: 'user@example.com', password: 'Example123', fullName: 'Иван', role: 'student', code: 'TUT-123', consent: true };
    expect(() => validateRegistration({ ...input, role: 'tech_admin' })).toThrow();
    expect(() => validateRegistration({ ...input, consent: false })).toThrow();
    expect(() => validateRegistration({ ...input, password: 'weak' })).toThrow();
  });
  it('rejects missing credentials', () => { expect(() => validateLogin({ email: '', password: '' })).toThrow(); });
});
