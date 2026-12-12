import rule from '../../eslint-rules/no-raw-error-to-client.mjs';
import { errors, tester } from './tester.mjs';

const ACTION = 'web/lib/actions.ts';
const ROUTE = 'web/app/api/thing/route.ts';
const inCatch = (body, param = 'error') => `export async function act() {\n  try { await work(); } catch (${param}) {\n    ${body}\n  }\n}`;
const leak = (code, filename = ACTION, count = 1) => ({ code, filename, errors: errors('leak', count) });
const fine = (code, filename = ACTION) => ({ code, filename });

tester.run('no-raw-error-to-client', rule, {
  valid: [
    // Logging is allowed, whatever it logs.
    fine(inCatch('console.error(error);\n    return { error: "Could not save. Try again." };')),
    fine(inCatch('console.error("save failed", error.message);\n    return { ok: false };')),
    fine(inCatch('console.error(`save failed: ${error}`);\n    return { ok: false };')),
    fine(inCatch('console.error(JSON.stringify({ message: error.message }));\n    return { ok: false };')),
    // Internal loggers and reporters are not response sinks.
    fine(inCatch('logger(error.message);\n    return { ok: false };')),
    fine(inCatch('logger.error(error.message, error.stack);\n    return { ok: false };')),
    fine(inCatch('captureException(error);\n    return { ok: false };')),
    fine(inCatch('audit.record({ failed: error.message });\n    return { ok: false };')),
    // Checks on the text are not leaks.
    fine(inCatch('if (error instanceof Error && error.message.includes("duplicate")) return { error: "Already saved." };\n    throw error;')),
    fine(inCatch('return { duplicate: error.message === "duplicate", error: "Could not save." };')),
    fine(inCatch('throw new Error(error.message);')),
    // A generic response.
    fine(inCatch('console.error(error);\n    return Response.json({ error: "Something went wrong." }, { status: 500 });'), ROUTE),
    fine(inCatch('console.error(error);\n    return new Response("Something went wrong.", { status: 500 });'), ROUTE),
    // A file that is not a server boundary.
    fine(inCatch('return { error: error.message };'), 'web/lib/helpers.ts'),
    fine(inCatch('return new Response(error.message);'), 'web/components/thing.tsx'),
    // An inline function without the directive inside a page module.
    fine('export default function Page() {\n  async function save() {\n    try { await work(); } catch (e) { return { error: e.message }; }\n  }\n  return null;\n}', 'web/app/page.tsx'),
    // The catch variable is shadowed and unrelated.
    fine('export async function act() {\n  try { await work(); } catch (error) {\n    console.error(error);\n  }\n  const error = { message: "fine" };\n  return { error: error.message };\n}'),
  ],
  invalid: [
    // Response sinks.
    leak(inCatch('return new Response(error.message, { status: 500 });'), ROUTE),
    leak(inCatch('return Response.json(error, { status: 500 });'), ROUTE),
    leak(inCatch('return Response.json({ error: error.message }, { status: 500 });'), ROUTE),
    leak(inCatch('return NextResponse.json({ error: String(error) }, { status: 500 });'), ROUTE),
    leak(inCatch('return NextResponse.redirect(`/settings?error=${error.message}`);'), ROUTE),
    leak(inCatch('return new NextResponse(error.message);'), ROUTE),
    leak(inCatch('return json({ error: error.stack }, 500);'), ROUTE),
    leak(inCatch('redirect(`/settings?gmail=${error.message}`);')),
    leak(inCatch('res.status(500).send(error.message);')),
    leak(inCatch('return new Response(JSON.stringify({ error: error.message }));'), ROUTE),
    // Server action return values.
    leak(inCatch('return { error: error.message };')),
    leak(inCatch('return { error: error instanceof Error ? error.message : "Unknown" };')),
    leak(inCatch('return { ok: false, issues: [error.message] };')),
    leak(inCatch('return { error: `Could not save: ${error}` };')),
    leak(inCatch('return { error: "Could not save: " + error.message };')),
    leak(inCatch('return { error: String(error) };')),
    leak(inCatch('return { error: error.cause };')),
    leak(inCatch('return { error };')),
    // Static bracket access.
    leak(inCatch("return { error: error['message'] };")),
    leak(inCatch('return { error: error[`stack`] };')),
    // Destructuring.
    leak(inCatch('const { message } = error;\n    return { error: message };')),
    leak(inCatch('const { message: text } = error;\n    return { error: text };')),
    leak(inCatch('return { error: message };', '{ message }')),
    leak(inCatch("return { error: text };", '{ message: text }')),
    // Through a variable.
    leak(inCatch('const text = error instanceof Error ? error.message : "Unknown";\n    return { error: text };')),
    leak(inCatch('const body = { error: error.message };\n    return Response.json(body, { status: 500 });'), ROUTE),
    // Promise-style handlers.
    leak('export async function act() {\n  return work().catch((e) => ({ error: e.message }));\n}'),
    leak('export async function act() {\n  return work().then(() => ({ ok: true }), (e) => ({ error: String(e) }));\n}'),
    leak("export async function act() {\n  return work()['catch']((e) => { return { error: e.message }; });\n}"),
    // Any 'use server' module, whatever it is called.
    leak(`'use server';\n${inCatch('return { error: error.message };')}`, 'web/lib/other.ts'),
    // An inline 'use server' function inside a page module.
    leak(
      "export default function Page() {\n  async function save() {\n    'use server';\n    try { await work(); } catch (e) { return { error: e.message }; }\n  }\n  return null;\n}",
      'web/app/page.tsx',
    ),
    // Rendering it.
    leak("'use server';\nexport function Notice() {\n  try { work(); } catch (e) { return <p>{e.message}</p>; }\n  return null;\n}", 'web/components/notice.tsx'),
  ],
});
