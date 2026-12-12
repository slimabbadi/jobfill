import rule from '../../eslint-rules/no-direct-storage.mjs';
import { errors, tester } from './tester.mjs';

const direct = (code, count = 1) => ({ code, errors: errors('direct', count) });

tester.run('no-direct-storage', rule, {
  valid: [
    "readStorage('local', 'k')",
    "writeStorage('session', 'k', 'v')",
    // A local variable that happens to share the name is not the browser global.
    'const localStorage = makeFake();\nlocalStorage.getItem("k")',
    'function f(sessionStorage) { return sessionStorage.length; }',
    // Names in strings and unrelated properties.
    "vi.spyOn(globalThis, 'localStorage', 'get')",
    'config.storageKind',
    'window.location.href',
    "const area = 'localStorage';",
    'type S = Storage;',
  ],
  invalid: [
    direct("localStorage.getItem('k')"),
    direct("sessionStorage.setItem('k', 'v')"),
    direct('const area = localStorage;'),
    direct("typeof localStorage === 'object'"),
    direct("window.localStorage.getItem('k')"),
    direct("window.sessionStorage.setItem('k', 'v')"),
    direct('globalThis.localStorage'),
    direct('self.sessionStorage'),
    // Aliases of the global.
    direct("const w = globalThis;\nw.localStorage.getItem('k')"),
    direct("const w = window;\nw.sessionStorage.clear()"),
    direct("document.defaultView?.sessionStorage.getItem('k')"),
    direct("iframe.contentWindow.localStorage.clear()"),
    // Static bracket access.
    direct("self['localStorage'].clear()"),
    direct('window[`sessionStorage`].clear()'),
    // Destructuring.
    direct('const { localStorage } = window;'),
    direct("const { sessionStorage: area } = globalThis;"),
    direct('function f({ localStorage }) { return localStorage; }'),
  ],
});
