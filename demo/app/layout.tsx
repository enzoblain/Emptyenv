import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Emptyenv: pay on Stellar with no key to the money on the server',
  description:
    'Make a payment on Stellar testnet from a server that holds no key to the money, then try to steal the rest.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, colorScheme: 'light' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
