import { describe, expect, it } from 'vitest';
import { LIMITS } from '#shared/limits';
import {
  byName,
  findPeople,
  peopleRows,
  planInlineAdd,
  sortPeopleRows,
} from '#shared/people';

const people = {
  a: { id: 'a', name: 'Leia Organa' },
  b: { id: 'b', name: 'Han Solo' },
};

describe('byName', () => {
  it('matches ignoring case and outer spaces', () => {
    expect(byName(people, '  leia ORGANA ')?.id).toBe('a');
  });
  it('finds nothing for a blank or unknown name', () => {
    expect(byName(people, '   ')).toBeUndefined();
    expect(byName(people, 'Lando')).toBeUndefined();
  });
});

describe('planInlineAdd', () => {
  it('does nothing for a blank name', () => {
    expect(planInlineAdd(people, '  ')).toEqual({ kind: 'empty' });
  });
  it('picks the existing record rather than making a duplicate', () => {
    expect(planInlineAdd(people, 'han solo')).toEqual({
      kind: 'existing',
      id: 'b',
      name: 'Han Solo',
    });
  });
  it('creates a new, trimmed name', () => {
    expect(planInlineAdd(people, '  Lando Calrissian ')).toEqual({
      kind: 'new',
      name: 'Lando Calrissian',
    });
  });
  it('refuses a name past the limit', () => {
    expect(planInlineAdd(people, 'x'.repeat(LIMITS.nameMax))).toEqual({
      kind: 'new',
      name: 'x'.repeat(LIMITS.nameMax),
    });
    expect(planInlineAdd(people, 'x'.repeat(LIMITS.nameMax + 1))).toEqual({
      kind: 'tooLong',
    });
  });
});

describe('findPeople', () => {
  const list = [
    { id: 'a', name: 'Leia Organa', role: 'Director', location: 'Alderaan' },
    { id: 'b', name: 'Han Solo', role: 'Pilot', notes: 'Prefers *mornings*' },
    { id: 'c', name: 'Lando Calrissian', role: '' },
  ];
  const orgs = {
    o1: { name: 'Cloud City', contacts: ['c'] },
    o2: { name: 'Rebel Fleet', contacts: ['a', 'b'] },
  };
  const ids = (q: string) => findPeople(list, q, orgs).map((p) => p.id);

  it('keeps everyone, in order, with no words', () => {
    expect(ids('')).toEqual(['a', 'b', 'c']);
    expect(ids('   ')).toEqual(['a', 'b', 'c']);
  });
  it('matches the name and the role, ignoring case', () => {
    expect(ids('LEIA')).toEqual(['a']);
    expect(ids('pilot')).toEqual(['b']);
  });
  it('matches the location and the notes', () => {
    expect(ids('alderaan')).toEqual(['a']);
    expect(ids('mornings')).toEqual(['b']);
  });
  it('matches the orgs that list them as a contact', () => {
    expect(ids('cloud')).toEqual(['c']);
    expect(ids('rebel')).toEqual(['a', 'b']);
  });
  it('needs every word, across fields', () => {
    expect(ids('rebel pilot')).toEqual(['b']);
    expect(ids('han director')).toEqual([]);
  });
});

describe('people table', () => {
  const people = [
    { id: 'a', name: 'Leia Organa', role: 'Director', location: 'Alderaan' },
    { id: 'b', name: 'Han Solo', role: 'Pilot', location: '' },
    { id: 'c', name: 'Lando Calrissian', role: '' },
  ];
  const orgs = {
    o1: { name: 'Rebel Fleet', contacts: ['a', 'b'], archived: false },
    o2: { name: 'Cloud City', contacts: ['c', 'a'], archived: false },
    o3: { name: 'Old Republic', contacts: ['a'], archived: true },
  };
  const stats = (id: string) => ({
    projects:
      id === 'a'
        ? [
            { name: 'Echo Base', org: 'Rebel Fleet' },
            { name: 'Yavin', org: 'Alliance' },
          ]
        : [],
    open: id === 'b' ? [1, 2, 3] : id === 'a' ? [1] : [],
    waiting: id === 'c' ? [1] : [],
  });
  const rows = peopleRows(people, orgs, stats);
  const order = (column: Parameters<typeof sortPeopleRows>[1], dir?: 'desc') =>
    sortPeopleRows(rows, column, dir).map((r) => r.person.id);

  it('carries their projects’ orgs and live contact orgs, A–Z, once', () => {
    expect(rows[0]).toEqual({
      person: people[0],
      orgs: ['Alliance', 'Cloud City', 'Rebel Fleet'],
      projects: ['Echo Base', 'Yavin'],
      open: 1,
      waiting: 0,
    });
    expect(rows[2]?.orgs).toEqual(['Cloud City']);
  });
  it('sorts text A–Z with blanks last, and reverses', () => {
    expect(order('name')).toEqual(['b', 'c', 'a']);
    expect(order('name', 'desc')).toEqual(['a', 'c', 'b']);
    expect(order('location')).toEqual(['a', 'b', 'c']);
    expect(order('role')).toEqual(['a', 'b', 'c']);
  });
  it('sorts counts most first', () => {
    expect(order('open')).toEqual(['b', 'a', 'c']);
    expect(order('waiting')).toEqual(['c', 'b', 'a']);
    expect(order('projects')).toEqual(['a', 'b', 'c']);
  });
});
