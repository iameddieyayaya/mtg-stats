'use client';

import { useActionState, type ReactNode } from 'react';
import type { AnalyzerActionState } from './analyzer-actions';

export function AnalyzerActionForm({ action, children, label }: {
  action: (state: AnalyzerActionState, form: FormData) => Promise<AnalyzerActionState>;
  children?: ReactNode;
  label: string;
}) {
  const [state, submit, pending] = useActionState(action, { message: '' });
  return <form action={submit}>
    {children}
    <button type="submit" disabled={pending}>{pending ? 'Saving…' : label}</button>
    {state.message && <p role={state.error ? 'alert' : 'status'}>{state.message}</p>}
  </form>;
}
