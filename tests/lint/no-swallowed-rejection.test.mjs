import rule from '../../eslint-rules/no-swallowed-rejection.mjs';
import { errors, tester } from './tester.mjs';

const swallowed = (code) => ({ code, errors: errors('swallowed') });

tester.run('no-swallowed-rejection', rule, {
  valid: [
    // Logging is handling, in every spelling.
    'p.catch(console.error)',
    'p.catch((e) => console.error(e))',
    'p.catch((error) => void console.error(error))',
    'p.catch((e) => { console.error(e); })',
    'p.catch((e) => { throw e; })',
    'p.catch(handle)',
    'function handle(e) { report(e); }\np.catch(handle)',
    'const handle = (e) => { report(e); };\np.catch(handle)',
    'p.then(use, handle)',
    'p.then(use, (e) => report(e))',
    // Not a rejection handler.
    'p.then(() => {})',
    'p.then(() => undefined)',
    'p.finally(() => {})',
    'p.catch()',
    // A fallback value is a decision, not a no-op.
    'p.catch(() => [])',
    "p.catch(() => 'fallback')",
    'import { noop } from "./mine";\nconst noop2 = () => report();\np.catch(noop2)',
  ],
  invalid: [
    swallowed('p.catch(() => {})'),
    swallowed('p.catch(() => undefined)'),
    swallowed('p.catch(() => null)'),
    swallowed('p.catch(() => void 0)'),
    swallowed('p.catch((e) => {})'),
    swallowed('p.catch(function () {})'),
    swallowed('p.catch(async () => {})'),
    // Block bodies that only return nothing.
    swallowed('p.catch(() => { return; })'),
    swallowed('p.catch(() => { return undefined; })'),
    swallowed('p.catch(() => { return null; })'),
    swallowed('p.catch(() => { return void 0; })'),
    swallowed('p.catch(() => { ; })'),
    // A named local no-op.
    swallowed('const noop = () => {};\np.catch(noop)'),
    swallowed('function ignore() {}\np.catch(ignore)'),
    swallowed('const quiet = () => undefined;\np.catch(quiet)'),
    swallowed('const quiet = function () { return; };\np.catch(quiet)'),
    swallowed('import { noop } from "lodash";\np.catch(noop)'),
    // Static property names, however they are spelled.
    swallowed("p['catch'](() => {})"),
    swallowed('p[`catch`](() => {})'),
    swallowed('p?.catch(() => {})'),
    swallowed('(p as Promise<void>).catch(() => {})'),
    // The rejection handler of then(ok, onRejected).
    swallowed('p.then(use, () => {})'),
    swallowed('p.then(use, () => undefined)'),
    swallowed("p['then'](use, () => null)"),
    swallowed('const noop = () => {};\np.then(use, noop)'),
  ],
});
