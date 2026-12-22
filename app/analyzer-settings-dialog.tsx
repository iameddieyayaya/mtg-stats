'use client';

import { useId, useRef, type ReactNode } from 'react';
import styles from './analyzer-modal.module.css';

export function AnalyzerSettingsDialog({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>Analyzer settings</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onClose={() => trigger.current?.focus()}>
      <div className={styles.header}>
        <h2 id={titleId}>Analyzer settings</h2>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close analyzer settings" autoFocus>Close</button>
      </div>
      <div className={styles.content}>{children}</div>
    </dialog>
  </>;
}
