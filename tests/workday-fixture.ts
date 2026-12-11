import { readFileSync } from 'node:fs';

function fixture(name: string): string {
  return readFileSync(`tests/fixtures/workday-${name}`, 'utf8');
}

export function workdayFixture(lang: 'en' | 'de') {
  const html = `<main data-automation-id="applyFlowPage">
    <h1>Software Engineer</h1>
    <ol data-automation-id="progressBar"><li>My Information</li><li>Application Questions</li></ol>
    ${fixture('information.html')}
    ${fixture('questions.html')}
  </main>
  <ul role="listbox" aria-label="Unrelated open picker"><li role="option">Night</li></ul>`;
  const script = fixture('widgets.js');
  return { html, script, page: `<!doctype html><html lang="${lang}"><meta charset="utf-8"><body>${html}<script>${script}</script></body></html>` };
}
