// Deliberately wrong: see tests/lint-probe.ts. The root test lints this file and requires the three unhandled promises.
// Without the generated .wrangler/runtime.d.ts, `fetch` and `crypto` are untyped and none is reported.
export function probe() {
  fetch('https://example.com/');
  crypto.subtle.digest('SHA-256', new Uint8Array());
  void crypto.subtle.digest('SHA-256', new Uint8Array());
  // These two are handled and must not be reported.
  void fetch('https://example.com/').catch(console.error);
  fetch('https://example.com/').catch(console.error);
}
