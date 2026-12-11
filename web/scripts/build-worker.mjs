/**
 * Bundles the worker and the migration script into dist/ so the production image runs them with
 * plain `node` and carries no TypeScript tooling. Run by the Dockerfile and `pnpm build:worker`.
 *
 * Everything is bundled except @google-cloud/pubsub: google-gax reads .proto files and uses
 * __dirname at load time, so it has to stay a real package in node_modules (see worker-runtime).
 */
import { build } from 'esbuild';

await build({
  entryPoints: { worker: 'worker/index.ts', migrate: 'scripts/migrate.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  tsconfig: 'tsconfig.json',
  // ESM bundles of CommonJS dependencies (pg and friends) call require().
  banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
  external: ['@google-cloud/pubsub'],
  logLevel: 'info',
});
