import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { addFoundAction, ignoreFoundAction } from '@/lib/actions';
import { ago } from '@/lib/dates';
import type { FoundApplication } from '@/lib/emails';

const STAGE: Partial<Record<Status, string>> = {
  applied: 'Applied',
  interviewing: 'Interviewing',
  offer: 'Offer',
  rejected: 'Rejected',
};

/** Applications seen in the mail that aren't on the board. Check the name, then add or ignore. */
export function FoundApplications({ found }: { found: FoundApplication[] }) {
  return (
    <section id="found" aria-labelledby="found-h">
      <div className="group-head">
        <h3 id="found-h" className="group">Found in your email <span className="count">{found.length}</span></h3>
        <p className="hint">Applications your inbox knows about that aren’t on the board yet. Check the company, then add them.</p>
      </div>
      <div className="replies">
        {found.map((app) => {
          const emails = app.ids.length;
          return (
            <form key={app.key} action={addFoundAction} className="reply">
              {app.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />)}
              <header>
                <h4 className={`status s-${app.status}`}>{STAGE[app.status] ?? STATUS_LABEL[app.status]}</h4>
                <span className="when">
                  {emails} {emails === 1 ? 'email' : 'emails'}, last {ago(app.last).toLowerCase()}
                </span>
              </header>
              <p className="subject">{app.subject || 'No subject'}</p>
              {app.disputed && (
                <p className="flag">Word matching reads one of these emails differently. Check before adding.</p>
              )}
              <div className="decide">
                <label className="field">
                  <span>Company</span>
                  <input name="company" defaultValue={app.company} required maxLength={200} placeholder="Company name" />
                </label>
                <label className="field">
                  <span>Role</span>
                  <input name="role" defaultValue={app.role} maxLength={300} placeholder="Optional" />
                </label>
                <div className="decide-actions">
                  <button type="submit" formAction={ignoreFoundAction} formNoValidate className="btn">Ignore</button>
                  <button type="submit" className="btn primary">Add to board</button>
                </div>
              </div>
            </form>
          );
        })}
      </div>
    </section>
  );
}
