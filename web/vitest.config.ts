import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dir = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: { alias: { '@shared-ui': dir('../src/ui'), '@shared': dir('../src/lib'), '@': dir('.') } },
  test: { include: ['tests/**/*.test.ts'] },
});
