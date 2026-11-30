import { BadRequestException } from '@nestjs/common';

export interface RegistrationInput extends AccountInput { role: 'student' | 'parent'; code: string; consent: true }
export interface LoginInput { email: string; password: string }
export interface AccountInput extends LoginInput { fullName: string }

/** Validates and normalizes credentials received from a client. */
export function validateLogin(value: unknown): LoginInput {
  if (!value || typeof value !== 'object') throw new BadRequestException('Некорректные данные');
  const data = value as Record<string, unknown>;
  if (typeof data.email !== 'string' || typeof data.password !== 'string' || data.password.length < 1 || data.password.length > 128) throw new BadRequestException('Укажите почту и пароль');
  const email = data.email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Некорректная почта');
  return { email, password: data.password };
}

function validateProfile(value: unknown): AccountInput {
  const credentials = validateLogin(value);
  const data = value as Record<string, unknown>;
  if (typeof data.fullName !== 'string' || !data.fullName.trim() || data.fullName.trim().length > 255) throw new BadRequestException('Укажите ФИО');
  validatePassword(credentials.password);
  return { ...credentials, fullName: data.fullName.trim() };
}

/** Validates account creation fields and rejects client-defined roles. */
export function validateAccountInput(value: unknown): AccountInput {
  const profile = validateProfile(value);
  if (Object.keys(value as object).some((key) => !['email', 'password', 'fullName'].includes(key))) {
    throw new BadRequestException('Неизвестные поля учётной записи');
  }
  return profile;
}

/** Validates public registration without allowing privileged roles. */
export function validateRegistration(value: unknown): RegistrationInput {
  const profile = validateProfile(value);
  const data = value as Record<string, unknown>;
  if (data.role !== 'student' && data.role !== 'parent') throw new BadRequestException('Недопустимая роль');
  if (typeof data.code !== 'string' || !data.code.trim() || data.code.length > 128) throw new BadRequestException('Укажите код приглашения');
  if (data.consent !== true) throw new BadRequestException('Требуется согласие');
  return { ...profile, role: data.role, code: data.code.trim(), consent: true };
}

/** Validates a new password against the shared password policy. */
export function validatePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(value)) {
    throw new BadRequestException('Ненадёжный пароль');
  }
  return value;
}
