import type { NextConfig } from 'next';

const config: NextConfig = {
  // Loaded as they are by Node: the SDK's modules must exist once, and never in the browser.
  serverExternalPackages: ['@stellar/stellar-sdk', 'emptyenv'],
  poweredByHeader: false,
  // The project has its own rules, in CLAUDE.md at the root.
  agentRules: false,
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    },
  ],
};

export default config;
