// Deliberately wrong. tests/lint-probes.test.mjs lints this file and requires the typed floating-promise rule to
// report both calls: if TypeScript resolution ever turns these promises into `any`, the rule goes quiet and that
// test fails. `pnpm lint` ignores this file.
import { browser } from 'wxt/browser';

export function probe() {
  fetch('https://example.com/');
  browser.storage.local.get('probe');
}
