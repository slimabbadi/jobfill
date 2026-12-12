'use client';

import { useRef, useState } from 'react';
import { STATUS_LABEL } from '@shared/types';
import { CSV_FIELDS, MAX_CSV_ROWS, csvFileSizeError, guessMapping, parseCsv } from '@/lib/csv-file';
import type { CsvField, CsvMapping, ParsedCsvRow } from '@/lib/csv-file';
import type { CsvPreview } from '@/lib/csv-import';
import { importCsvAction, previewCsvImportAction } from '@/lib/actions';
import styles from './csv-import.module.css';

interface Parsed {
  name: string;
  headers: string[];
  rows: ParsedCsvRow[];
}

type MappingState = Record<CsvField, string>;

const mappingState = (mapping: CsvMapping): MappingState => {
  const state = {} as MappingState;
  for (const field of CSV_FIELDS) state[field.key] = mapping[field.key] === undefined ? '' : String(mapping[field.key]);
  return state;
};

const toMapping = (state: MappingState) => {
  const mapping: CsvMapping = {};
  for (const field of CSV_FIELDS) {
    const value = state[field.key];
    if (value !== '') mapping[field.key] = Number(value);
  }
  return mapping;
};

const reasons = (label: string, rows: { line: number; reason: string }[]) =>
  rows.length > 0 && (
    <details className={styles.reasons}>
      <summary>{label} ({rows.length})</summary>
      <ul>
        {rows.slice(0, 50).map((row) => (
          <li key={`${row.line}-${row.reason}`}><span>Line {row.line}</span> {row.reason}</li>
        ))}
      </ul>
      {rows.length > 50 && <p className={styles.hint}>And {rows.length - 50} more.</p>}
    </details>
  );

export function CsvImport() {
  const [file, setFile] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<MappingState | null>(null);
  const [withStatus, setWithStatus] = useState(false);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [message, setMessage] = useState('');
  const input = useRef<HTMLInputElement>(null);

  function reset() {
    setFile(null);
    setMapping(null);
    setPreview(null);
    setWithStatus(false);
    setMessage('');
    if (input.current) input.current.value = '';
  }

  async function read(chosen: File) {
    setMessage('');
    setPreview(null);
    // Refuse an oversized file before reading it into memory or sending it to the server.
    const tooLarge = csvFileSizeError(chosen.size);
    if (tooLarge) {
      reset();
      setMessage(tooLarge);
      return;
    }
    try {
      const parsed = parseCsv(await chosen.text());
      if (parsed.error) {
        reset();
        setMessage(parsed.error);
      } else if (!parsed.headers.length || !parsed.rows.length) {
        reset();
        setMessage('That file has no rows to import. The first line must be the column names.');
      } else if (parsed.rows.length > MAX_CSV_ROWS) {
        reset();
        setMessage(`That file has more than ${MAX_CSV_ROWS} rows. Split it and import the parts.`);
      } else {
        setFile({ name: chosen.name, headers: parsed.headers, rows: parsed.rows });
        setMapping(mappingState(guessMapping(parsed.headers)));
      }
    } catch {
      reset();
      setMessage('That file couldn’t be read. Save it as a CSV and try again.');
    }
  }

  function change(field: CsvField, value: string) {
    setMapping((current) => (current ? { ...current, [field]: value } : current));
    setPreview(null);
    setMessage('');
  }

  const request = () => {
    if (!file || !mapping) return null;
    return { headers: file.headers, rows: file.rows, mapping: toMapping(mapping), withStatus };
  };

  async function dryRun() {
    const input = request();
    if (!input) return;
    setBusy('preview');
    setMessage('');
    try {
      const result = await previewCsvImportAction(input);
      if (result.ok) setPreview(result.preview);
      else setMessage(result.message);
    } catch {
      setMessage('The spreadsheet couldn’t be checked. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  }

  async function write() {
    const input = request();
    if (!input) return;
    setBusy('import');
    setMessage('');
    try {
      const result = await importCsvAction(input);
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      const { added, rejected, duplicates, saved } = result.result;
      const parts = [`Added ${added} ${added === 1 ? 'job' : 'jobs'}.`];
      if (saved) parts.push(`${saved} ${saved === 1 ? 'was' : 'were'} saved without a status.`);
      if (rejected.length) parts.push(`${rejected.length} ${rejected.length === 1 ? 'row was' : 'rows were'} rejected.`);
      if (duplicates.length) parts.push(`${duplicates.length} ${duplicates.length === 1 ? 'was' : 'were'} already on the board or repeated.`);
      reset();
      setMessage(parts.join(' '));
    } catch {
      setMessage('Nothing was imported. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  }

  if (!file || !mapping) {
    return (
      <>
        <p role="status" className={styles.status}>{message}</p>
        <label className="btn primary file">
          {busy ? 'Reading…' : 'Choose spreadsheet (CSV)'}
          <input
            ref={input}
            type="file"
            accept="text/csv,.csv,text/plain"
            disabled={!!busy}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen) void read(chosen);
            }}
          />
        </label>
      </>
    );
  }

  const mapped = CSV_FIELDS.filter((field) => mapping[field.key] !== '');
  return (
    <div className={styles.import}>
      <p className={styles.fileName}>
        <strong>{file.name}</strong> · {file.rows.length} {file.rows.length === 1 ? 'row' : 'rows'}, {file.headers.length} columns
        <button type="button" className="btn quiet" onClick={reset} disabled={!!busy}>Choose another</button>
      </p>

      <fieldset className={styles.mapping} disabled={!!busy}>
        <legend>Match the columns</legend>
        <p className={styles.hint}>Company or Role must be mapped. Everything else is optional.</p>
        <div className={styles.fields}>
          {CSV_FIELDS.map((field) => (
            <label className="field" key={field.key}>
              <span>{field.label}</span>
              <select aria-label={field.label} value={mapping[field.key]} onChange={(event) => change(field.key, event.target.value)}>
                <option value="">Not in this file</option>
                {file.headers.map((header, index) => (
                  <option key={`${header}-${index}`} value={index}>
                    {header || `Column ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </fieldset>

      <label className={styles.keepStatus}>
        <input
          type="checkbox"
          checked={withStatus}
          onChange={(event) => {
            setWithStatus(event.target.checked);
            // The dry run proved the other setting; ask for a fresh one.
            setPreview(null);
            setMessage('');
          }}
          disabled={!!busy}
        />
        <span>
          Keep the status from the file
          <span className={styles.hint}>Without this, every imported row is a saved job with no date sent, whatever the file says.</span>
        </span>
      </label>

      <div className={styles.actions}>
        <button type="button" className="btn" onClick={dryRun} disabled={!!busy || !mapped.length}>
          {busy === 'preview' ? 'Checking…' : 'Preview import'}
        </button>
        {preview && (
          <>
            <button type="button" className="btn primary" onClick={write} disabled={!!busy || preview.ready === 0}>
              {busy === 'import' ? 'Importing…' : `Import ${preview.ready} ${preview.ready === 1 ? 'job' : 'jobs'}`}
            </button>
            <button type="button" className="btn quiet" onClick={reset} disabled={!!busy}>Cancel</button>
          </>
        )}
        {message && <p role="status" className={styles.status}>{message}</p>}
      </div>

      {preview && (
        <div className={styles.summary} aria-live="polite">
          <h3>{preview.ready} {preview.ready === 1 ? 'job is' : 'jobs are'} ready</h3>
          <p>
            {preview.total} {preview.total === 1 ? 'row' : 'rows'} read
            {preview.rejected.length > 0 && ` · ${preview.rejected.length} rejected`}
            {preview.duplicates.length > 0 && ` · ${preview.duplicates.length} already here or repeated`}
            .
          </p>
          {preview.statuses.length > 0 && (
            <p className={styles.hint}>
              The file names a status on {preview.statuses.reduce((sum, row) => sum + row.count, 0)} of
              them: {preview.statuses.map((row) => `${row.count} ${STATUS_LABEL[row.status]}`).join(', ')}.
              {!withStatus && ' They will be imported as Saved unless you keep the status above.'}
            </p>
          )}
          <p className={styles.hint}>Nothing is written until you press Import, and a job already on the board is never overwritten.</p>
          {reasons('Rejected rows', preview.rejected)}
          {reasons('Left alone', preview.duplicates)}
        </div>
      )}
    </div>
  );
}
