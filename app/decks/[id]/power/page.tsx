import { getSettings } from '@/lib/store';
import { DEMO_SETTINGS } from '@/lib/demo-fixtures';
import { readAnalyzerReport, readAnalyzerSettings } from '@/lib/analyzer-store';
import { LEGACY_ANALYZER_SCOPE } from '@/lib/analyzer-types';
import { AnalyzerSettings, AnalyzerReports } from '../../../analyzer-panels';
import { DeckPowerView } from '../../../deck-power-view';
import { loadLegacyDeck } from '../load-deck';

export default async function LegacyDeckPower({ params }: { params: Promise<{ id: string }> }) {
  const { deck, owner } = await loadLegacyDeck(params);
  if (!owner) {
    return <DeckPowerView deck={deck} settings={DEMO_SETTINGS} deckHref={`/decks/${deck.id}`} backHref="/demo" demo />;
  }
  const [{ settings }, reports, analyzerSettings] = await Promise.all([
    getSettings(), readAnalyzerReport(LEGACY_ANALYZER_SCOPE, deck),
    readAnalyzerSettings(LEGACY_ANALYZER_SCOPE),
  ]);
  return <DeckPowerView deck={deck} settings={settings} deckHref={`/decks/${deck.id}`} backHref="/demo"
    analyzers={<><AnalyzerSettings settings={analyzerSettings} personal={false} deckId={deck.id} />
      <AnalyzerReports reports={reports} settings={analyzerSettings} /></>} />;
}
