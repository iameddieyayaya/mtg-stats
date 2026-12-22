import styles from './secondary.module.css';

export function ExportFields({ defaultName }: { defaultName?: string }) {
  return <>
    <label>Deck name<input name="name" required maxLength={200} defaultValue={defaultName} /></label>
    <label>Export format<select name="mode"><option value="public">Public · Copy for Moxfield</option><option value="owner">Owner · Bulk Edit</option></select></label>
    <label>Export text<textarea name="exportText" required rows={8} maxLength={200000} placeholder="Paste the complete text for the boards you are importing" /></label>
    <label className={styles.check}><input type="checkbox" name="commanderFormat" /> This is a Commander deck (100 cards including commanders)</label>
    <label className={styles.check}><input type="checkbox" name="tagAttested" /> I verified this owner export includes all tags for the complete main and commander boards, including cards with no tags.</label>
    <label>Scope of captured tags<select name="scope"><option value="unknown">Not established</option><option value="deck">Deck-specific</option><option value="global">Owner global</option><option value="mixed">Both</option></select></label>
  </>;
}
