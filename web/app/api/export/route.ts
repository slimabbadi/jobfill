import { viewer } from '@/lib/auth';
import { db } from '@/lib/db';
import { exportCsv, exportFileName, exportJobs, exportJson } from '@/lib/export';
import { storedFollowUpTemplates } from '@/lib/template-store';

const PRIVATE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const TYPES = { json: 'application/json; charset=utf-8', csv: 'text/csv; charset=utf-8' } as const;

/** Only a signed-in owner can download; device tokens sync jobs but can't export them. */
export async function GET(request: Request) {
  if ((await viewer()) !== 'owner') {
    return Response.json({ error: 'Sign in to export your jobs.' }, { status: 401, headers: PRIVATE });
  }
  const format = new URL(request.url).searchParams.get('format');
  if (format !== 'json' && format !== 'csv') {
    return Response.json({ error: 'Choose json or csv as the format.' }, { status: 400, headers: PRIVATE });
  }
  const now = new Date();
  const applications = await exportJobs(db);
  const body = format === 'json'
    ? exportJson(applications, now, (await storedFollowUpTemplates(db)) ?? undefined)
    : exportCsv(applications);
  return new Response(body, {
    headers: {
      ...PRIVATE,
      'content-type': TYPES[format],
      'content-disposition': `attachment; filename="${exportFileName(format, now)}"`,
    },
  });
}
