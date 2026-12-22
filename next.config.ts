import type { NextConfig } from 'next';

const config: NextConfig = {
  serverExternalPackages: ['@sparticuz/chromium', 'playwright-core'],
  outputFileTracingIncludes: {
    '/api/cron/analyzers': [
      './node_modules/@sparticuz/chromium/bin/**/*',
      './node_modules/playwright-core/**/*',
    ],
  },
};

export default config;
