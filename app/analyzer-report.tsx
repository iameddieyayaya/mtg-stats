import { ANALYZERS, analyzerResultUrl, type AnalyzerId, type AnalyzerReport } from '@/lib/analyzer-types';
import styles from './secondary.module.css';

function SavedTime({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{value}</time> : <>Not available</>;
}

/** Shared by the server-rendered power page and the on-demand dashboard dialog. */
export function AnalyzerReportDetails({ provider, report, headingId }: {
  provider: AnalyzerId;
  report: AnalyzerReport;
  headingId: string;
}) {
  const resultUrl = report.mock ? null : analyzerResultUrl(provider, report.resultUrl);
  return <section id={provider} aria-labelledby={headingId}>
    <h3 id={headingId}>{ANALYZERS[provider]}{report.mock && ' · MOCK'}</h3>
    <p><strong>{report.status}</strong>{report.score !== null && <> · Score {report.score}/10</>}{report.bracket !== null && <> · Provider bracket {report.bracket}</>}{report.stale && report.status !== 'Outdated' && ' · Outdated score'}{report.mock && ' · Local demonstration, not a provider score'}</p>
    {report.stale && <p>The saved score and evidence are from an earlier analysis, not a current result for the saved list. A pending or failed refresh does not make this result current.</p>}
    {report.message && <p>{report.message}</p>}
    <dl className={styles.averages}>
      <div><dt>Last analysis</dt><dd><SavedTime value={report.completedAt} /></dd></div>
      <div><dt>Status updated</dt><dd><SavedTime value={report.updatedAt} /></dd></div>
      <div><dt>Next attempt</dt><dd><SavedTime value={report.nextAttemptAt} /></dd></div>
    </dl>
    {resultUrl && <p><a href={resultUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open original {ANALYZERS[provider]} result <span className="sr-only">(new tab)</span></a></p>}
    {report.breakdown.length > 0 && <><h4>{report.mock ? 'Mock evidence' : 'Provider evidence'}</h4><ul>{report.breakdown.map(({ label, value }, index) => <li key={`${label}-${index}`}>{label}: {value}</li>)}</ul></>}
  </section>;
}
