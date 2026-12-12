import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // The job types in ../src/lib are shared with the extension.
  turbopack: { root: path.resolve(import.meta.dirname, '..') },
  outputFileTracingRoot: path.resolve(import.meta.dirname, '..'),
  output: process.env.JOBFILL_STANDALONE === '1' ? 'standalone' : undefined,
  poweredByHeader: false,
  // It covers the phone navigation.
  devIndicators: false,
  experimental: {
    // CSV import caps a chosen file at 2 MB (web/lib/csv-file.ts). Escaping can double the text
    // in the action's JSON body, so it gets 6 MB; the zod row/cell caps are the per-row guard.
    serverActions: { bodySizeLimit: '6mb' },
  },
};

export default config;
