import { useEffect, useRef, useState } from 'react';
import { launch, logFailure } from '@/lib/tasks';
import { PROFILE_FIELDS } from '@/lib/fields';
import type { Profile, Resume } from '@/lib/types';
import { getProfile, onChange, saveCoverLetter, saveResume, updateProfile } from '@/lib/store';
import type { StoreData } from '@/ui/useStore';

const GROUPS = [...new Set(PROFILE_FIELDS.map((f) => f.group))];
const MAX_FILE = 8 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ProfilePage({ data }: { data: StoreData }) {
  // Local copy so typing isn't interrupted by the storage round trip.
  const [profile, setProfile] = useState<Profile>(data.profile);
  const [fresh, setFresh] = useState(false);
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Fields edited here and not written yet. Saves send only these, so a field changed meanwhile in the
  // side panel or another tab is kept, and a reload of the stored profile never hides a pending edit.
  const pending = useRef<Profile>({});

  // `data` can still hold the profile from before an edit that was saved as this page unmounted, so read
  // storage directly, and again after every write. The fields are inert until the first read.
  useEffect(() => {
    let alive = true;
    const load = () =>
      getProfile().then(
        (saved) => alive && setProfile({ ...saved, ...pending.current }),
        (error) => console.error('Could not read the saved profile:', error),
      );
    load().finally(() => alive && setFresh(true)).catch(logFailure('reading the profile'));
    const stop = onChange(() => launch('reading the profile', load));
    return () => {
      alive = false;
      stop();
    };
  }, []);

  function flush() {
    clearTimeout(timer.current);
    const fields = pending.current;
    if (!Object.keys(fields).length) return;
    pending.current = {};
    const idle = () => !Object.keys(pending.current).length;
    void updateProfile(fields).then(
      () => { if (idle()) setStatus('Saved'); },
      () => {
        // Newer edits to the same field win; the next save retries the rest.
        pending.current = { ...fields, ...pending.current };
        setStatus('Couldn’t save. Edit a field to try again.');
      },
    );
  }

  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  function update(key: string, value: string) {
    setProfile((current) => ({ ...current, [key]: value }));
    setStatus('Saving…');
    clearTimeout(timer.current);
    pending.current = { ...pending.current, [key]: value };
    timer.current = setTimeout(flush, 400);
  }

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Profile</h1>
          <p className="muted">
            What you fill in here goes into application forms. Leave anything blank that you’d rather answer by hand.
          </p>
        </div>
        <p className="save-status small muted" aria-live="polite">
          {status}
        </p>
      </header>

      <section className="panel">
        <h2>Documents</h2>
        <p className="muted small">Attached to the matching upload field of each form you fill.</p>
        <DocumentSlot label="Resume (Lebenslauf)" file={data.resume} onSave={saveResume} />
        <DocumentSlot label="Cover letter (Anschreiben)" file={data.coverLetter} onSave={saveCoverLetter} />
      </section>

      {GROUPS.map((group) => (
        <section className="panel" key={group}>
          <h2>{group}</h2>
          {group === 'Voluntary self-identification' && (
            <p className="muted small">
              US employers ask these for equal-opportunity reporting. Answering is optional; leave them blank to answer
              case by case.
            </p>
          )}
          <div className="grid" inert={!fresh}>
            {PROFILE_FIELDS.filter((f) => f.group === group).map((f) => (
              <label className="field" key={f.key}>
                <span>{f.label}</span>
                {f.options ? (
                  <select value={profile[f.key] ?? ''} onChange={(e) => update(f.key, e.target.value)}>
                    <option value="">Leave blank</option>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={f.kind ?? 'text'}
                    value={profile[f.key] ?? ''}
                    onChange={(e) => update(f.key, e.target.value)}
                    autoComplete="off"
                  />
                )}
                {f.hint && <small>{f.hint}</small>}
              </label>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function DocumentSlot({ label, file, onSave }: { label: string; file: Resume | null; onSave: (r: Resume | null) => Promise<void> }) {
  const [error, setError] = useState('');

  async function choose(chosen: File | undefined) {
    setError('');
    if (!chosen) return;
    if (chosen.size > MAX_FILE) {
      setError('That file is over 8 MB. Most application forms reject files that large.');
      return;
    }
    await save(async () => ({ name: chosen.name, type: chosen.type || 'application/pdf', size: chosen.size, dataUrl: await readAsDataUrl(chosen) }));
  }

  /** Stores or removes the file. A failed read or write leaves the stored file as it was, so say so. */
  async function save(next: () => Promise<Resume | null>) {
    try {
      await onSave(await next());
    } catch (e) {
      console.error('Jobfill: could not save the document:', e);
      setError('Couldn’t save the file. Your stored file is unchanged. Try again.');
    }
  }

  return (
    <div>
      <div className="resume">
        <p>
          <span className="doc-label">{label}</span>
          {file ? (
            <>
              <strong>{file.name}</strong> <span className="muted">({Math.max(1, Math.round(file.size / 1024))} KB)</span>
            </>
          ) : (
            <span className="muted">None added</span>
          )}
        </p>
        <label className="btn">
          {file ? 'Replace file' : 'Choose file'}
          <input type="file" accept=".pdf,.doc,.docx,.txt,.rtf,.odt" className="sr-only" aria-label={label} onChange={(e) => launch('choosing a document', () => choose(e.target.files?.[0]))} />
        </label>
        {file && (
          <button className="btn quiet danger" type="button" onClick={() => launch('removing the document', () => save(async () => null))}>
            Remove
          </button>
        )}
      </div>
      {error && <p className="form-message">{error}</p>}
    </div>
  );
}
