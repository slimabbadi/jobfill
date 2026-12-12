import { expect, it } from 'vitest';
import { duplicateOf } from '../src/lib/duplicate';

const twin = { id: 'twin', company: 'Acme GmbH', title: 'Senior Engineer' };
const editing = { id: 'editing', company: 'Acme GmbH', title: 'Data Analyst' };
const others = [twin, editing];

it('warns when an edit changes the role or company into another saved job', () => {
  expect(duplicateOf({ company: 'Acme GmbH', title: 'Senior Engineer' }, editing, others)).toBe(twin);
  expect(duplicateOf({ company: 'Acme GmbH', title: 'Senior Engineer' }, { id: 'editing', company: 'Other Co', title: 'Designer' }, others)).toBe(twin);
});

it('never warns when the company and role are unchanged', () => {
  // The pair already matches another job, but the owner is editing something else.
  expect(duplicateOf({ company: 'Acme GmbH', title: 'Senior Engineer' }, twin, others)).toBeUndefined();
  // Casing and punctuation do not make it a change.
  expect(duplicateOf({ company: 'acme gmbh', title: 'Senior-Engineer' }, twin, others)).toBeUndefined();
});

it('does not flag a different role at the same company, a different company with the same role, or half a name', () => {
  expect(duplicateOf({ company: 'Acme GmbH', title: 'Designer' }, editing, others)).toBeUndefined();
  expect(duplicateOf({ company: 'Globex', title: 'Senior Engineer' }, editing, others)).toBeUndefined();
  expect(duplicateOf({ company: '', title: 'Senior Engineer' }, editing, others)).toBeUndefined();
  expect(duplicateOf({ company: 'Acme GmbH', title: '' }, editing, others)).toBeUndefined();
});
