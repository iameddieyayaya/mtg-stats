import { ANALYZERS, type AnalyzerId, type AnalyzerReport, type AnalyzerSetting } from '@/lib/analyzer-types';
import { accountAnalyzerConsent, accountAnalyzerRefresh, legacyAnalyzerConsent, legacyAnalyzerRefresh } from './analyzer-actions';
import { AnalyzerActionForm } from './analyzer-action-form';
import { AnalyzerReportDetails } from './analyzer-report';
import { AnalyzerSettingsDialog } from './analyzer-settings-dialog';
import styles from './secondary.module.css';

type Settings = Record<AnalyzerId, AnalyzerSetting>;

function configured(setting: AnalyzerSetting) {
  return setting.mode === 'live' || (setting.mode === 'mock' && process.env.NODE_ENV !== 'production');
}

export function AnalyzerSettings({ settings, personal, profile, deckId }: { settings: Settings; personal: boolean; profile?: string; deckId?: string }) {
  const providers = (Object.keys(ANALYZERS) as AnalyzerId[]).filter(id => configured(settings[id]) || settings[id].hasConsent);
  if (!providers.length) return null;
  const refreshAvailable = providers.some(id => settings[id].consented && configured(settings[id]));

  return <AnalyzerSettingsDialog>
    {providers.map(id => {
      const label = ANALYZERS[id];
      const setting = settings[id];
      return <section key={id}>
        <h3>{label}</h3>
        <p>Opt in separately to share only card names, quantities, and primary board labels with {label}—not your profile, title, tags, notes, or optional boards.</p>
        <p>{setting.consented ? 'Opted in.' : !configured(setting) ? 'Unavailable for new analyses.' : 'Not opted in.'}</p>
        {configured(setting) && !setting.consented && <AnalyzerActionForm action={personal ? accountAnalyzerConsent : legacyAnalyzerConsent} label={`Opt in to ${label}${setting.mode === 'mock' ? ' (local test)' : ''}`}>
          {profile && <input type="hidden" name="profile" value={profile} />}
          <input type="hidden" name="provider" value={id} />
          <input type="hidden" name="consent" value="grant" />
        </AnalyzerActionForm>}
        {setting.hasConsent && <AnalyzerActionForm action={personal ? accountAnalyzerConsent : legacyAnalyzerConsent} label={`Revoke ${label} permission`}>
          {profile && <input type="hidden" name="profile" value={profile} />}
          <input type="hidden" name="provider" value={id} />
          <input type="hidden" name="consent" value="revoke" />
        </AnalyzerActionForm>}
      </section>;
    })}
    <p>Revoking permission removes saved results and stops new analyses. It can’t recall data already shared. Opening a report never submits a list.</p>
    {refreshAvailable && <>
      <AnalyzerActionForm action={personal ? accountAnalyzerRefresh : legacyAnalyzerRefresh} label={deckId ? 'Refresh this deck’s analyzers' : personal ? 'Refresh analyzers for all decks' : 'Refresh analyzers for favorites'}>
        {profile && <input type="hidden" name="profile" value={profile} />}
        {deckId && <input type="hidden" name="deckId" value={deckId} />}
      </AnalyzerActionForm>
      <p>Runs asynchronously for eligible saved lists and opted-in providers only. Reload for results; this does not refresh Moxfield data.</p>
    </>}
  </AnalyzerSettingsDialog>;
}

export function AnalyzerReports({ reports, settings }: {
  reports: Record<AnalyzerId, AnalyzerReport>;
  settings: Settings;
}) {
  const providers = (Object.keys(ANALYZERS) as AnalyzerId[]).filter(id =>
    settings[id].consented && configured(settings[id]) && reports[id].status !== 'Unavailable'
      && (!reports[id].mock || process.env.NODE_ENV !== 'production')
  );
  if (!providers.length) return null;
  return <section className={`${styles.panel} ${styles.curvePanel}`} aria-labelledby="analyzer-reports-title">
    <h2 id="analyzer-reports-title">External analyzer reports</h2>
    <p>Saved provider results are separate from the local bracket and Estimated Power.</p>
    <div className={styles.grid}>{providers.map(id =>
      <AnalyzerReportDetails key={id} provider={id} report={reports[id]} headingId={`${id}-title`} />
    )}</div>
  </section>;
}
