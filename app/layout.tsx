import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Deck Ledger · MTG Analytics',
  description: 'Compare and analyze your Magic: The Gathering Commander decks with analytics from your Moxfield collection.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
