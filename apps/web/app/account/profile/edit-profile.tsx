'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { profileAction, type PersonalProfile, type ProfileResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';

/** Loads the current profile and displays its settings. */
export function EditProfile() {
  const [result, setResult] = useState<ProfileResult>();

  useEffect(() => {
    let active = true;
    void loadProfile().then((profile) => { if (active) setResult(profile); });
    return () => { active = false; };
  }, []);

  if (!result) return <p role="status">Загружаем профиль…</p>;
  if (result.kind === 'expired') {
    return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  }
  if (result.kind === 'error') {
    return (
      <div className="space-y-4">
        <p role="alert">{result.message}</p>
        <Button type="button" onClick={async () => { setResult(undefined); setResult(await loadProfile()); }}>Повторить загрузку</Button>
      </div>
    );
  }
  return <ProfileForm initialProfile={result.profile} onExpired={() => setResult({ kind: 'expired' })} />;
}

async function loadProfile(): Promise<ProfileResult> {
  try {
    return await withSessionLock(() => profileAction());
  } catch {
    return { kind: 'error', message: 'Не удалось загрузить профиль. Попробуйте позже.' };
  }
}

function ProfileForm({ initialProfile, onExpired }: { initialProfile: PersonalProfile; onExpired: () => void }) {
  const [profile, setProfile] = useState(initialProfile);
  const [fullName, setFullName] = useState(initialProfile.fullName);
  const [email, setEmail] = useState(initialProfile.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Extract<ProfileResult, { kind: 'error' }>>();
  const emailChanged = email.trim().toLowerCase() !== profile.email.toLowerCase();
  const dirty = fullName.trim() !== profile.fullName || emailChanged;
  const initials = profile.fullName.split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('ru');

  function clearFeedback() {
    setSaved(false);
    setError(undefined);
  }

  function reset(next: PersonalProfile) {
    setFullName(next.fullName);
    setEmail(next.email);
    setCurrentPassword('');
    clearFeedback();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || pending) return;
    clearFeedback();
    setPending(true);
    try {
      const result = await withSessionLock(() => profileAction({
        fullName, email, currentPassword: emailChanged ? currentPassword : undefined,
      }));
      if (result.kind === 'expired') onExpired();
      else if (result.kind === 'error') {
        setError(result.field === 'currentPassword' && !emailChanged
          ? { kind: 'error', message: 'Адрес входа изменился. Обновите страницу и повторите сохранение.' }
          : result);
      } else {
        setProfile(result.profile);
        reset(result.profile);
        setSaved(true);
      }
    } catch {
      setError({ kind: 'error', message: 'Не удалось сохранить изменения. Попробуйте позже.' });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid overflow-hidden rounded-xl border border-[#d8ded5] bg-white md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
      <div className="flex items-center gap-4 border-b border-[#d8ded5] bg-[#edf2e8] p-5 sm:p-8 md:flex-col md:items-start md:border-b-0 md:border-r">
        <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-full bg-[#263c33] font-serif text-xl text-white md:size-16 md:text-2xl">{initials}</span>
        <p className="min-w-0 wrap-anywhere font-serif text-2xl leading-tight md:text-3xl">{profile.fullName}</p>
      </div>
      <form aria-labelledby="personal-details" onSubmit={submit} className="p-5 sm:p-8">
        <h2 id="personal-details" className="mb-6 font-serif text-2xl">Персональные данные</h2>
        <fieldset disabled={pending} className="min-w-0 space-y-5">
          <div className="space-y-2">
            <label htmlFor="profile-name" className="block text-sm font-semibold">ФИО</label>
            <Input id="profile-name" name="name" autoComplete="name" required maxLength={255}
              value={fullName} onChange={(event) => { setFullName(event.target.value); clearFeedback(); }} />
          </div>
          <div className="space-y-2">
            <label htmlFor="profile-email" className="block text-sm font-semibold">Электронная почта</label>
            <Input id="profile-email" name="email" type="email" autoComplete="email" required maxLength={320}
              aria-invalid={error?.field === 'email'} aria-describedby={error?.field === 'email' ? 'profile-email-error' : 'profile-email-hint'}
              value={email} onChange={(event) => { setEmail(event.target.value); clearFeedback(); }} />
            {error?.field === 'email'
              ? <p id="profile-email-error" role="alert" className="text-sm text-red-800">{error.message}</p>
              : <p id="profile-email-hint" className="text-sm text-[#526458]">Этот адрес используется для входа.</p>}
          </div>
          {emailChanged && (
            <div className="space-y-2">
              <label htmlFor="profile-password" className="block text-sm font-semibold">Текущий пароль</label>
              <Input id="profile-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128}
                aria-invalid={error?.field === 'currentPassword'}
                aria-describedby={error?.field === 'currentPassword' ? 'profile-password-error' : 'profile-password-hint'}
                value={currentPassword} onChange={(event) => { setCurrentPassword(event.target.value); clearFeedback(); }} />
              {error?.field === 'currentPassword'
                ? <p id="profile-password-error" role="alert" className="text-sm text-red-800">{error.message}</p>
                : <p id="profile-password-hint" className="text-sm text-[#526458]">Подтвердите смену почты паролем.</p>}
            </div>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button type="submit" disabled={!dirty || !fullName.trim()} className="motion-safe:active:scale-[.98]">{pending ? 'Сохраняем…' : 'Сохранить изменения'}</Button>
            {dirty && <Button type="button" variant="ghost" onClick={() => reset(profile)}>Отменить</Button>}
          </div>
        </fieldset>
        {error && !error.field && <p role="alert" className="mt-4 text-sm text-red-800">{error.message}</p>}
        <div role="status">{saved && <p className="mt-4 text-sm font-medium">Изменения сохранены.</p>}</div>
      </form>
    </div>
  );
}
