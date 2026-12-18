import { useMemo, useState } from 'react';
import {
  PEOPLE_TABLE_SORTS,
  type PeopleTableSort,
  type PersonRow,
  peopleRows,
  sortPeopleRows,
} from '#shared/people';
import { peopleStats, statsFor } from '#shared/select';
import { personProjects } from '#shared/stream';
import type { Person } from '#shared/types';
import { DataTable, type TableSort } from '@/components/layouts/DataTable';
import { YouTag } from '@/components/people/YouTag';
import { useDatapad } from '@/hooks/useDatapad';
import { linkProps, navigate } from '@/lib/router';

const isSort = (c: string): c is PeopleTableSort =>
  (PEOPLE_TABLE_SORTS as readonly string[]).includes(c);

const dash = <span className="text-muted-foreground">–</span>;

/**
 * People as a table, every detail in its own column: name, role,
 * location, orgs, projects (as their room lists them), open tasks
 * assigned to them and open tasks blocked on them. Each
 * column sorts; a second click reverses it. On phones each person is a
 * row with the same details stacked.
 */
export function PeopleTable({ people }: { people: Person[] }) {
  const { state } = useDatapad();
  const [sort, setSort] = useState<TableSort>({ column: 'name', dir: 'asc' });

  const rows = useMemo(() => {
    if (!state) return [];
    const stats = peopleStats(state.projects, state.tasks);
    const all = peopleRows(people, state.orgs, (id) => ({
      ...statsFor(stats, id),
      projects: personProjects(state, id),
    }));
    return isSort(sort.column)
      ? sortPeopleRows(all, sort.column, sort.dir)
      : all;
  }, [state, people, sort]);

  type Row = PersonRow<Person>;
  const text = (s: string) =>
    s ? <span className="text-muted-foreground">{s}</span> : dash;
  const num = (n: number) => (
    <span className="tabular-nums">{n === 0 ? dash : n}</span>
  );

  return (
    <DataTable<Row>
      label="People"
      groups={[{ id: 'all', label: '', rows }]}
      getId={(r) => r.person.id}
      rowLabel={(r) => r.person.name}
      sort={sort}
      onSort={(column) =>
        setSort((s) => ({
          column,
          dir: s.column === column && s.dir === 'asc' ? 'desc' : 'asc',
        }))
      }
      onOpen={(r) => navigate({ name: 'person', id: r.person.id })}
      columns={[
        {
          id: 'name',
          header: 'Name',
          sortable: true,
          cell: (r) => (
            <span className="flex items-center gap-2">
              <a
                {...linkProps({ name: 'person', id: r.person.id })}
                className="font-medium outline-ring/50 hover:underline focus-visible:outline-2"
              >
                {r.person.name}
              </a>
              {r.person.me && <YouTag />}
            </span>
          ),
        },
        {
          id: 'role',
          header: 'Role',
          sortable: true,
          cell: (r) => text(r.person.role),
        },
        {
          id: 'location',
          header: 'Location',
          sortable: true,
          cell: (r) => text(r.person.location ?? ''),
        },
        {
          id: 'orgs',
          header: 'Orgs',
          sortable: true,
          cell: (r) => text(r.orgs.join(', ')),
        },
        {
          id: 'projects',
          header: 'Projects',
          sortable: true,
          cell: (r) => text(r.projects.join(', ')),
        },
        {
          id: 'open',
          header: 'Open',
          sortable: true,
          className: 'text-right',
          cell: (r) => num(r.open),
        },
        {
          id: 'waiting',
          header: 'Waiting on them',
          sortable: true,
          className: 'text-right',
          cell: (r) => num(r.waiting),
        },
      ]}
      mobileRow={(r) => {
        const line = [
          r.person.role,
          r.person.location ?? '',
          r.orgs.join(', '),
        ].filter(Boolean);
        return (
          <a
            {...linkProps({ name: 'person', id: r.person.id })}
            className="row flex flex-col gap-0.5 border-b px-1 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">
                {r.person.name}
              </span>
              {r.person.me && <YouTag />}
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {r.open} open · {r.waiting} waiting
              </span>
            </span>
            {line.length > 0 && (
              <span className="truncate text-xs text-muted-foreground">
                {line.join(' · ')}
              </span>
            )}
            {r.projects.length > 0 && (
              <span className="truncate text-xs text-muted-foreground">
                {r.projects.join(', ')}
              </span>
            )}
          </a>
        );
      }}
    />
  );
}
