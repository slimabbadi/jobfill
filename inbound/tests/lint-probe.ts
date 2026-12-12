// Deliberately wrong: see tests/lint-probe.ts. The root test lints this file and requires both floating promises.
// Without the generated .wrangler/runtime.d.ts, `fetch` and `crypto` are untyped and neither call is reported.
export function probe() {
  fetch('https://example.com/');
  crypto.subtle.digest('SHA-256', new Uint8Array());
}
