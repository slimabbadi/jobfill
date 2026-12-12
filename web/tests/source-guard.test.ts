import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const web = fileURLToPath(new URL('..', import.meta.url));
const HOME = join('lib', 'unprintable.ts');
/**
 * The character range that spells the unprintable rule. It lives in one file; a copy anywhere else
 * means two validators can drift, so the scan fails the build instead of leaving it to review.
 */
const MARKER = 'u0000-';

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe('the unprintable-character rule', () => {
  it('is written in exactly one file under lib and components', () => {
    const hits = [...sources(join(web, 'lib')), ...sources(join(web, 'components'))]
      .filter((path) => readFileSync(path, 'utf8').includes(MARKER))
      .map((path) => relative(web, path))
      .sort();

    expect(hits).toEqual([HOME]);
  });

  it('is the rule the five validators import', () => {
    for (const file of ['lib/posting-text.ts', 'lib/prep.ts', 'lib/templates.ts', 'lib/job-reference.ts', 'lib/ics.ts']) {
      expect(readFileSync(join(web, file), 'utf8')).toMatch(/from '\.\/unprintable'/);
    }
  });
});
