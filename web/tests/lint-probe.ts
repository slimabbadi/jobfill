// Deliberately wrong: see tests/lint-probe.ts. The root test lints this file and requires the three unhandled promises.
import { Pool } from 'pg';

export function probe() {
  fetch('https://example.com/');
  new Pool().query('select 1');
  void new Pool().query('select 1');
  // These two are handled and must not be reported.
  void fetch('https://example.com/').catch(console.error);
  new Pool().end().catch(console.error);
}
