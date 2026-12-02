import { BadRequestException } from '@nestjs/common';

export interface RegistrationInput extends AccountInput { role: 'student' | 'parent'; code: string; consent: true }
export interface LoginInput { email: string; password: string }
export interface AccountInput extends LoginInput { fullName: string }
export interface ProfileInput { fullName: string; email: string; currentPassword?: string }

/** Validates and normalizes credentials received from a client. */
export function validateLogin(value: unknown): LoginInput {
  if (!value || typeof value !== 'object') throw new BadRequestException('Некорректные данные');
  const data = value as Record<string, unknown>;
  if (typeof data.email !== 'string' || !isPasswordInput(data.password)) throw new BadRequestException('Укажите почту и пароль');
  return { email: validateEmail(data.email), password: data.password };
}

function validateProfile(value: unknown): AccountInput {
  const credentials = validateLogin(value);
  const data = value as Record<string, unknown>;
  validatePassword(credentials.password);
  return { ...credentials, fullName: validateFullName(data.fullName) };
}

/** Validates the editable fields of the current user's profile. */
export function validateProfileUpdate(value: unknown): ProfileInput {
  if (!value || typeof value !== 'object' || Object.keys(value).some((key) => !['fullName', 'email', 'currentPassword'].includes(key))) {
    throw new BadRequestException('Некорректные данные профиля');
  }
  const { fullName, email, currentPassword } = value as Record<string, unknown>;
  if (currentPassword !== undefined && !isPasswordInput(currentPassword)) throw new BadRequestException('Некорректный пароль');
  return { fullName: validateFullName(fullName), email: validateEmail(email), currentPassword };
}

function isPasswordInput(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128;
}

function validateEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Некорректная почта');
  return email;
}

function validateFullName(value: unknown): string {
  const fullName = typeof value === 'string' ? value.trim() : '';
  if (!fullName || fullName.length > 255) throw new BadRequestException('Укажите ФИО');
  return fullName;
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
