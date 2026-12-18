import { LIMITS } from './limits';
import { queryWords } from './notes';
import type { Org, Person } from './types';

/**
 * Adding a person or an org by name from inside a form (#160). Names are
 * matched trimmed and ignoring case, so typing a name that exists picks
 * that record instead of making a second one.
 */

const key = (name: string) => name.trim().toLowerCase();

/** The record a name means, ignoring case and outer spaces, if any. */
export function byName<T extends { id: string; name: string }>(
  records: Record<string, T>,
  name: string,
): T | undefined {
  const k = key(name);
  return k ? Object.values(records).find((r) => key(r.name) === k) : undefined;
}

/** What adding a typed name should do. */
export type InlineAddPlan =
  | { kind: 'empty' }
  | { kind: 'tooLong' }
  | { kind: 'existing'; id: string; name: string }
  | { kind: 'new'; name: string };

/**
 * Nothing for a blank name, a refusal past `LIMITS.nameMax`, the record
 * an existing name already means, or the trimmed name to create.
 */
export function planInlineAdd<T extends { id: string; name: string }>(
  records: Record<string, T>,
  raw: string,
): InlineAddPlan {
  const name = raw.trim();
  if (!name) return { kind: 'empty' };
  if (name.length > LIMITS.nameMax) return { kind: 'tooLong' };
  const found = byName(records, name);
  return found
    ? { kind: 'existing', id: found.id, name: found.name }
    : { kind: 'new', name };
}

/**
 * People's Find (#272): the people whose name, role, location, notes or orgs (those that
 * list them as a contact) hold every word typed, ignoring case, in the
 * order given. No words, everyone.
 */
export function findPeople<
  T extends Pick<Person, 'id' | 'name' | 'role' | 'location' | 'notes'>,
>(
  people: readonly T[],
  q: string,
  orgs: Record<string, Pick<Org, 'name' | 'contacts'>>,
): T[] {
  const words = queryWords(q);
  if (words.length === 0) return [...people];
  const orgNames = new Map<string, string[]>();
  for (const org of Object.values(orgs)) {
    for (const id of org.contacts) {
      orgNames.set(id, [...(orgNames.get(id) ?? []), org.name]);
    }
  }
  return people.filter((p) => {
    const text = [
      p.name,
      p.role,
      p.location ?? '',
      p.notes ?? '',
      ...(orgNames.get(p.id) ?? []),
    ]
      .join('\n')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** One person in People's table: the record, their orgs and their counts. */
export interface PersonRow<T extends Pick<Person, 'id' | 'name'>> {
  person: T;
  /** Their projects' orgs and the orgs that list them as a contact, A–Z. */
  orgs: string[];
  /** Their projects, in the order given (their room's, `personProjects`). */
  projects: string[];
  /** Open tasks assigned to them. */
  open: number;
  /** Open tasks blocked on them. */
  waiting: number;
}

/** The columns People's table sorts by. */
export const PEOPLE_TABLE_SORTS = [
  'name',
  'role',
  'location',
  'orgs',
  'projects',
  'open',
  'waiting',
] as const;
export type PeopleTableSort = (typeof PEOPLE_TABLE_SORTS)[number];

/**
 * People's table rows in `people`'s order. `stats` gives each person's
 * projects (as their room lists them) and their open and waiting tasks;
 * their orgs are those projects' orgs and the live orgs that list them as
 * a contact, each once.
 */
export function peopleRows<T extends Pick<Person, 'id' | 'name'>>(
  people: readonly T[],
  orgs: Record<string, Pick<Org, 'name' | 'contacts' | 'archived'>>,
  stats: (id: string) => {
    projects: readonly { name: string; org: string }[];
    open: readonly unknown[];
    waiting: readonly unknown[];
  },
): PersonRow<T>[] {
  const orgNames = new Map<string, string[]>();
  for (const org of Object.values(orgs)) {
    if (org.archived) continue;
    for (const id of org.contacts) {
      orgNames.set(id, [...(orgNames.get(id) ?? []), org.name]);
    }
  }
  return people.map((person) => {
    const s = stats(person.id);
    const names = new Set(
      [...s.projects.map((p) => p.org), ...(orgNames.get(person.id) ?? [])]
        .map((n) => n.trim())
        .filter(Boolean),
    );
    return {
      person,
      orgs: [...names].sort((a, b) => a.localeCompare(b)),
      projects: s.projects.map((p) => p.name),
      open: s.open.length,
      waiting: s.waiting.length,
    };
  });
}

/**
 * People's table in a column's order: text A–Z with blanks last, counts
 * most first; `desc` reverses it. Ties go by name.
 */
export function sortPeopleRows<
  T extends Pick<Person, 'id' | 'name' | 'role' | 'location'>,
>(
  rows: readonly PersonRow<T>[],
  column: PeopleTableSort,
  dir: 'asc' | 'desc' = 'asc',
): PersonRow<T>[] {
  const way = dir === 'asc' ? 1 : -1;
  const text = (r: PersonRow<T>): string => {
    switch (column) {
      case 'role':
        return r.person.role.trim();
      case 'location':
        return (r.person.location ?? '').trim();
      case 'orgs':
        return r.orgs.join(', ');
      default:
        return r.person.name;
    }
  };
  const byName = (a: PersonRow<T>, b: PersonRow<T>) =>
    a.person.name.localeCompare(b.person.name);
  return [...rows].sort((a, b) => {
    if (column === 'open' || column === 'waiting' || column === 'projects') {
      const n = (r: PersonRow<T>) =>
        column === 'projects' ? r.projects.length : r[column];
      return way * (n(b) - n(a)) || byName(a, b);
    }
    const x = text(a);
    const y = text(b);
    if (!x && !y) return byName(a, b);
    if (!x) return 1;
    if (!y) return -1;
    return way * x.localeCompare(y) || byName(a, b);
  });
}
