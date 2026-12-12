// Deliberately wrong. tests/lint-probes.test.mjs lints this file and requires the typed floating-promise rule to
// report the three unhandled calls: if TypeScript resolution ever turns these promises into `any`, the rule goes quiet and that
// test fails. `pnpm lint` ignores this file.
import { browser } from 'wxt/browser';

export function probe() {
  fetch('https://example.com/');
  browser.storage.local.get('probe');
  void browser.storage.local.get('probe');
  // These two are handled and must not be reported.
  void fetch('https://example.com/').catch(console.error);
  browser.storage.local.get('probe').catch(console.error);
}
