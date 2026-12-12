// Deliberately wrong: see tests/lint-probe.ts. The root test lints this file and requires both floating promises.
import { Pool } from 'pg';

export function probe() {
  fetch('https://example.com/');
  new Pool().query('select 1');
}
