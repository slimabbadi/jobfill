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
};

export default config;
