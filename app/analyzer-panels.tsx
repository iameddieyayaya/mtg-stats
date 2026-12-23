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
    <div className={styles.analyzerSettings}>
      <p className={styles.analyzerSettingsIntro}>
        Analysis starts on for this workspace. Each provider receives card names, quantities, and primary board labels—not your profile, title, tags, notes, or sideboards.
      </p>
      <div className={styles.analyzerProviderList}>
        {providers.map(id => {
          const label = ANALYZERS[id];
          const setting = settings[id];
          const status = setting.consented ? 'On' : configured(setting) ? 'Off' : 'Unavailable';
          return <section className={styles.analyzerProvider} key={id}>
            <div className={styles.analyzerProviderHeading}>
              <h3>{label}</h3>
              <span className={`${styles.analyzerConsentStatus} ${setting.consented ? styles.analyzerConsentOn : ''}`}>{status}</span>
            </div>
            <div className={styles.analyzerProviderActions}>
              {configured(setting) && !setting.consented && <AnalyzerActionForm action={personal ? accountAnalyzerConsent : legacyAnalyzerConsent} label={`Enable ${label}${setting.mode === 'mock' ? ' (local test)' : ''}`}>
                {profile && <input type="hidden" name="profile" value={profile} />}
                <input type="hidden" name="provider" value={id} />
                <input type="hidden" name="consent" value="grant" />
              </AnalyzerActionForm>}
              {setting.hasConsent && (setting.consented || !configured(setting)) && <AnalyzerActionForm action={personal ? accountAnalyzerConsent : legacyAnalyzerConsent} label={`Turn off ${label}`}>
                {profile && <input type="hidden" name="profile" value={profile} />}
                <input type="hidden" name="provider" value={id} />
                <input type="hidden" name="consent" value="revoke" />
              </AnalyzerActionForm>}
            </div>
          </section>;
        })}
      </div>
      <div className={styles.analyzerSettingsFooter}>
        <p>Settings apply to this workspace and provider. Turning one off removes saved results and stops new analyses; it can’t recall data already shared.</p>
        {refreshAvailable && <div className={styles.analyzerRefresh}>
          <AnalyzerActionForm action={personal ? accountAnalyzerRefresh : legacyAnalyzerRefresh} label={deckId ? 'Refresh this deck' : personal ? 'Refresh all decks' : 'Refresh favorites'}>
            {profile && <input type="hidden" name="profile" value={profile} />}
            {deckId && <input type="hidden" name="deckId" value={deckId} />}
          </AnalyzerActionForm>
          <p>Queued in the background for eligible saved lists. This does not refresh Moxfield data.</p>
        </div>}
      </div>
    </div>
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
