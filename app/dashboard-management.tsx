'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { COUNT_ROLES, OTHER_TAG_COLUMNS, PROFILE, SCORED_ROLES, profileUrl, type Discovery, type Settings, type SourceStatus, type TrackedDeck } from '../lib/types';
import { mutate } from './actions';

export type ManagementView = 'add' | 'roster' | 'settings';
export type ManagementData = {
  decks: (Pick<TrackedDeck, 'id' | 'isFavorite' | 'paused' | 'importedAt' | 'lastSuccess' | 'lastError'> & { name: string })[];
  settings: Settings;
  discovery: Discovery;
  source: SourceStatus;
};

function Submit({ children, className, disabled = false }: { children: ReactNode; className?: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return <button className={className} type="submit" disabled={disabled || pending} aria-busy={pending}>{pending ? 'Working…' : children}</button>;
}

export function Operation({ op, id, children, className, disabled }: { op: string; id?: string; children: ReactNode; className?: string; disabled?: boolean }) {
  return <form action={mutate}><input type="hidden" name="op" value={op} />{id && <input type="hidden" name="id" value={id} />}<Submit className={className} disabled={disabled}>{children}</Submit></form>;
}

export function timestamp(value: string | null) {
  return value ? `${value.slice(0, 16).replace('T', ' ')} UTC` : 'Not yet';
}

export function Feedback({ notice, error }: { notice?: string; error?: string }) {
  return error ? <p className="notice notice-error" role="alert">{error}</p> : notice ? <p className="notice" role="status">{notice}</p> : null;
}

const views = { add: 'Add deck', roster: 'Tracked roster', settings: 'Settings' } satisfies Record<ManagementView, string>;

export function ManagementDrawer({ data, view, onView, onClose, notice, error }: {
  data: ManagementData; view: ManagementView; onView: (view: ManagementView) => void; onClose: () => void; notice?: string; error?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return <dialog className="management-drawer" aria-labelledby="manage-title" onClose={onClose} ref={dialog}>
    <header className="drawer-heading">
      <div><p className="eyebrow">Deck Ledger / Owner tools</p><h2 id="manage-title">Manage favorites</h2></div>
      <form method="dialog"><button className="button-secondary" type="submit">Close <span aria-hidden="true">×</span></button></form>
    </header>
    <nav className="drawer-nav" aria-label="Management views">
      {(Object.keys(views) as ManagementView[]).map(id => <button key={id} type="button" className="button-tab" aria-current={view === id ? 'page' : undefined} onClick={() => { if (body.current) body.current.scrollTop = 0; onView(id); }}>{views[id]}</button>)}
    </nav>
    <div className="drawer-body" ref={body}>
      <Feedback notice={notice} error={error} />
      {view === 'add' ? <AddDeck data={data} /> : view === 'roster' ? <Roster data={data} /> : <SettingsForms settings={data.settings} />}
    </div>
  </dialog>;
}

function AddDeck({ data }: { data: ManagementData }) {
  const [search, setSearch] = useState('');
  const { decks, discovery, settings: { profile }, source } = data;
  const isFavoritesProfile = profile.toLowerCase() === PROFILE.toLowerCase();
  const favoriteIds = new Set(decks.filter(deck => deck.isFavorite).map(deck => deck.id));
  const availableDecks = isFavoritesProfile ? discovery.decks.filter(deck => !favoriteIds.has(deck.id)) : [];
  const query = search.trim().toLowerCase();
  const matches = availableDecks.filter(deck => deck.name.toLowerCase().includes(query));

  return <>
    <section className="drawer-section" aria-labelledby="favorites-links-title">
      <h3 id="favorites-links-title">Import Favorites links</h3>
      <p>Open <a href={profileUrl(PROFILE)} target="_blank" rel="noreferrer">{PROFILE} on Moxfield ↗</a>, go to Favorites and copy links to decks owned by {PROFILE}. Add one URL per line. Importing these links explicitly marks them as favorites.</p>
      <form action={mutate} className="stack">
        <input type="hidden" name="op" value="import-favorites" />
        <label htmlFor="favorite-urls">Moxfield Favorites URLs</label><textarea id="favorite-urls" name="urls" rows={4} placeholder="https://moxfield.com/decks/…" required />
        <Submit>Import Favorites links</Submit>
      </form>
      <form action={mutate} className="stack">
        <input type="hidden" name="op" value="add" />
        <label htmlFor="deck-url">One owned deck from Favorites</label><input id="deck-url" name="url" type="url" placeholder="https://moxfield.com/decks/…" required />
        <Submit className="button-secondary">Add deck</Submit>
      </form>
    </section>
    <section className="drawer-section" aria-labelledby="discovery-title">
      <div className="section-line"><h3 id="discovery-title">Profile deck picker</h3><Operation op="discover" className="button-small button-secondary" disabled={!source.discovery}>Discover</Operation></div>
      <p>Discovery lists authored decks, not Favorites. Choose an individual deck only if it appears in {PROFILE}’s Favorites.</p>
      <form action={mutate} className="stack" key={profile}>
        <input type="hidden" name="op" value="profile" />
        <label htmlFor="moxfield-profile">Moxfield discovery profile</label><input id="moxfield-profile" name="profile" defaultValue={profile} placeholder="Username or Moxfield profile URL" maxLength={180} required />
        <Submit className="button-secondary">Save profile</Submit>
      </form>
      {discovery.checkedAt && <p className="small muted">Listings checked {timestamp(discovery.checkedAt)}</p>}
      {discovery.error && <p className="notice notice-error" role="status">{discovery.error}</p>}
      {!isFavoritesProfile ? <p>Switch discovery back to {PROFILE} to favorite a deck from this picker.</p> : availableDecks.length ? <form action={mutate} className="stack">
        <input type="hidden" name="op" value="favorite-discovered" />
        <label htmlFor="find-deck">Search authored decks</label><input id="find-deck" type="search" value={search} onChange={event => setSearch(event.target.value)} />
        <label htmlFor="discovered-deck">Discovered deck</label>
        <select id="discovered-deck" name="id" defaultValue="" required>
          <option value="" disabled>{matches.length ? 'Choose a deck' : 'No matching decks'}</option>
          {matches.map(deck => <option key={deck.id} value={deck.id}>{deck.name}</option>)}
        </select>
        <Submit className="button-secondary" disabled={!matches.length}>Favorite selected deck</Submit>
      </form> : <p>{discovery.checkedAt ? 'No additional authored decks in this listing.' : 'No saved profile listing yet. You can still paste Favorites links above.'}</p>}
    </section>
  </>;
}

function Roster({ data }: { data: ManagementData }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matches = data.decks.filter(deck => deck.name.toLowerCase().includes(query));
  return <section className="drawer-section" aria-labelledby="roster-title">
    <h3 id="roster-title">Tracked roster · {data.decks.length}</h3>
    <p>Favorite only owned decks from {PROFILE}’s Moxfield Favorites. Unfavoriting keeps saved snapshots; removing deletes them. Open a deck’s detail page to import an export.</p>
    {data.source.favorites && <p>Sync now and scheduled sync match the public Favorites on Moxfield. If a deck is removed there, it leaves the comparison but keeps its saved snapshot here.</p>}
    <label htmlFor="roster-search">Search tracked decks</label><input id="roster-search" type="search" value={search} onChange={event => setSearch(event.target.value)} />
    {matches.length ? <ul className="deck-roster">{matches.map(deck => <li key={deck.id}>
      <div className="roster-title"><Link prefetch={false} href={`/decks/${deck.id}`}>{deck.name}</Link><span className="badge">{deck.isFavorite ? 'Favorite' : 'Not a favorite'}{deck.paused ? ' · Paused' : ''}</span></div>
      <p className="small muted">{deck.lastSuccess ? `Last remote success ${timestamp(deck.lastSuccess)}` : deck.importedAt ? `Text import ${timestamp(deck.importedAt)}` : 'No saved snapshot yet'}</p>
      {deck.lastError && <p className="inline-error">{deck.lastError}</p>}
      <div className="row-actions">
        <Operation op={deck.isFavorite ? 'unfavorite' : 'favorite'} id={deck.id} className="button-small button-secondary">{deck.isFavorite ? 'Unfavorite' : 'Favorite'}</Operation>
        <Operation op={deck.paused ? 'resume' : 'pause'} id={deck.id} className="button-small button-secondary">{deck.paused ? 'Resume' : 'Pause'}</Operation>
        <Operation op="refresh" id={deck.id} className="button-small button-secondary" disabled={!data.source.refresh || !deck.isFavorite}>Refresh</Operation>
        <Operation op="remove" id={deck.id} className="button-small button-danger">Remove</Operation>
      </div>
      <Link className="small" prefetch={false} href={`/decks/${deck.id}`}>Details &amp; imports →</Link>
    </li>)}</ul> : <p>{query ? 'No tracked decks match your search.' : 'No decks tracked yet.'}</p>}
  </section>;
}

function SettingsForms({ settings }: { settings: Settings }) {
  return <>
    <section className="drawer-section" aria-labelledby="schedule-title">
      <h3 id="schedule-title">Sync schedule</h3>
      <p>Only unpaused favorites refresh on schedule. Saving a schedule does not start a background worker.</p>
      <form action={mutate} className="stack">
        <input type="hidden" name="op" value="schedule" />
        <label className="checkbox-label"><input name="scheduled" type="checkbox" defaultChecked={settings.scheduled} /> Enable scheduled sync</label>
        <label htmlFor="interval">Interval in minutes</label><input id="interval" name="intervalMinutes" type="number" min="1" max="10080" step="1" required defaultValue={settings.intervalMinutes} />
        <dl className="metadata"><div><dt>Last attempt</dt><dd>{timestamp(settings.lastRun)}</dd></div><div><dt>Next due</dt><dd>{timestamp(settings.nextRun)}</dd></div></dl>
        <Submit className="button-secondary">Save schedule</Submit>
      </form>
    </section>
    <section className="drawer-section" aria-labelledby="scoring-title">
      <h3 id="scoring-title">Scoring rules</h3>
      <p>Enter one <code>Tag = points</code> rule per line. Whole tags match regardless of case after trimming whitespace. Punctuation matters: <code>Ramp</code> and <code>Ramp-</code> are different. Only the highest matching weight counts per copy in each role.</p>
      <p>Use 1–30 tags per role and points from 0 to 100 with up to two decimal places. Plan and Flavor count copies at weight 1; enter just the tags.</p>
      <form action={mutate} className="stack">
        <input type="hidden" name="op" value="scoring-rules" />
        {SCORED_ROLES.map(role => <label key={role}>{role} · Tag = points<textarea name={`score:${role}`} rows={3} required spellCheck={false} defaultValue={settings.scoringRules[role].map(({ tag, weight }) => `${tag} = ${weight}`).join('\n')} /></label>)}
        {COUNT_ROLES.map(role => <label key={role}>{role} · unweighted copy count<textarea name={`tag:${role}`} rows={2} required spellCheck={false} defaultValue={settings.mappings[role].join('\n')} /></label>)}
        <Submit>Save scoring rules</Submit>
      </form>
    </section>
    <section className="drawer-section" aria-labelledby="mappings-title">
      <h3 id="mappings-title">Tag mappings</h3>
      <p>Enter exact Moxfield labels, one per line. One card copy can count in several roles, but only once per role.</p>
      <form action={mutate} className="stack">
        <input type="hidden" name="op" value="mappings" />
        {OTHER_TAG_COLUMNS.map(tag => <label key={tag}>{tag}<textarea name={`tag:${tag}`} rows={2} defaultValue={settings.mappings[tag].join('\n')} /></label>)}
        <Submit>Save mappings</Submit>
      </form>
    </section>
  </>;
}
