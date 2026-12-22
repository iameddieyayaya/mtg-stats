'use client';

import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ANALYZERS, type AnalyzerId, type AnalyzerReport } from '@/lib/analyzer-types';
import { AnalyzerReportDetails } from './analyzer-report';
import styles from './analyzer-modal.module.css';

type ReportResponse = { deckName: string; report: AnalyzerReport };

export function AnalyzerReportLink({ provider, deckHref, deckName, children, label }: {
  provider: AnalyzerId;
  deckHref: string;
  deckName: string;
  children: ReactNode;
  label: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const request = useRef<AbortController | null>(null);
  const [result, setResult] = useState<ReportResponse | null>(null);
  const [error, setError] = useState(false);
  const titleId = useId();
  const reportTitleId = useId();
  const powerHref = `${deckHref}/power#${provider}`;

  useEffect(() => () => request.current?.abort(), []);

  async function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !dialog.current?.showModal) return;
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult(null);
    setError(false);
    dialog.current.showModal();
    try {
      const response = await fetch(`${deckHref}/analyzers/${provider}`, {
        cache: 'no-store', credentials: 'same-origin', redirect: 'error',
        headers: { Accept: 'application/json' }, signal: controller.signal,
      });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Report unavailable');
      const body: ReportResponse = await response.json();
      if (!controller.signal.aborted) setResult(body);
    } catch {
      if (!controller.signal.aborted) setError(true);
    }
  }

  function closed() {
    request.current?.abort();
    request.current = null;
    setResult(null);
    setError(false);
    trigger.current?.focus();
  }

  return <>
    <a ref={trigger} className="metric-link" href={powerHref} aria-label={label} aria-haspopup="dialog" onClick={open}>{children}</a>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onClose={closed}>
      <div className={styles.header}>
        <h2 id={titleId}>{ANALYZERS[provider]} · {result?.deckName ?? deckName}</h2>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close analyzer report" autoFocus>Close</button>
      </div>
      <div className={styles.content}>
        <p>External analysis is separate from the local Commander bracket and Estimated Power. Opening this report does not send a decklist or request a new analysis.</p>
        {!result && <p role="status">{error ? 'This report could not be loaded. Your session or workspace may have changed. Open the power page to check access and the latest status.' : 'Loading saved analyzer report…'}</p>}
        {result && <AnalyzerReportDetails provider={provider} report={result.report} headingId={reportTitleId} />}
        <p><a href={powerHref}>Open the regular power page</a></p>
      </div>
    </dialog>
  </>;
}
