import { launch } from '@/lib/tasks';
import { useEffect, useState } from 'react';
import { setToolEnabled, TOOLS, watchToolEnabled } from '@/lib/tools';
import type { Tool } from '@/lib/tools';

function ToolSetting({ tool }: { tool: Tool }) {
  const [enabled, setEnabled] = useState<boolean>();
  const [pending, setPending] = useState<boolean>();
  const [error, setError] = useState('');
  const nameId = `${tool.id}-name`;
  const descriptionId = `${tool.id}-description`;

  useEffect(() => watchToolEnabled(tool, (value) => {
    setEnabled(value);
    setError('');
  }, () => setError('Couldn’t load this setting. Reopen Tools to try again.')), [tool]);

  async function change(value: boolean) {
    setPending(value);
    setError('');
    try {
      await setToolEnabled(tool, value);
    } catch {
      setError('Couldn’t update this setting. Try again.');
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="panel" aria-labelledby={nameId}>
      <label className="check">
        <input
          type="checkbox"
          checked={pending ?? enabled ?? false}
          disabled={enabled === undefined}
          aria-disabled={pending !== undefined}
          aria-labelledby={nameId}
          aria-describedby={descriptionId}
          onChange={(event) => {
            if (pending === undefined) launch('changing a tool setting', () => change(event.target.checked));
          }}
        />
        <span>
          <strong id={nameId}>{tool.name}</strong>
          <br />
          <span className="muted small" id={descriptionId}>{tool.description}</span>
        </span>
      </label>
      {error && <p className="form-message" role="alert">{error}</p>}
    </section>
  );
}

export function ToolsPage() {
  return (
    <>
      <header className="page-head"><h1>Tools</h1></header>
      {Object.values(TOOLS).map((tool) => <ToolSetting key={tool.id} tool={tool} />)}
    </>
  );
}
