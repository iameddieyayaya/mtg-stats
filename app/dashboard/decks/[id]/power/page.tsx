import { DEFAULT_MAPPINGS, DEFAULT_SCORING_RULES } from '@/lib/types';
import { readAnalyzerReport, readAnalyzerSettings } from '@/lib/analyzer-store';
import { AnalyzerSettings, AnalyzerReports } from '../../../../analyzer-panels';
import { DeckPowerView } from '../../../../deck-power-view';
import { loadAccountDeck } from '../load-deck';

export default async function AccountDeckPower({ params }: { params: Promise<{ id: string }> }) {
  const { deck, scope } = await loadAccountDeck(params);
  const [reports, analyzerSettings] = await Promise.all([readAnalyzerReport(scope, deck), readAnalyzerSettings(scope)]);
  return <DeckPowerView deck={deck} settings={{ mappings: DEFAULT_MAPPINGS, scoringRules: DEFAULT_SCORING_RULES }}
    deckHref={`/dashboard/decks/${deck.id}`} backHref="/dashboard"
    analyzers={<><AnalyzerSettings settings={analyzerSettings} personal profile={scope.profile} deckId={deck.id} />
      <AnalyzerReports reports={reports} settings={analyzerSettings} /></>} />;
}
