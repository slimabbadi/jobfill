import { useState } from 'react';
import type { SavedAnswer } from '@/lib/types';
import { ANSWER_STARTERS, startersFor } from '@/lib/answer-starters';
import { editAnswer, id } from '@/lib/store';
import { shortDate } from '@/lib/dates';
import { filterItems, sortItems } from '@/lib/list-view';
import { ListControls, listOptions } from '@/ui/ListControls';
import { useListView } from './useListView';

export function AnswersPage({ answers }: { answers: SavedAnswer[] }) {
  const { view, update, failed } = useListView('answers');
  const [adding, setAdding] = useState(false);
  const rows = answers.map((answer) => ({ ...answer, title: answer.question, notes: answer.answer, company: answer.learnedFrom }));
  const shown = sortItems(filterItems(rows, view, { dateField: 'activity' }), view.sort || 'activity');

  // One answer per edit, so an answer the side panel or a submitted form saved meanwhile is kept.
  const edit = (answerId: string, patch: Partial<Pick<SavedAnswer, 'question' | 'answer'>>) =>
    editAnswer({ kind: 'update', id: answerId, patch });
  const remove = (answerId: string) => editAnswer({ kind: 'delete', id: answerId });

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Saved answers</h1>
          <p className="muted">
            Answers to questions your profile doesn’t cover, like “How did you hear about us?”. When you submit an
            application, Jobfill keeps what you typed so the next form with the same question is filled for you.
          </p>
        </div>
      </header>

      <ListControls label="Search saved answers" placeholder="Search questions and answers" view={view} update={update}
        count={shown.length} total={answers.length} noun="answers" dates={['activity']}
        companies={listOptions(rows.map((answer) => answer.learnedFrom))}
        sorts={['activity-oldest', 'title', 'company']} defaultSort="Recently updated">
        <button className="btn primary" type="button" onClick={() => setAdding(true)}>
          Add answer
        </button>
      </ListControls>
      {failed && <p className="problem" role="status">Couldn’t save your list settings in this browser.</p>}

      {adding && (
        <AnswerEditor
          onCancel={() => setAdding(false)}
          onSave={async (question, answer) => {
            await editAnswer({ kind: 'set', id: id(), question, answer });
            setAdding(false);
          }}
        />
      )}

      {answers.length === 0 && !adding ? (
        <div className="empty">
          <h2>No saved answers yet</h2>
          <p className="muted">
            They appear here after you submit your first application. You can also add questions you know you’ll see
            again.
          </p>
        </div>
      ) : (
        <ul className="answers">
          {shown.map((a) => (
            <li key={a.id} className="answer">
              <label className="field">
                <span className="sr-only">Question</span>
                <input
                  type="text"
                  className="answer-q"
                  defaultValue={a.question}
                  onBlur={(e) => e.target.value !== a.question && void edit(a.id, { question: e.target.value })}
                />
              </label>
              <label className="field">
                <span className="sr-only">Answer</span>
                <textarea
                  rows={Math.min(8, Math.max(2, Math.ceil(a.answer.length / 90)))}
                  defaultValue={a.answer}
                  onBlur={(e) => e.target.value !== a.answer && void edit(a.id, { answer: e.target.value })}
                />
              </label>
              <div className="answer-foot small muted">
                <span>
                  {a.learnedFrom ? `Learned from ${a.learnedFrom}, ` : ''}
                  updated {shortDate(a.updatedAt)}
                </span>
                <button className="btn quiet danger" type="button" onClick={() => void remove(a.id)}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function AnswerEditor({ onSave, onCancel }: { onSave: (q: string, a: string) => void; onCancel: () => void }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [starterId, setStarterId] = useState('');

  function chooseStarter(next: string) {
    setStarterId(next);
    const starter = ANSWER_STARTERS.find((entry) => entry.id === next);
    if (!starter) return;
    setQuestion(starter.question);
    setAnswer(starter.answer);
  }

  return (
    <form
      className="answer adding"
      onSubmit={(e) => {
        e.preventDefault();
        if (question.trim() && answer.trim()) onSave(question.trim(), answer.trim());
      }}
    >
      <label className="field">
        <span>Start from a template (optional)</span>
        <select value={starterId} onChange={(e) => chooseStarter(e.target.value)}>
          <option value="">Choose German or English</option>
          <optgroup label="English">
            {startersFor('en').map((starter) => (
              <option key={starter.id} value={starter.id}>{starter.question}</option>
            ))}
          </optgroup>
          <optgroup label="German">
            {startersFor('de').map((starter) => (
              <option key={starter.id} value={starter.id}>{starter.question}</option>
            ))}
          </optgroup>
        </select>
        <small>Templates are suggestions. Change the wording before you save.</small>
      </label>
      <label className="field">
        <span>Question, as forms word it</span>
        <input type="text" autoFocus value={question} onChange={(e) => setQuestion(e.target.value)} />
      </label>
      <label className="field">
        <span>Your answer</span>
        <textarea rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} />
      </label>
      <div className="answer-foot">
        <button className="btn primary" type="submit" disabled={!question.trim() || !answer.trim()}>
          Save answer
        </button>
        <button className="btn quiet" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
