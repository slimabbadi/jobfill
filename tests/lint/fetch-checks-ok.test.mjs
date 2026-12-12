import rule from '../../eslint-rules/fetch-checks-ok.mjs';
import { errors, tester } from './tester.mjs';

const unchecked = (code) => ({ code, errors: errors('unchecked') });
const late = (code) => ({ code, errors: errors('late') });
const wrap = (body) => `async function f(url) {\n${body}\n}`;

tester.run('fetch-checks-ok', rule, {
  valid: [
    // A branch on ok or status before the body is read.
    wrap('const res = await fetch(url);\nif (!res.ok) throw new Error("bad");\nreturn res.json();'),
    wrap('const res = await fetch(url);\nif (res.status >= 400) throw new Error("bad");\nreturn res.json();'),
    wrap('const res = await fetch(url);\nif (res.status !== 200) return null;\nreturn res.text();'),
    wrap('const res = await fetch(url);\nreturn res.ok ? res.json() : null;'),
    wrap('const res = await fetch(url);\nreturn res.ok && res.json();'),
    // Bracket access to ok and status.
    wrap('const res = await fetch(url);\nif (!res["ok"]) throw new Error("bad");\nreturn res.json();'),
    wrap('const res = await fetch(url);\nif (res[`status`] === 404) return null;\nreturn res.json();'),
    // Through an alias, a flag, or a destructured flag.
    wrap('const res = await fetch(url);\nconst r2 = res;\nif (!r2.ok) throw new Error("bad");\nreturn r2.json();'),
    wrap('const res = await fetch(url);\nconst ok = res.ok;\nif (!ok) throw new Error("bad");\nreturn res.json();'),
    wrap('const res = await fetch(url);\nconst { ok } = res;\nif (!ok) throw new Error("bad");\nreturn res.json();'),
    // A short-circuit statement guards too.
    wrap('const res = await fetch(url);\nres.ok || fail();\nreturn res.json();'),
    wrap('const res = await fetch(url);\nif (res.status === 404 || res.status === 410) return null;\nreturn res.json();'),
    // An explicit response-check helper.
    wrap('const res = await fetch(url);\nassertOk(res);\nreturn res.json();'),
    wrap('const res = await fetch(url);\ncheckResponse(res);\nreturn res.text();'),
    // Handed on, returned, or only inspected inline.
    wrap('return fetch(url);'),
    wrap('const res = await fetch(url);\nreturn res;'),
    wrap('const res = await fetch(url);\nhandle(res);'),
    wrap('if (!(await fetch(url)).ok) throw new Error("bad");'),
    // then callbacks that check.
    wrap('return fetch(url).then((r) => (r.ok ? r.json() : null));'),
    wrap('return fetch(url).then((r) => { if (!r.ok) throw new Error("bad"); return r.json(); });'),
    wrap('return fetch(url).then(handle);'),
    // Not a fetch.
    wrap('const res = await client.get(url);\nreturn res.json();'),
    wrap('const res = await window.fetchLater(url);\nreturn res.json();'),
  ],
  invalid: [
    // No check at all.
    late(wrap('const res = await fetch(url);\nreturn res.json();')),
    late(wrap('const res = await fetch(url);\nreturn await res.text();')),
    // A status that is only logged is not a check.
    late(wrap('const res = await fetch(url);\nconsole.log(res.status);\nreturn res.json();')),
    late(wrap('const res = await fetch(url);\nlog(`status ${res.status}`);\nreturn res.json();')),
    late(wrap('const res = await fetch(url);\nlog(res.ok);\nreturn res.json();')),
    late(wrap('const res = await fetch(url);\nlog(res.status || 0);\nreturn res.json();')),
    late(wrap('const res = await fetch(url);\nlog(res.status ?? "none");\nreturn res.json();')),
    // Aliases and bracket reads.
    late(wrap('const res = await fetch(url);\nconst r2 = res;\nreturn r2.json();')),
    late(wrap('const res = await fetch(url);\nreturn res["json"]();')),
    late(wrap('const res = await fetch(url);\nconst { json } = res;\nreturn json.call(res);')),
    // Inline reads of the awaited response.
    late(wrap('return (await fetch(url)).json();')),
    late(wrap('return (await fetch(url)).text();')),
    late(wrap('return (await window.fetch(url)).json();')),
    late(wrap('const body = await (await fetch(url)).json();\nreturn body;')),
    // A check after the read is too late.
    late(wrap('const res = await fetch(url);\nconst body = await res.json();\nif (!res.ok) throw new Error("bad");\nreturn body;')),
    // then callbacks that read first.
    late(wrap('return fetch(url).then((r) => r.json());')),
    late(wrap('return fetch(url).then((r) => r.json()).catch(console.error);')),
    // The response is dropped, or only logged.
    unchecked(wrap('await fetch(url, { method: "POST" });')),
    unchecked(wrap('fetch(url, { method: "POST" }).catch(console.error);')),
    unchecked(wrap('void fetch(url);')),
    unchecked(wrap('const res = await fetch(url);\nconsole.log(res.status);')),
    unchecked(wrap('const res = await fetch(url);')),
    unchecked(wrap('return fetch(url).then(() => "sent");')),
  ],
});
