import type { Metadata } from 'next';
import { AuthLayout } from '@/components/auth/auth-layout';
import { AccountSession } from './session';

export const metadata: Metadata = { title: 'Личный кабинет — Точка роста' };

/** Displays the account and the controls for its current session. */
export default function AccountPage() {
  return <AuthLayout><AccountSession /></AuthLayout>;
}
