import { describe, expect, it } from 'vitest';
import { LIMITS } from '#shared/limits';
import {
  ExportSchema,
  type Op,
  type OpOf,
  OpSchema,
  PersonSchema,
} from '#shared/protocol';
import { type Changed, merge, OpError, reduce } from '#shared/reducer';
import { undoTaskOps } from '#shared/tasks';
import {
  type BoardItem,
  EXPORT_FORMAT,
  emptySnapshot,
  GENERAL,
  type Project,
  SETTINGS_ID,
  type Snapshot,
  settingsOf,
  type Task,
} from '#shared/types';
import fixture from './fixtures/export.json';

const T1 = '2026-10-23T10:00:00.000Z';

/** Freeze deeply, so any mutation of the input throws. */
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Apply ops in order, each at its own minute after T1. */
function run(state: Snapshot, ...ops: Op[]): Snapshot {
  return ops.reduce(
    (s, op, i) =>
      reduce(s, op, `2026-10-23T10:${String(i).padStart(2, '0')}:00.000Z`)
        .state,
    state,
  );
}

function at(state: Snapshot, op: Op, now = T1) {
  return reduce(freeze(state), op, now);
}

/** The settings document as stored: only what was changed. */
function stored(state: Snapshot) {
  return state.settings[SETTINGS_ID];
}

function lastLog(state: Snapshot, scope: string): string | undefined {
  return state.activity[scope]?.events[0]?.text;
}

function sorted(changed: Changed[]) {
  return [...changed].sort((a, b) =>
    `${a.col}/${a.id}`.localeCompare(`${b.col}/${b.id}`),
  );
}

/** A project `p1` with two open tasks and a person. */
function base(): Snapshot {
  return run(
    emptySnapshot(),
    { type: 'createProject', id: 'p1', name: 'Echo Base' },
    { type: 'addTask', id: 't1', projectId: 'p1', title: 'Heaters' },
    { type: 'addTask', id: 't2', projectId: 'p1', title: 'Doors' },
    { type: 'addPerson', id: 'u1', name: 'Leia Organa' },
  );
}

const seeded = (): Snapshot => {
  const { exportedAt: _, ...state } = ExportSchema.parse(fixture);
  return state;
};

describe('reduce', () => {
  it('is pure: same input, same output, input untouched', () => {
    const state = freeze(base());
    const op: Op = { type: 'toggleTask', id: 't1', done: true };
    expect(reduce(state, op, T1)).toEqual(reduce(state, op, T1));
    expect(state.tasks.t1?.status).toBe('open');
  });

  it('returns the same state and no changes for a no-op', () => {
    const state = base();
    const result = at(state, { type: 'toggleTask', id: 't1', done: false });
    expect(result.state).toBe(state);
    expect(result.changed).toEqual([]);
  });

  it('refuses with a readable reason', () => {
    expect(() =>
      at(base(), { type: 'toggleTask', id: 'nope', done: true }),
    ).toThrow(new OpError('That task no longer exists'));
    expect(() =>
      at(base(), { type: 'addTask', id: 't9', projectId: 'p9', title: 'x' }),
    ).toThrow('That project no longer exists');
    expect(() =>
      at(base(), { type: 'addTask', id: 't1', projectId: null, title: 'x' }),
    ).toThrow('That task already exists');
  });
});

describe('tasks', () => {
  it('addTask fills defaults, orders after the rest, logs and bumps', () => {
    const state = base();
    const { state: next, changed } = at(state, {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Stables',
      assignee: 'u1',
      sourceNoteId: 'n1',
    });
    expect(next.tasks.t3).toEqual({
      id: 't3',
      title: 'Stables',
      projectId: 'p1',
      status: 'open',
      priority: 'none',
      due: '',
      desc: '',
      tags: [],
      assignee: 'u1',
      links: [],
      order: 3,
      sourceNoteId: 'n1',
      createdAt: T1,
      updatedAt: T1,
      completedAt: null,
    });
    expect(lastLog(next, 'p1')).toBe('Added task "Stables"');
    expect(next.projects.p1?.updatedAt).toBe(T1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'projects', id: 'p1' },
      { col: 'tasks', id: 't3' },
    ]);
  });

  it('order is max + 1 within the project, counting done tasks', () => {
    const state = run(
      base(),
      { type: 'toggleTask', id: 't2', done: true },
      { type: 'addTask', id: 'g1', projectId: null, title: 'General one' },
    );
    expect(state.tasks.g1?.order).toBe(1);
    const next = at(state, {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'x',
    }).state;
    expect(next.tasks.t3?.order).toBe(3);
  });

  it('General tasks log to the general log and bump no project', () => {
    const { state, changed } = at(base(), {
      type: 'addTask',
      id: 'g1',
      projectId: null,
      title: 'Permit',
    });
    expect(lastLog(state, GENERAL)).toBe('Added task "Permit"');
    expect(changed.map((c) => c.col).sort()).toEqual(['activity', 'tasks']);
  });

  it('toggleTask closes and reopens, with completedAt and the log', () => {
    const closed = at(base(), { type: 'toggleTask', id: 't1', done: true });
    expect(closed.state.tasks.t1).toMatchObject({
      status: 'done',
      completedAt: T1,
      updatedAt: T1,
    });
    expect(lastLog(closed.state, 'p1')).toBe('Closed "Heaters"');
    expect(closed.state.projects.p1?.updatedAt).toBe(T1);

    const T2 = '2026-10-23T11:00:00.000Z';
    const reopened = reduce(
      closed.state,
      { type: 'toggleTask', id: 't1', done: false },
      T2,
    ).state;
    expect(reopened.tasks.t1).toMatchObject({
      status: 'open',
      completedAt: null,
      updatedAt: T2,
    });
    expect(lastLog(reopened, 'p1')).toBe('Reopened "Heaters"');
  });

  it('moveTask logs in both projects and orders at the end of the new one', () => {
    const state = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Falcon' },
      { type: 'addTask', id: 'f1', projectId: 'p2', title: 'Motivator' },
    );
    const { state: next } = at(state, {
      type: 'moveTask',
      id: 't1',
      projectId: 'p2',
    });
    expect(next.tasks.t1).toMatchObject({ projectId: 'p2', order: 2 });
    expect(lastLog(next, 'p1')).toBe('Moved "Heaters" to Falcon');
    expect(lastLog(next, 'p2')).toBe('Moved "Heaters" here from Echo Base');
    expect(next.projects.p1?.updatedAt).toBe(T1);
    expect(next.projects.p2?.updatedAt).toBe(T1);

    const toGeneral = at(next, {
      type: 'moveTask',
      id: 't1',
      projectId: null,
    }).state;
    expect(lastLog(toGeneral, 'p2')).toBe('Moved "Heaters" to General');
    expect(lastLog(toGeneral, GENERAL)).toBe(
      'Moved "Heaters" here from Falcon',
    );
  });

  it('editTask applies the patch and logs with the new title', () => {
    const { state } = at(base(), {
      type: 'editTask',
      id: 't1',
      patch: { title: 'Fix heaters', priority: 'high', due: '2026-10-31' },
    });
    expect(state.tasks.t1).toMatchObject({
      title: 'Fix heaters',
      priority: 'high',
      due: '2026-10-31',
      updatedAt: T1,
      projectId: 'p1',
    });
    expect(lastLog(state, 'p1')).toBe('Edited task "Fix heaters"');
    expect(state.projects.p1?.updatedAt).toBe(T1);
  });

  it('deleteTask removes it and logs', () => {
    const { state, changed } = at(base(), { type: 'deleteTask', id: 't2' });
    expect(state.tasks.t2).toBeUndefined();
    expect(changed).toContainEqual({ col: 'tasks', id: 't2', deleted: true });
    expect(lastLog(state, 'p1')).toBe('Deleted task "Doors"');
  });

  it('never reads an inherited member as a document', () => {
    // OpSchema refuses these ids; the reducer does not trust that alone.
    for (const id of ['toString', 'constructor']) {
      expect(() => run(base(), { type: 'deleteTask', id })).toThrow(OpError);
      expect(() =>
        run(base(), { type: 'editTask', id, patch: { title: 'x' } }),
      ).toThrow(OpError);
    }
  });

  it('reorderTasks rewrites 1..n and reports only rows that moved', () => {
    const state = run(base(), {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Stables',
    });
    const before = state.activity.p1;
    const { state: next, changed } = at(state, {
      type: 'reorderTasks',
      projectId: 'p1',
      ids: ['t1', 't3', 't2'],
    });
    expect([
      next.tasks.t1?.order,
      next.tasks.t3?.order,
      next.tasks.t2?.order,
    ]).toEqual([1, 2, 3]);
    expect(sorted(changed)).toEqual([
      { col: 'tasks', id: 't2' },
      { col: 'tasks', id: 't3' },
    ]);
    // Not logged, and the project is not bumped.
    expect(next.activity.p1).toBe(before);
    expect(next.projects.p1).toBe(state.projects.p1);
  });

  it('reorderTasks keeps tasks the sender did not know about, and skips strangers', () => {
    const state = run(base(), {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Stables',
    });
    const { state: next } = at(state, {
      type: 'reorderTasks',
      projectId: 'p1',
      ids: ['t2', 'ghost', 't1'],
    });
    expect([
      next.tasks.t2?.order,
      next.tasks.t1?.order,
      next.tasks.t3?.order,
    ]).toEqual([1, 2, 3]);
  });
});

describe('projects', () => {
  it('createProject fills defaults and logs', () => {
    const { state } = at(emptySnapshot(), {
      type: 'createProject',
      id: 'p1',
      name: 'Echo Base',
      org: 'Rebel Alliance',
      status: 'paused',
    });
    expect(state.projects.p1).toEqual({
      id: 'p1',
      name: 'Echo Base',
      org: 'Rebel Alliance',
      status: 'paused',
      health: 'none',
      priority: 'none',
      targetDate: '',
      tags: [],
      desc: '',
      state: '',
      members: [],
      links: [],
      archived: false,
      createdAt: T1,
      updatedAt: T1,
    });
    expect(lastLog(state, 'p1')).toBe('Created project');
  });

  it('editProject, setState, setStatus, archive and unarchive log their text', () => {
    let state = base();
    const steps: Array<[Op, string]> = [
      [
        { type: 'editProject', id: 'p1', patch: { org: 'Alliance' } },
        'Edited project details',
      ],
      [
        { type: 'setState', id: 'p1', state: 'On track' },
        'Updated current state',
      ],
      [
        { type: 'setStatus', id: 'p1', status: 'paused' },
        'Status changed to paused',
      ],
      [{ type: 'setHealth', id: 'p1', health: 'red' }, 'Health set to red'],
      [{ type: 'archiveProject', id: 'p1' }, 'Archived project'],
      [{ type: 'unarchiveProject', id: 'p1' }, 'Unarchived project'],
    ];
    for (const [op, text] of steps) {
      state = at(state, op).state;
      expect(state.projects.p1?.updatedAt).toBe(T1);
      expect(lastLog(state, 'p1')).toBe(text);
    }
    expect(state.projects.p1).toMatchObject({
      org: 'Alliance',
      state: 'On track',
      status: 'paused',
      health: 'red',
      archived: false,
    });
  });

  it('health starts as none, and a project without it reads as none', () => {
    const state = run(base(), {
      type: 'createProject',
      id: 'p2',
      name: 'Falcon',
      health: 'yellow',
    });
    expect(state.projects.p2?.health).toBe('yellow');
    const old = base();
    const { health: _, ...legacy } = old.projects.p1 as Project;
    old.projects.p1 = legacy;
    expect(
      at(old, { type: 'setHealth', id: 'p1', health: 'none' }).changed,
    ).toEqual([]);
    expect(
      lastLog(run(old, { type: 'setHealth', id: 'p1', health: 'green' }), 'p1'),
    ).toBe('Health set to green');
  });

  it('a start date is optional and cannot fall after the target', () => {
    let state = run(base(), {
      type: 'createProject',
      id: 'p2',
      name: 'Falcon',
      startDate: '2026-11-02',
      targetDate: '2026-12-01',
    });
    expect(state.projects.p2?.startDate).toBe('2026-11-02');
    expect(state.projects.p1).not.toHaveProperty('startDate');
    expect(() =>
      run(state, {
        type: 'editProject',
        id: 'p2',
        patch: { targetDate: '2026-11-01' },
      }),
    ).toThrow('The start date is after the target date');
    expect(() =>
      run(state, {
        type: 'createProject',
        id: 'p3',
        name: 'Late',
        startDate: '2026-12-02',
        targetDate: '2026-12-01',
      }),
    ).toThrow(OpError);
    state = run(state, {
      type: 'editProject',
      id: 'p2',
      patch: { startDate: '' },
    });
    expect(state.projects.p2?.startDate).toBe('');
  });

  it('setState, setStatus and archive do nothing when nothing changes', () => {
    const state = run(base(), { type: 'setState', id: 'p1', state: 'Fine' });
    for (const op of [
      { type: 'setState', id: 'p1', state: 'Fine' },
      { type: 'setStatus', id: 'p1', status: 'active' },
      { type: 'setHealth', id: 'p1', health: 'none' },
      { type: 'unarchiveProject', id: 'p1' },
    ] satisfies Op[]) {
      expect(at(state, op).changed).toEqual([]);
    }
  });

  it('deleteProject deletes tasks, notes, milestones and activity; meetings go to General', () => {
    const state = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Falcon' },
      { type: 'addTask', id: 'f1', projectId: 'p2', title: 'Keep me' },
      { type: 'addNote', id: 'n1', projectId: 'p1', body: 'Bye' },
      {
        type: 'addMeeting',
        id: 'e1',
        projectId: 'p1',
        title: 'Review',
        date: '2026-10-27',
      },
      {
        type: 'addMilestone',
        projectId: 'p1',
        id: 'm1',
        title: 'Launch',
        date: '2026-11-14',
      },
    );
    const { state: next, changed } = at(state, {
      type: 'deleteProject',
      id: 'p1',
    });
    expect(next.projects.p1).toBeUndefined();
    expect(next.tasks.t1).toBeUndefined();
    expect(next.tasks.t2).toBeUndefined();
    expect(next.notes.n1).toBeUndefined();
    expect(next.activity.p1).toBeUndefined();
    expect(next.meetings.e1).toMatchObject({ projectId: null, updatedAt: T1 });
    expect(next.tasks.f1).toBeDefined();
    expect(next.projects.p2).toBeDefined();
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1', deleted: true },
      { col: 'meetings', id: 'e1' },
      { col: 'notes', id: 'n1', deleted: true },
      { col: 'notes', id: 'p1-notepad', deleted: true },
      { col: 'projects', id: 'p1', deleted: true },
      { col: 'tasks', id: 't1', deleted: true },
      { col: 'tasks', id: 't2', deleted: true },
    ]);
  });

  it('remove on a project cascades the same way', () => {
    const { state } = at(base(), { type: 'remove', col: 'projects', id: 'p1' });
    expect(state.projects.p1).toBeUndefined();
    expect(state.tasks.t1).toBeUndefined();
  });
});

describe('notes', () => {
  it('addNote, editNote and deleteNote log and bump the project', () => {
    let { state } = at(base(), {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Standup',
    });
    expect(state.notes.n1).toEqual({
      id: 'n1',
      projectId: 'p1',
      body: 'Standup',
      pinned: false,
      meetingId: null,
      phase: null,
      taskId: null,
      createdAt: T1,
    });
    expect(lastLog(state, 'p1')).toBe('Added a note');
    expect(state.projects.p1?.updatedAt).toBe(T1);

    const T2 = '2026-10-23T11:00:00.000Z';
    state = reduce(
      state,
      { type: 'editNote', id: 'n1', body: 'Standup!' },
      T2,
    ).state;
    expect(state.notes.n1).toMatchObject({ body: 'Standup!', editedAt: T2 });
    expect(state.projects.p1?.updatedAt).toBe(T2);

    state = at(state, { type: 'deleteNote', id: 'n1' }).state;
    expect(state.notes.n1).toBeUndefined();
    expect(lastLog(state, 'p1')).toBe('Deleted a note');
  });

  it('writeNotepad starts, edits and clears the one Notepad, silently', () => {
    const T2 = '2026-10-23T11:00:00.000Z';
    const before = base();
    let { state, changed } = at(before, {
      type: 'writeNotepad',
      id: 'pad1',
      body: 'Call the vet\n',
    });
    expect(state.notes.pad1).toEqual({
      id: 'pad1',
      projectId: null,
      body: 'Call the vet\n',
      pinned: false,
      meetingId: null,
      phase: null,
      scratch: true,
      createdAt: T1,
    });
    expect(changed).toEqual([{ col: 'notes', id: 'pad1' }]);
    // Nothing in Activity, anywhere.
    expect(state.activity).toEqual(before.activity);

    // Another device's id is ignored: there is one Notepad, edited.
    ({ state, changed } = reduce(
      state,
      { type: 'writeNotepad', id: 'pad2', body: 'Call the vet\nand Han' },
      T2,
    ));
    expect(state.notes.pad2).toBeUndefined();
    expect(state.notes.pad1).toMatchObject({
      body: 'Call the vet\nand Han',
      editedAt: T2,
      createdAt: T1,
    });
    expect(changed).toEqual([{ col: 'notes', id: 'pad1' }]);
    expect(state.activity).toEqual(before.activity);

    // The same text changes nothing.
    expect(
      at(state, {
        type: 'writeNotepad',
        id: 'pad3',
        body: 'Call the vet\nand Han',
      }).changed,
    ).toEqual([]);

    // Clearing it removes it; clearing nothing does nothing.
    ({ state } = at(state, { type: 'writeNotepad', id: 'pad4', body: '  \n' }));
    expect(state.notes.pad1).toBeUndefined();
    // Only the project's own Notepad is left.
    expect(Object.keys(state.notes)).toEqual(['p1-notepad']);
    expect(
      at(state, { type: 'writeNotepad', id: 'pad5', body: '' }).changed,
    ).toEqual([]);
    expect(state.activity).toEqual(before.activity);
  });

  it('writeNotepad leaves other notes alone, and the Notepad edits like a note', () => {
    let state = run(
      base(),
      { type: 'addNote', id: 'n1', projectId: null, body: 'Loose' },
      { type: 'writeNotepad', id: 'pad1', body: 'Scratch' },
    );
    expect(state.notes.n1).not.toHaveProperty('scratch');
    state = at(state, { type: 'pinNote', id: 'pad1', pinned: true }).state;
    state = at(state, { type: 'editNote', id: 'pad1', body: 'Edited' }).state;
    expect(state.notes.pad1).toMatchObject({
      body: 'Edited',
      pinned: true,
      scratch: true,
    });
  });

  it('a saved summary logs its own text', () => {
    const { state } = at(base(), {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Summary of Echo Base',
      summary: true,
    });
    expect(lastLog(state, 'p1')).toBe('Saved a summary as a note');
  });

  it('links a note to a meeting with its phase', () => {
    const state = run(base(), {
      type: 'addMeeting',
      id: 'e1',
      projectId: 'p1',
      title: 'Review',
      date: '2026-10-27',
    });
    const { state: next } = at(state, {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Prep: Review',
      meetingId: 'e1',
      phase: 'pre',
    });
    expect(next.notes.n1).toMatchObject({ meetingId: 'e1', phase: 'pre' });
    expect(() =>
      at(state, {
        type: 'addNote',
        id: 'n2',
        projectId: 'p1',
        body: 'x',
        meetingId: 'e9',
      }),
    ).toThrow('That meeting no longer exists');
  });

  it('addNote on a task: the task’s project, its log line, both bumped', () => {
    const T0 = '2026-10-23T09:00:00.000Z';
    const state = reduce(
      base(),
      { type: 'moveTask', id: 't2', projectId: null },
      T0,
    ).state;
    const { state: next, changed } = at(state, {
      type: 'addNote',
      id: 'n1',
      projectId: null,
      body: 'Pinged legal, waiting on the redline',
      taskId: 't1',
    });
    expect(next.notes.n1).toMatchObject({
      projectId: 'p1',
      taskId: 't1',
      meetingId: null,
      phase: null,
    });
    expect(lastLog(next, 'p1')).toBe('Added a note to "Heaters"');
    expect(next.tasks.t1?.updatedAt).toBe(T1);
    expect(next.projects.p1?.updatedAt).toBe(T1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'notes', id: 'n1' },
      { col: 'projects', id: 'p1' },
      { col: 'tasks', id: 't1' },
    ]);

    // A General task's note is General's.
    const general = at(state, {
      type: 'addNote',
      id: 'n2',
      projectId: 'p1',
      body: 'Asked again',
      taskId: 't2',
    }).state;
    expect(general.notes.n2).toMatchObject({ projectId: null, taskId: 't2' });
    expect(lastLog(general, GENERAL)).toBe('Added a note to "Doors"');
  });

  it('addNote refuses an unknown task, and a meeting and a task together', () => {
    expect(() =>
      at(base(), {
        type: 'addNote',
        id: 'n1',
        projectId: 'p1',
        body: 'x',
        taskId: 't9',
      }),
    ).toThrow('That task no longer exists');
    const state = run(base(), {
      type: 'addMeeting',
      id: 'e1',
      projectId: 'p1',
      title: 'Review',
      date: '2026-10-27',
    });
    expect(() =>
      at(state, {
        type: 'addNote',
        id: 'n1',
        projectId: 'p1',
        body: 'x',
        meetingId: 'e1',
        taskId: 't1',
      }),
    ).toThrow('A note goes on a meeting or a task, not both');
  });

  it('deleteTask keeps its notes', () => {
    const state = run(base(), {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Running note',
      taskId: 't1',
    });
    const { state: next, changed } = at(state, {
      type: 'deleteTask',
      id: 't1',
    });
    expect(next.tasks.t1).toBeUndefined();
    expect(next.notes.n1).toMatchObject({
      projectId: 'p1',
      taskId: 't1',
      body: 'Running note',
    });
    expect(changed).not.toContainEqual(
      expect.objectContaining({ col: 'notes' }),
    );
  });

  it('moving a task moves its notes, and only its notes', () => {
    const state = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Hoth' },
      {
        type: 'addNote',
        id: 'n1',
        projectId: 'p1',
        body: 'On t1',
        taskId: 't1',
      },
      {
        type: 'addNote',
        id: 'n2',
        projectId: 'p1',
        body: 'On t2',
        taskId: 't2',
      },
      { type: 'addNote', id: 'n3', projectId: 'p1', body: 'Loose' },
    );
    const { state: next, changed } = at(state, {
      type: 'moveTask',
      id: 't1',
      projectId: 'p2',
    });
    expect(next.tasks.t1?.projectId).toBe('p2');
    expect(next.notes.n1).toMatchObject({ projectId: 'p2', taskId: 't1' });
    expect(next.notes.n2?.projectId).toBe('p1');
    expect(next.notes.n3?.projectId).toBe('p1');
    expect(changed).toContainEqual({ col: 'notes', id: 'n1' });
    expect(changed).not.toContainEqual({ col: 'notes', id: 'n2' });

    const general = at(next, { type: 'moveTask', id: 't1', projectId: null });
    expect(general.state.notes.n1?.projectId).toBeNull();
  });

  it('pinNote is not logged', () => {
    const state = run(base(), {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Pin me',
    });
    const { state: next } = at(state, {
      type: 'pinNote',
      id: 'n1',
      pinned: true,
    });
    expect(next.notes.n1?.pinned).toBe(true);
    expect(next.activity.p1).toBe(state.activity.p1);
  });
});

describe('meetings', () => {
  const add: Op = {
    type: 'addMeeting',
    id: 'e1',
    projectId: 'p1',
    title: 'Review',
    date: '2026-10-27',
    time: '14:00',
  };

  it('addMeeting, editMeeting and deleteMeeting log their text', () => {
    let { state } = at(base(), add);
    expect(state.meetings.e1).toEqual({
      id: 'e1',
      projectId: 'p1',
      title: 'Review',
      date: '2026-10-27',
      time: '14:00',
      end: '',
      attendees: [],
      link: '',
      note: '',
      createdAt: T1,
      updatedAt: T1,
    });
    expect(lastLog(state, 'p1')).toBe('Added meeting "Review"');
    expect(state.projects.p1?.updatedAt).toBe(T1);

    const T2 = '2026-10-23T11:00:00.000Z';
    state = reduce(
      state,
      { type: 'editMeeting', id: 'e1', patch: { title: 'Launch review' } },
      T2,
    ).state;
    expect(state.meetings.e1).toMatchObject({
      title: 'Launch review',
      updatedAt: T2,
    });
    expect(lastLog(state, 'p1')).toBe('Edited meeting "Launch review"');
    expect(state.projects.p1?.updatedAt).toBe(T2);

    state = at(state, { type: 'deleteMeeting', id: 'e1' }).state;
    expect(state.meetings.e1).toBeUndefined();
    expect(lastLog(state, 'p1')).toBe('Deleted meeting "Launch review"');
  });

  it('has no type, and refuses a meeting that is gone', () => {
    const { state } = at(base(), add);
    expect(state.meetings.e1).not.toHaveProperty('type');
    expect(() =>
      at(base(), { type: 'editMeeting', id: 'e9', patch: { title: 'x' } }),
    ).toThrow('That meeting no longer exists');
    expect(() => at(base(), { type: 'deleteMeeting', id: 'e9' })).toThrow(
      'That meeting no longer exists',
    );
  });

  it('moving a meeting logs in its new project and bumps both', () => {
    const state = run(base(), add, {
      type: 'createProject',
      id: 'p2',
      name: 'Falcon',
    });
    const T2 = '2026-10-23T11:00:00.000Z';
    const { state: next } = reduce(
      state,
      { type: 'editMeeting', id: 'e1', patch: { projectId: 'p2' } },
      T2,
    );
    expect(next.meetings.e1?.projectId).toBe('p2');
    expect(lastLog(next, 'p2')).toBe('Edited meeting "Review"');
    expect(next.projects.p1?.updatedAt).toBe(T2);
    expect(next.projects.p2?.updatedAt).toBe(T2);
  });

  it('deleting a meeting keeps its notes', () => {
    const state = run(base(), add, {
      type: 'addNote',
      id: 'n1',
      projectId: 'p1',
      body: 'Prep',
      meetingId: 'e1',
      phase: 'pre',
    });
    const { state: next } = at(state, { type: 'deleteMeeting', id: 'e1' });
    expect(next.notes.n1).toMatchObject({ meetingId: 'e1', phase: 'pre' });
  });
});

describe('action items', () => {
  const meetingIn = (projectId: string | null): Op => ({
    type: 'addMeeting',
    id: 'e1',
    projectId,
    title: 'Review',
    date: '2026-10-27',
  });

  it('addTask with a meeting: the meeting’s project, linked, its log line', () => {
    const state = run(base(), meetingIn('p1'), {
      type: 'createProject',
      id: 'p2',
      name: 'Hoth',
    });
    const T2 = '2026-10-23T11:00:00.000Z';
    const { state: next, changed } = at(
      state,
      {
        type: 'addTask',
        id: 't3',
        projectId: 'p2',
        title: 'Send the redline',
        meetingId: 'e1',
      },
      T2,
    );
    expect(next.tasks.t3).toMatchObject({
      projectId: 'p1',
      meetingId: 'e1',
      status: 'open',
      order: 3,
    });
    expect(lastLog(next, 'p1')).toBe(
      'Added action item "Send the redline" to "Review"',
    );
    expect(lastLog(next, 'p2')).not.toContain('Send the redline');
    expect(next.projects.p1?.updatedAt).toBe(T2);
    // The meeting itself is not rewritten.
    expect(next.meetings.e1).toBe(state.meetings.e1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'projects', id: 'p1' },
      { col: 'tasks', id: 't3' },
    ]);
  });

  it('a General meeting’s action item is General’s', () => {
    const state = run(base(), meetingIn(null));
    const { state: next } = at(state, {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Book the room',
      meetingId: 'e1',
    });
    expect(next.tasks.t3).toMatchObject({ projectId: null, meetingId: 'e1' });
    expect(lastLog(next, GENERAL)).toBe(
      'Added action item "Book the room" to "Review"',
    );
  });

  it('a task from no meeting has no meetingId at all', () => {
    expect(base().tasks.t1).not.toHaveProperty('meetingId');
  });

  it('addTask refuses a meeting that is gone', () => {
    expect(() =>
      at(base(), {
        type: 'addTask',
        id: 't3',
        projectId: 'p1',
        title: 'x',
        meetingId: 'e9',
      }),
    ).toThrow('That meeting no longer exists');
  });

  it('deleteMeeting keeps its action items, unlinked', () => {
    const state = run(
      base(),
      meetingIn('p1'),
      {
        type: 'addTask',
        id: 't3',
        projectId: 'p1',
        title: 'Send the redline',
        meetingId: 'e1',
      },
      { type: 'toggleTask', id: 't3', done: true },
    );
    const { state: next, changed } = at(state, {
      type: 'deleteMeeting',
      id: 'e1',
    });
    expect(next.meetings.e1).toBeUndefined();
    expect(next.tasks.t3).toEqual({ ...state.tasks.t3, meetingId: null });
    expect(next.tasks.t1).toBe(state.tasks.t1);
    expect(changed).toContainEqual({ col: 'tasks', id: 't3' });
    expect(changed).not.toContainEqual({ col: 'tasks', id: 't1' });
    expect(lastLog(next, 'p1')).toBe('Deleted meeting "Review"');
  });

  it('moving an action item to another project keeps its meeting', () => {
    const state = run(
      base(),
      meetingIn('p1'),
      { type: 'createProject', id: 'p2', name: 'Hoth' },
      {
        type: 'addTask',
        id: 't3',
        projectId: 'p1',
        title: 'Send the redline',
        meetingId: 'e1',
      },
    );
    const { state: next } = at(state, {
      type: 'moveTask',
      id: 't3',
      projectId: 'p2',
    });
    expect(next.tasks.t3).toMatchObject({ projectId: 'p2', meetingId: 'e1' });
  });
});

describe('topics', () => {
  const meeting: Op = {
    type: 'addMeeting',
    id: 'e1',
    projectId: 'p1',
    title: 'Review',
    date: '2026-10-27',
  };
  const add = (id: string, title: string, after?: string): Op => ({
    type: 'addTopic',
    meetingId: 'e1',
    id,
    title,
    ...(after ? { after } : {}),
  });
  const T2 = '2026-10-24T09:00:00.000Z';
  /** A meeting `e1` on `p1` with topics a, b and c, in that order. */
  const three = () =>
    run(
      base(),
      meeting,
      add('a', 'Shields'),
      add('b', 'Doors'),
      add('c', 'Power'),
    );
  const ids = (state: Snapshot) => state.meetings.e1?.topics?.map((t) => t.id);
  /** Every op bumps the meeting and its project, nothing else in the log. */
  const bumped = (state: Snapshot) => {
    expect(state.meetings.e1?.updatedAt).toBe(T2);
    expect(state.projects.p1?.updatedAt).toBe(T2);
  };

  it('addTopic appends, logs its text and bumps the meeting and project', () => {
    const before = run(base(), meeting);
    expect(before.meetings.e1).not.toHaveProperty('topics');
    const { state, changed } = reduce(freeze(before), add('a', 'Shields'), T2);
    expect(state.meetings.e1?.topics).toEqual([
      { id: 'a', title: 'Shields', done: false, outcome: '' },
    ]);
    expect(lastLog(state, 'p1')).toBe('Added topic "Shields" to "Review"');
    bumped(state);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'meetings', id: 'e1' },
      { col: 'projects', id: 'p1' },
    ]);
  });

  it('addTopic with `carriedFrom` keeps the day and logs a carry', () => {
    const { state } = at(run(base(), meeting), {
      type: 'addTopic',
      meetingId: 'e1',
      id: 'a',
      title: 'Shields',
      carriedFrom: '2026-10-20',
    });
    expect(state.meetings.e1?.topics).toEqual([
      {
        id: 'a',
        title: 'Shields',
        done: false,
        outcome: '',
        carriedFrom: '2026-10-20',
      },
    ]);
    expect(lastLog(state, 'p1')).toBe(
      'Carried topic "Shields" forward to "Review"',
    );
    expect(() =>
      OpSchema.parse({
        type: 'addTopic',
        meetingId: 'e1',
        id: 'b',
        title: 'Doors',
        carriedFrom: '2026-02-30',
      }),
    ).toThrow();
  });

  it('addTopic with `after` inserts right after that topic', () => {
    let state = run(three(), add('d', 'Comms', 'a'));
    expect(ids(state)).toEqual(['a', 'd', 'b', 'c']);
    state = run(state, add('e', 'Exit', 'c'));
    expect(ids(state)).toEqual(['a', 'd', 'b', 'c', 'e']);
    expect(() => at(state, add('f', 'Lost', 'zz'))).toThrow(
      'That topic no longer exists',
    );
  });

  it('addTopic refuses a duplicate id, a missing meeting and topic 51', () => {
    const state = three();
    expect(() => at(state, add('a', 'Again'))).toThrow(
      'That topic already exists',
    );
    expect(() =>
      at(state, { type: 'addTopic', meetingId: 'e9', id: 'x', title: 'X' }),
    ).toThrow('That meeting no longer exists');
    const full = run(
      base(),
      meeting,
      ...Array.from({ length: LIMITS.topicsMax }, (_, i) =>
        add(`t${i}`, `Topic ${i}`),
      ),
    );
    expect(full.meetings.e1?.topics).toHaveLength(LIMITS.topicsMax);
    expect(() => at(full, add('over', 'One more'))).toThrow(
      `A meeting has ${LIMITS.topicsMax} topics at most`,
    );
  });

  it('editTopic changes the title or outcome, silently', () => {
    const state = three();
    const { state: next } = reduce(
      freeze(state),
      {
        type: 'editTopic',
        meetingId: 'e1',
        id: 'b',
        patch: { title: 'Blast doors', outcome: 'Fixed by Friday' },
      },
      T2,
    );
    expect(next.meetings.e1?.topics?.[1]).toEqual({
      id: 'b',
      title: 'Blast doors',
      done: false,
      outcome: 'Fixed by Friday',
    });
    expect(next.activity.p1).toBe(state.activity.p1);
    bumped(next);
    expect(() =>
      at(state, {
        type: 'editTopic',
        meetingId: 'e1',
        id: 'zz',
        patch: { title: 'X' },
      }),
    ).toThrow('That topic no longer exists');
  });

  it('toggleTopic says the outcome, silently, and is idempotent', () => {
    const state = three();
    const op: Op = {
      type: 'toggleTopic',
      meetingId: 'e1',
      id: 'c',
      done: true,
    };
    const { state: next } = reduce(freeze(state), op, T2);
    expect(next.meetings.e1?.topics?.map((t) => t.done)).toEqual([
      false,
      false,
      true,
    ]);
    expect(next.activity.p1).toBe(state.activity.p1);
    bumped(next);
    const again = reduce(freeze(next), op, T1);
    expect(again.state).toBe(next);
    expect(again.changed).toEqual([]);
    const back = reduce(next, { ...op, done: false }, T1).state;
    expect(back.meetings.e1?.topics?.[2]?.done).toBe(false);
  });

  it('reorderTopics takes every id in the new order, silently', () => {
    const state = three();
    const { state: next } = reduce(
      freeze(state),
      { type: 'reorderTopics', meetingId: 'e1', ids: ['c', 'a', 'b'] },
      T2,
    );
    expect(ids(next)).toEqual(['c', 'a', 'b']);
    expect(next.activity.p1).toBe(state.activity.p1);
    bumped(next);
    const same = at(next, {
      type: 'reorderTopics',
      meetingId: 'e1',
      ids: ['c', 'a', 'b'],
    });
    expect(same.state).toBe(next);
  });

  it('reorderTopics refuses a list that omits, repeats or invents an id', () => {
    const state = freeze(three());
    for (const list of [
      ['c', 'a'],
      ['c', 'a', 'a'],
      ['c', 'a', 'b', 'z'],
      ['c', 'a', 'z'],
    ]) {
      expect(() =>
        reduce(
          state,
          { type: 'reorderTopics', meetingId: 'e1', ids: list },
          T2,
        ),
      ).toThrow(OpError);
    }
    expect(ids(state)).toEqual(['a', 'b', 'c']);
    expect(state.meetings.e1?.updatedAt).not.toBe(T2);
  });

  it('deleteTopic logs its text and bumps the meeting and project', () => {
    const { state } = reduce(
      freeze(three()),
      { type: 'deleteTopic', meetingId: 'e1', id: 'b' },
      T2,
    );
    expect(ids(state)).toEqual(['a', 'c']);
    expect(lastLog(state, 'p1')).toBe('Removed topic "Doors" from "Review"');
    bumped(state);
    expect(() =>
      at(state, { type: 'deleteTopic', meetingId: 'e1', id: 'b' }),
    ).toThrow('That topic no longer exists');
  });

  it('logs in General for a meeting without a project', () => {
    const state = run(
      emptySnapshot(),
      { ...meeting, projectId: null } as Op,
      add('a', 'Shields'),
    );
    expect(lastLog(state, GENERAL)).toBe('Added topic "Shields" to "Review"');
  });

  it('deleteMeeting takes its topics with it', () => {
    const { state, changed } = at(three(), { type: 'deleteMeeting', id: 'e1' });
    expect(state.meetings.e1).toBeUndefined();
    expect(changed).toContainEqual({
      col: 'meetings',
      id: 'e1',
      deleted: true,
    });
  });

  it('merge() replaces a meeting, topics and all, by id', () => {
    const state = three();
    const e1 = state.meetings.e1;
    if (!e1) throw new Error('No meeting');
    const incoming = ExportSchema.parse({
      exportedAt: T2,
      meetings: {
        e1: { ...e1, topics: [{ id: 'z', title: 'Only this', done: true }] },
      },
    });
    const { state: next } = merge(state, incoming);
    expect(next.meetings.e1?.topics).toEqual([
      { id: 'z', title: 'Only this', done: true, outcome: '' },
    ]);
  });
});

describe('milestones', () => {
  const add = (id: string, title: string, date: string): Op => ({
    type: 'addMilestone',
    projectId: 'p1',
    id,
    title,
    date,
  });

  it('addMilestone, editMilestone and deleteMilestone log their text', () => {
    let { state, changed } = at(base(), add('m1', 'Launch', '2026-11-14'));
    expect(state.projects.p1?.milestones).toEqual([
      { id: 'm1', title: 'Launch', date: '2026-11-14' },
    ]);
    expect(lastLog(state, 'p1')).toBe(
      'Added milestone "Launch" (Sat 14 Nov 2026)',
    );
    expect(state.projects.p1?.updatedAt).toBe(T1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'projects', id: 'p1' },
    ]);

    const T2 = '2026-10-23T11:00:00.000Z';
    state = reduce(
      state,
      {
        type: 'editMilestone',
        projectId: 'p1',
        id: 'm1',
        patch: { title: 'Go live', date: '2026-11-20' },
      },
      T2,
    ).state;
    expect(state.projects.p1?.milestones).toEqual([
      { id: 'm1', title: 'Go live', date: '2026-11-20' },
    ]);
    expect(lastLog(state, 'p1')).toBe('Edited milestone "Go live"');
    expect(state.projects.p1?.updatedAt).toBe(T2);

    const T3 = '2026-10-23T12:00:00.000Z';
    ({ state, changed } = reduce(
      state,
      { type: 'deleteMilestone', projectId: 'p1', id: 'm1' },
      T3,
    ));
    expect(state.projects.p1?.milestones).toEqual([]);
    expect(lastLog(state, 'p1')).toBe('Deleted milestone "Go live"');
    expect(state.projects.p1?.updatedAt).toBe(T3);
  });

  it('keeps them by date, then title, through adds and edits', () => {
    let state = run(
      base(),
      add('m1', 'Beta', '2026-12-01'),
      add('m2', 'Alpha', '2026-11-01'),
      add('m3', 'Also beta', '2026-12-01'),
    );
    const ids = () => state.projects.p1?.milestones?.map((m) => m.id);
    expect(ids()).toEqual(['m2', 'm3', 'm1']);
    state = at(state, {
      type: 'editMilestone',
      projectId: 'p1',
      id: 'm2',
      patch: { date: '2027-01-01' },
    }).state;
    expect(ids()).toEqual(['m3', 'm1', 'm2']);
  });

  it('reads a project without milestones as none, and refuses what is not there', () => {
    const state = base();
    expect(state.projects.p1).not.toHaveProperty('milestones');
    expect(() =>
      at(state, {
        type: 'editMilestone',
        projectId: 'p1',
        id: 'm9',
        patch: { title: 'x' },
      }),
    ).toThrow('That milestone no longer exists');
    expect(() =>
      at(state, { type: 'deleteMilestone', projectId: 'p1', id: 'm9' }),
    ).toThrow('That milestone no longer exists');
    expect(() =>
      at(state, {
        type: 'addMilestone',
        projectId: 'p9',
        id: 'm1',
        title: 'x',
        date: '2026-11-01',
      }),
    ).toThrow('That project no longer exists');
    const once = run(state, add('m1', 'Launch', '2026-11-14'));
    expect(() => at(once, add('m1', 'Again', '2026-11-15'))).toThrow(
      'That milestone already exists',
    );
  });

  it(`caps a project at ${LIMITS.milestonesMax}`, () => {
    let state = base();
    for (let i = 0; i < LIMITS.milestonesMax; i += 1) {
      state = reduce(state, add(`m${i}`, `M${i}`, '2026-11-01'), T1).state;
    }
    expect(() => at(state, add('one-more', 'Too many', '2026-11-02'))).toThrow(
      `A project has ${LIMITS.milestonesMax} milestones at most`,
    );
  });
});

describe('lists (#298)', () => {
  const T2 = '2026-10-23T11:00:00.000Z';
  /** A list `l1` on p1 with items i1, i2, i3, added at T1. */
  const withList = (): Snapshot =>
    [
      { type: 'addList', id: 'l1', title: 'Offsite', projectId: 'p1' },
      { type: 'addListItem', listId: 'l1', id: 'i1', text: 'Venue' },
      { type: 'addListItem', listId: 'l1', id: 'i2', text: 'Agenda' },
      { type: 'addListItem', listId: 'l1', id: 'i3', text: 'Dinner' },
    ].reduce((s, op) => reduce(s, op as Op, T1).state, base());

  it('addList adds an empty list to its project and logs it there', () => {
    const { state, changed } = at(base(), {
      type: 'addList',
      id: 'l1',
      title: 'Offsite',
      projectId: 'p1',
    });
    expect(state.lists.l1).toEqual({
      id: 'l1',
      projectId: 'p1',
      title: 'Offsite',
      items: [],
      createdAt: T1,
      updatedAt: T1,
    });
    expect(lastLog(state, 'p1')).toBe('Added the list "Offsite"');
    expect(state.projects.p1?.updatedAt).toBe(T1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'lists', id: 'l1' },
      { col: 'projects', id: 'p1' },
    ]);
  });

  it('addList in General logs in General, and trims the title', () => {
    const op = OpSchema.parse({
      type: 'addList',
      id: 'l1',
      title: '  Books to read  ',
      projectId: null,
    });
    const { state } = at(base(), op);
    expect(state.lists.l1).toMatchObject({
      projectId: null,
      title: 'Books to read',
    });
    expect(lastLog(state, GENERAL)).toBe('Added the list "Books to read"');
  });

  it('editList renames and moves it, silently, and bumps both projects', () => {
    const state = run(withList(), {
      type: 'createProject',
      id: 'p2',
      name: 'Falcon',
    });
    const before = state.activity;
    const { state: next, changed } = reduce(
      state,
      { type: 'editList', id: 'l1', title: 'Retreat', projectId: 'p2' },
      T2,
    );
    expect(next.lists.l1).toMatchObject({
      title: 'Retreat',
      projectId: 'p2',
      createdAt: T1,
      updatedAt: T2,
    });
    expect(next.lists.l1?.items).toEqual(state.lists.l1?.items);
    expect(next.activity).toBe(before);
    expect(next.projects.p1?.updatedAt).toBe(T2);
    expect(next.projects.p2?.updatedAt).toBe(T2);
    expect(sorted(changed)).toEqual([
      { col: 'lists', id: 'l1' },
      { col: 'projects', id: 'p1' },
      { col: 'projects', id: 'p2' },
    ]);
    // The same title and project again change nothing.
    expect(
      reduce(
        next,
        { type: 'editList', id: 'l1', title: 'Retreat', projectId: 'p2' },
        T2,
      ).changed,
    ).toEqual([]);
  });

  it('deleteList removes it with its items and logs it in its project', () => {
    const { state, changed } = reduce(
      freeze(withList()),
      { type: 'deleteList', id: 'l1' },
      T2,
    );
    expect(state.lists).toEqual({});
    expect(lastLog(state, 'p1')).toBe('Deleted the list "Offsite"');
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'lists', id: 'l1', deleted: true },
      { col: 'projects', id: 'p1' },
    ]);
  });

  it('addListItem appends, open, and bumps the list without a log line', () => {
    const state = withList();
    const before = state.activity;
    const { state: next, changed } = reduce(
      state,
      { type: 'addListItem', listId: 'l1', id: 'i4', text: 'Travel' },
      T2,
    );
    expect(next.lists.l1?.items.map((i) => i.id)).toEqual([
      'i1',
      'i2',
      'i3',
      'i4',
    ]);
    expect(next.lists.l1?.items[3]).toEqual({
      id: 'i4',
      text: 'Travel',
      done: false,
      createdAt: T2,
      doneAt: null,
    });
    expect(next.lists.l1?.updatedAt).toBe(T2);
    expect(next.projects.p1?.updatedAt).toBe(T2);
    expect(next.activity).toBe(before);
    expect(sorted(changed)).toEqual([
      { col: 'lists', id: 'l1' },
      { col: 'projects', id: 'p1' },
    ]);
  });

  it('editListItem changes the text, silently', () => {
    const state = withList();
    const { state: next } = reduce(
      state,
      { type: 'editListItem', listId: 'l1', id: 'i2', text: 'Agenda draft' },
      T2,
    );
    expect(next.lists.l1?.items[1]).toMatchObject({
      id: 'i2',
      text: 'Agenda draft',
    });
    expect(next.lists.l1?.updatedAt).toBe(T2);
    expect(next.activity).toBe(state.activity);
  });

  it('setListItemDone checks and unchecks, setting doneAt, and is idempotent', () => {
    const state = withList();
    const done = reduce(
      state,
      { type: 'setListItemDone', listId: 'l1', id: 'i1', done: true },
      T2,
    );
    expect(done.state.lists.l1?.items[0]).toMatchObject({
      done: true,
      doneAt: T2,
    });
    expect(done.state.lists.l1?.updatedAt).toBe(T2);
    expect(done.state.activity).toBe(state.activity);
    expect(
      reduce(
        done.state,
        { type: 'setListItemDone', listId: 'l1', id: 'i1', done: true },
        T2,
      ).changed,
    ).toEqual([]);
    const open = reduce(
      done.state,
      { type: 'setListItemDone', listId: 'l1', id: 'i1', done: false },
      T2,
    ).state;
    expect(open.lists.l1?.items[0]).toMatchObject({
      done: false,
      doneAt: null,
    });
  });

  it('deleteListItem removes one item, silently', () => {
    const state = withList();
    const { state: next } = reduce(
      state,
      { type: 'deleteListItem', listId: 'l1', id: 'i2' },
      T2,
    );
    expect(next.lists.l1?.items.map((i) => i.id)).toEqual(['i1', 'i3']);
    expect(next.lists.l1?.updatedAt).toBe(T2);
    expect(next.activity).toBe(state.activity);
  });

  it('reorderListItems takes every item once, in the new order', () => {
    const state = withList();
    const { state: next } = reduce(
      state,
      { type: 'reorderListItems', listId: 'l1', ids: ['i3', 'i1', 'i2'] },
      T2,
    );
    expect(next.lists.l1?.items.map((i) => i.id)).toEqual(['i3', 'i1', 'i2']);
    expect(next.lists.l1?.updatedAt).toBe(T2);
    expect(next.activity).toBe(state.activity);
    // The order it already has changes nothing.
    expect(
      reduce(
        next,
        { type: 'reorderListItems', listId: 'l1', ids: ['i3', 'i1', 'i2'] },
        T2,
      ).changed,
    ).toEqual([]);
  });

  it('refuses a reorder that omits, repeats or invents an item, changing nothing', () => {
    const state = freeze(withList());
    for (const ids of [
      ['i1', 'i2'],
      ['i1', 'i1', 'i2'],
      ['i1', 'i2', 'i3', 'i3'],
      ['i1', 'i2', 'i9'],
    ]) {
      expect(
        () =>
          reduce(state, { type: 'reorderListItems', listId: 'l1', ids }, T2),
        ids.join(','),
      ).toThrow('The items changed; try again');
    }
  });

  it('refuses unknown lists and items, and duplicate ids', () => {
    const state = withList();
    expect(() =>
      at(state, { type: 'addList', id: 'l1', title: 'Again', projectId: null }),
    ).toThrow('That list already exists');
    expect(() =>
      at(state, { type: 'addList', id: 'l2', title: 'X', projectId: 'p9' }),
    ).toThrow('That project no longer exists');
    expect(() =>
      at(state, { type: 'editList', id: 'l9', title: 'X', projectId: null }),
    ).toThrow('That list no longer exists');
    expect(() =>
      at(state, { type: 'editList', id: 'l1', title: 'X', projectId: 'p9' }),
    ).toThrow('That project no longer exists');
    expect(() => at(state, { type: 'deleteList', id: 'l9' })).toThrow(
      'That list no longer exists',
    );
    for (const op of [
      { type: 'addListItem', listId: 'l9', id: 'i9', text: 'X' },
      { type: 'editListItem', listId: 'l9', id: 'i1', text: 'X' },
      { type: 'setListItemDone', listId: 'l9', id: 'i1', done: true },
      { type: 'deleteListItem', listId: 'l9', id: 'i1' },
      { type: 'reorderListItems', listId: 'l9', ids: [] },
    ] as Op[]) {
      expect(() => at(state, op), op.type).toThrow(
        'That list no longer exists',
      );
    }
    for (const op of [
      { type: 'editListItem', listId: 'l1', id: 'i9', text: 'X' },
      { type: 'setListItemDone', listId: 'l1', id: 'i9', done: true },
      { type: 'deleteListItem', listId: 'l1', id: 'i9' },
    ] as Op[]) {
      expect(() => at(state, op), op.type).toThrow(
        'That item no longer exists',
      );
    }
    expect(() =>
      at(state, { type: 'addListItem', listId: 'l1', id: 'i1', text: 'X' }),
    ).toThrow('That item already exists');
  });

  it('requires a title and text, trimmed and at most titleMax', () => {
    for (const op of [
      { type: 'addList', id: 'l2', title: '   ', projectId: null },
      { type: 'editList', id: 'l1', title: '', projectId: null },
      { type: 'addListItem', listId: 'l1', id: 'i9', text: '  ' },
      { type: 'editListItem', listId: 'l1', id: 'i1', text: '' },
      {
        type: 'addListItem',
        listId: 'l1',
        id: 'i9',
        text: 'x'.repeat(LIMITS.titleMax + 1),
      },
      {
        type: 'addList',
        id: 'l2',
        title: 'x'.repeat(LIMITS.titleMax + 1),
        projectId: null,
      },
    ]) {
      expect(OpSchema.safeParse(op).success, JSON.stringify(op)).toBe(false);
    }
    const op = OpSchema.parse({
      type: 'addListItem',
      listId: 'l1',
      id: 'i9',
      text: '  Snacks ',
    }) as OpOf<'addListItem'>;
    expect(op.text).toBe('Snacks');
  });

  it(`caps a list at ${LIMITS.listItemsMax} items`, () => {
    let state = run(base(), {
      type: 'addList',
      id: 'l1',
      title: 'Long',
      projectId: null,
    });
    for (let i = 0; i < LIMITS.listItemsMax; i += 1) {
      state = reduce(
        state,
        { type: 'addListItem', listId: 'l1', id: `i${i}`, text: `Item ${i}` },
        T1,
      ).state;
    }
    expect(() =>
      at(state, { type: 'addListItem', listId: 'l1', id: 'more', text: 'X' }),
    ).toThrow(`A list has ${LIMITS.listItemsMax} items at most`);
  });

  it('deleting a project deletes its lists, and leaves General’s', () => {
    const state = run(
      withList(),
      { type: 'addList', id: 'l2', title: 'Books', projectId: null },
      { type: 'deleteProject', id: 'p1' },
    );
    expect(Object.keys(state.lists)).toEqual(['l2']);
  });
});

describe('whiteboards', () => {
  const item = (id: string, overrides: Partial<BoardItem> = {}): BoardItem => ({
    id,
    boardId: 'p1',
    kind: 'sticky',
    x: 10,
    y: 20,
    w: 200,
    h: 200,
    z: 0,
    color: 'warn',
    text: 'Shield generator',
    points: [],
    ...overrides,
  });
  const add = (b: BoardItem, dayStart?: string): Op =>
    dayStart
      ? { type: 'addBoardItem', item: b, dayStart }
      : { type: 'addBoardItem', item: b };
  const drew = (state: Snapshot) =>
    (state.activity.p1?.events ?? []).filter(
      (e) => e.text === 'Drew on the whiteboard',
    );
  const zs = (state: Snapshot) =>
    Object.fromEntries(Object.values(state.boardItems).map((b) => [b.id, b.z]));

  it('addBoardItem adds the whole item, on a project board or the space’s', () => {
    const { state, changed } = at(base(), add(item('b1')));
    expect(state.boardItems.b1).toEqual(item('b1'));
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'boardItems', id: 'b1' },
    ]);
    // Not project work: the project's updatedAt stays.
    expect(state.projects.p1?.updatedAt).toBe(base().projects.p1?.updatedAt);
    const general = at(base(), add(item('g1', { boardId: GENERAL })));
    expect(general.state.boardItems.g1?.boardId).toBe('general');
    // The space board is silent, always.
    expect(general.changed).toEqual([{ col: 'boardItems', id: 'g1' }]);
  });

  it('refuses an unknown board, a duplicate id and points that do not fit', () => {
    expect(() => at(base(), add(item('b1', { boardId: 'nowhere' })))).toThrow(
      'That project no longer exists',
    );
    const state = run(base(), add(item('b1')));
    expect(() => at(state, add(item('b1')))).toThrow(
      'That item already exists',
    );
    expect(() =>
      at(base(), add(item('a1', { kind: 'arrow', points: [0, 0] }))),
    ).toThrow('An arrow has two ends');
    expect(() =>
      at(base(), add(item('i1', { kind: 'ink', points: [] }))),
    ).toThrow('An ink stroke needs a point');
    expect(() => at(base(), add(item('s1', { points: [0, 0, 1, 1] })))).toThrow(
      'Only arrows and ink have points',
    );
  });

  it('logs "Drew on the whiteboard" once per project per day', () => {
    const day1 = '2026-10-23T09:00:00.000Z';
    let state = reduce(base(), add(item('b1')), day1).state;
    state = reduce(state, add(item('b2')), '2026-10-23T18:00:00.000Z').state;
    state = reduce(
      state,
      { type: 'moveBoardItems', moves: [{ id: 'b1', x: 0, y: 0 }] },
      '2026-10-23T19:00:00.000Z',
    ).state;
    expect(drew(state)).toHaveLength(1);
    expect(lastLog(state, 'p1')).toBe('Drew on the whiteboard');
    // The next UTC day, without the sender's midnight: a new line.
    state = reduce(state, add(item('b3')), '2026-10-24T00:30:00.000Z').state;
    expect(drew(state)).toHaveLength(2);
    // With it, the sender's day decides: 01:00 UTC on the 24th is still
    // the 23rd in UTC−7, whose day began at 07:00 UTC on the 23rd.
    let west = reduce(base(), add(item('b1')), day1).state;
    west = reduce(
      west,
      add(item('b2'), '2026-10-23T07:00:00.000Z'),
      '2026-10-24T01:00:00.000Z',
    ).state;
    expect(drew(west)).toHaveLength(1);
    // Each project has its own line.
    const both = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Falcon' },
      add(item('b1')),
      add(item('b2', { boardId: 'p2' })),
      add(item('b3')),
    );
    expect(drew(both)).toHaveLength(1);
    expect(both.activity.p2?.events[0]?.text).toBe('Drew on the whiteboard');
  });

  it('logs once for a batch of adds', () => {
    const state = run(base(), {
      type: 'batch',
      ops: [add(item('b1')), add(item('b2')), add(item('b3'))],
    } as Op);
    expect(Object.keys(state.boardItems)).toHaveLength(3);
    expect(drew(state)).toHaveLength(1);
  });

  it('editBoardItem changes text, color, size and points, silently', () => {
    const state = run(
      base(),
      add(item('b1')),
      add(item('a1', { kind: 'arrow', text: '', points: [0, 0, 50, 50] })),
    );
    const { state: next, changed } = at(state, {
      type: 'editBoardItem',
      id: 'b1',
      patch: { text: 'Ion cannon', color: 'ok', w: 300, h: 120 },
    });
    expect(next.boardItems.b1).toEqual(
      item('b1', { text: 'Ion cannon', color: 'ok', w: 300, h: 120 }),
    );
    expect(changed).toEqual([{ col: 'boardItems', id: 'b1' }]);
    expect(
      at(state, {
        type: 'editBoardItem',
        id: 'a1',
        patch: { points: [0, 0, 80, -10] },
      }).state.boardItems.a1?.points,
    ).toEqual([0, 0, 80, -10]);
    expect(() =>
      at(state, {
        type: 'editBoardItem',
        id: 'a1',
        patch: { points: [0, 0, 1, 1, 2, 2] },
      }),
    ).toThrow('An arrow has two ends');
    expect(() =>
      at(state, { type: 'editBoardItem', id: 'gone', patch: { text: 'x' } }),
    ).toThrow('That item is no longer there');
  });

  it('moveBoardItems moves a selection in one op, skipping what is gone', () => {
    const state = run(
      base(),
      add(item('b1')),
      add(item('b2', { z: 1 })),
      add(item('a1', { kind: 'arrow', text: '', points: [0, 0, 50, 50] })),
    );
    const { state: next, changed } = at(state, {
      type: 'moveBoardItems',
      moves: [
        { id: 'b1', x: 100, y: -50 },
        { id: 'b2', x: 10, y: 20 }, // where it already is
        { id: 'a1', x: 5, y: 5, points: [0, 0, 95, 15] },
        { id: 'gone', x: 0, y: 0 },
      ],
    });
    expect(next.boardItems.b1).toMatchObject({ x: 100, y: -50 });
    expect(next.boardItems.a1).toMatchObject({
      x: 5,
      y: 5,
      points: [0, 0, 95, 15],
    });
    expect(sorted(changed)).toEqual([
      { col: 'boardItems', id: 'a1' },
      { col: 'boardItems', id: 'b1' },
    ]);
    // Nothing logged for a move.
    expect(next.activity).toBe(state.activity);
  });

  it('raiseBoardItems takes them to the top, keeping their order', () => {
    const state = run(
      base(),
      add(item('b1', { z: 0 })),
      add(item('b2', { z: 1 })),
      add(item('b3', { z: 2 })),
      add(item('b4', { z: 3 })),
      add(item('g1', { boardId: GENERAL, z: 50 })),
    );
    const { state: next } = at(state, {
      type: 'raiseBoardItems',
      ids: ['b2', 'b1'],
    });
    // Another board's z does not count.
    expect(zs(next)).toEqual({ b1: 4, b2: 5, b3: 2, b4: 3, g1: 50 });
    // Already on top: nothing changes.
    expect(
      at(state, { type: 'raiseBoardItems', ids: ['b4', 'b3'] }).changed,
    ).toEqual([]);
    expect(
      at(state, { type: 'raiseBoardItems', ids: ['gone'] }).changed,
    ).toEqual([]);
  });

  it('lowerBoardItems takes them to the bottom, keeping their order', () => {
    const state = run(
      base(),
      add(item('b1', { z: 0 })),
      add(item('b2', { z: 1 })),
      add(item('b3', { z: 2 })),
      add(item('b4', { z: 3 })),
    );
    const { state: next } = at(state, {
      type: 'lowerBoardItems',
      ids: ['b4', 'b3'],
    });
    expect(zs(next)).toEqual({ b1: 0, b2: 1, b3: -2, b4: -1 });
    expect(
      at(state, { type: 'lowerBoardItems', ids: ['b1', 'b2'] }).changed,
    ).toEqual([]);
  });

  it('deleteBoardItems removes them, silently, skipping what is gone', () => {
    const state = run(base(), add(item('b1')), add(item('b2')));
    const { state: next, changed } = at(state, {
      type: 'deleteBoardItems',
      ids: ['b1', 'gone'],
    });
    expect(Object.keys(next.boardItems)).toEqual(['b2']);
    expect(changed).toEqual([{ col: 'boardItems', id: 'b1', deleted: true }]);
  });

  it('deleteProject deletes its whiteboard and leaves the others', () => {
    const state = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Falcon' },
      add(item('b1')),
      add(item('b2', { boardId: 'p2' })),
      add(item('g1', { boardId: GENERAL })),
    );
    const { state: next, changed } = at(state, {
      type: 'deleteProject',
      id: 'p1',
    });
    expect(Object.keys(next.boardItems).sort()).toEqual(['b2', 'g1']);
    expect(changed).toContainEqual({
      col: 'boardItems',
      id: 'b1',
      deleted: true,
    });
  });

  it(`caps a board at ${LIMITS.boardItemsMax} items`, () => {
    const full: Snapshot['boardItems'] = {};
    for (let i = 0; i < LIMITS.boardItemsMax; i += 1) {
      full[`b${i}`] = item(`b${i}`, { z: i });
    }
    const crowded = { ...base(), boardItems: full };
    expect(() => at(crowded, add(item('one-more')))).toThrow(
      `A whiteboard has ${LIMITS.boardItemsMax} items at most`,
    );
    // Another board still has room.
    expect(
      at(crowded, add(item('g1', { boardId: GENERAL }))).state.boardItems.g1,
    ).toBeDefined();
  });

  it('the schema bounds text, ink points, coordinates and colors', () => {
    const op = (b: Partial<BoardItem>) =>
      OpSchema.safeParse(add(item('b1', b))).success;
    expect(op({})).toBe(true);
    expect(op({ text: 'x'.repeat(LIMITS.boardTextMax) })).toBe(true);
    expect(op({ text: 'x'.repeat(LIMITS.boardTextMax + 1) })).toBe(false);
    const ink = (n: number) => Array.from({ length: n }, (_, i) => i % 50);
    expect(op({ kind: 'ink', points: ink(LIMITS.inkPointsMax) })).toBe(true);
    expect(op({ kind: 'ink', points: ink(LIMITS.inkPointsMax + 2) })).toBe(
      false,
    );
    expect(op({ kind: 'ink', points: [0, 0, 1] })).toBe(false);
    expect(op({ x: LIMITS.boardCoordMax, y: -LIMITS.boardCoordMax })).toBe(
      true,
    );
    expect(op({ x: LIMITS.boardCoordMax + 1 })).toBe(false);
    expect(op({ kind: 'ink', points: [0, LIMITS.boardCoordMax + 1] })).toBe(
      false,
    );
    expect(op({ w: -1 })).toBe(false);
    expect(op({ color: '#ff0000' as never })).toBe(false);
    expect(
      OpSchema.safeParse({
        type: 'moveBoardItems',
        moves: Array.from({ length: LIMITS.batchMax + 1 }, (_, i) => ({
          id: `b${i}`,
          x: 0,
          y: 0,
        })),
      }).success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({ type: 'deleteBoardItems', ids: ['b1', 'b1'] })
        .success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({ type: 'editBoardItem', id: 'b1', patch: {} })
        .success,
    ).toBe(false);
  });
});

describe('people', () => {
  it('at most one person is me', () => {
    let state = run(
      base(),
      { type: 'addPerson', id: 'u2', name: 'Han Solo', me: true },
      { type: 'addPerson', id: 'u3', name: 'Chewbacca' },
    );
    expect(state.people.u2?.me).toBe(true);
    state = at(state, {
      type: 'editPerson',
      id: 'u3',
      patch: { me: true },
    }).state;
    expect(Object.values(state.people).filter((p) => p.me)).toEqual([
      {
        id: 'u3',
        name: 'Chewbacca',
        role: '',
        location: '',
        notes: '',
        me: true,
      },
    ]);
    state = at(state, {
      type: 'addPerson',
      id: 'u4',
      name: 'Lando',
      me: true,
    }).state;
    expect(
      Object.values(state.people)
        .filter((p) => p.me)
        .map((p) => p.id),
    ).toEqual(['u4']);
  });

  it('adds a person with a location, edits it and clears it', () => {
    let state = at(base(), {
      type: 'addPerson',
      id: 'u2',
      name: 'Han Solo',
      role: 'Pilot',
      location: 'Corellia',
    }).state;
    expect(state.people.u2?.location).toBe('Corellia');
    expect(state.people.u1?.location).toBe('');
    state = at(state, {
      type: 'editPerson',
      id: 'u2',
      patch: { location: 'Hoth' },
    }).state;
    expect(state.people.u2).toEqual({
      id: 'u2',
      name: 'Han Solo',
      role: 'Pilot',
      location: 'Hoth',
      notes: '',
      me: false,
    });
    state = at(state, {
      type: 'editPerson',
      id: 'u2',
      patch: { location: '' },
    }).state;
    expect(state.people.u2?.location).toBe('');
  });

  it('adds a person with notes and edits them, mentions as tokens', () => {
    let state = at(base(), {
      type: 'addPerson',
      id: 'u2',
      name: 'Han Solo',
      notes: 'Owes @{u1} a ship',
    }).state;
    expect(state.people.u2?.notes).toBe('Owes @{u1} a ship');
    state = at(state, {
      type: 'editPerson',
      id: 'u2',
      patch: { notes: '' },
    }).state;
    expect(state.people.u2?.notes).toBe('');
    expect(
      OpSchema.safeParse({
        type: 'editPerson',
        id: 'u2',
        patch: { notes: 'x'.repeat(LIMITS.bodyMax + 1) },
      }).success,
    ).toBe(false);
  });

  it('reads a person saved before locations with none', () => {
    const person = PersonSchema.parse({ id: 'u9', name: 'Wedge', role: '' });
    expect(person.location).toBeUndefined();
    expect(person.notes).toBeUndefined();
    expect(
      OpSchema.safeParse({
        type: 'editPerson',
        id: 'u9',
        patch: { location: 'x'.repeat(LIMITS.nameMax + 1) },
      }).success,
    ).toBe(false);
  });

  it('setBlocked logs who it waits on, and unblocking', () => {
    let state = base();
    state = at(state, {
      type: 'setBlocked',
      id: 't1',
      blocked: { on: 'u1', note: 'Needs the budget' },
    }).state;
    expect(state.tasks.t1?.blocked).toEqual({
      on: 'u1',
      note: 'Needs the budget',
    });
    expect(lastLog(state, 'p1')).toBe('Blocked "Heaters" on Leia Organa');
    expect(state.projects.p1?.updatedAt).toBe(T1);
    // The same again changes nothing.
    expect(
      at(state, {
        type: 'setBlocked',
        id: 't1',
        blocked: { on: 'u1', note: 'Needs the budget' },
      }).changed,
    ).toEqual([]);
    state = at(state, {
      type: 'setBlocked',
      id: 't2',
      blocked: { on: null, note: '' },
    }).state;
    expect(lastLog(state, 'p1')).toBe('Blocked "Doors"');
    state = at(state, { type: 'setBlocked', id: 't1', blocked: null }).state;
    expect(lastLog(state, 'p1')).toBe('Unblocked "Heaters"');
    // A task that never had the field is not blocked.
    expect(
      at(base(), { type: 'setBlocked', id: 't1', blocked: null }).changed,
    ).toEqual([]);
    expect(() =>
      at(base(), {
        type: 'setBlocked',
        id: 't1',
        blocked: { on: 'ghost', note: '' },
      }),
    ).toThrow('That person no longer exists');
  });

  it('decisions: propose, decide (dated), revisit, edit, delete, with their log lines', () => {
    let state = base();
    state = at(state, {
      type: 'addDecision',
      id: 'd1',
      projectId: 'p1',
      title: 'Move to Hoth',
      deciders: ['u1'],
    }).state;
    expect(state.decisions.d1).toMatchObject({
      status: 'proposed',
      decidedAt: '',
      rationale: '',
      deciders: ['u1'],
    });
    expect(lastLog(state, 'p1')).toBe('Proposed "Move to Hoth"');
    state = at(state, {
      type: 'setDecisionStatus',
      id: 'd1',
      status: 'decided',
      day: '2026-10-21',
    }).state;
    expect(state.decisions.d1?.decidedAt).toBe('2026-10-21');
    expect(lastLog(state, 'p1')).toBe('Decided "Move to Hoth"');
    state = at(state, {
      type: 'setDecisionStatus',
      id: 'd1',
      status: 'revisited',
    }).state;
    expect(lastLog(state, 'p1')).toBe('Revisited "Move to Hoth"');
    // Deciding again keeps the first date.
    state = at(state, {
      type: 'setDecisionStatus',
      id: 'd1',
      status: 'decided',
    }).state;
    expect(state.decisions.d1?.decidedAt).toBe('2026-10-21');
    expect(
      at(state, { type: 'setDecisionStatus', id: 'd1', status: 'decided' })
        .changed,
    ).toEqual([]);
    state = at(state, {
      type: 'editDecision',
      id: 'd1',
      patch: { rationale: 'Further from the core' },
    }).state;
    expect(lastLog(state, 'p1')).toBe('Edited decision "Move to Hoth"');
    state = at(state, { type: 'deleteDecision', id: 'd1' }).state;
    expect(state.decisions.d1).toBeUndefined();
    expect(lastLog(state, 'p1')).toBe('Deleted decision "Move to Hoth"');
  });

  it('a decision made decided starts dated; it outlives its project and deciders', () => {
    let state = run(
      base(),
      {
        type: 'addDecision',
        id: 'd1',
        projectId: 'p1',
        title: 'Shields first',
        status: 'decided',
        decidedAt: '2026-10-01',
        deciders: ['u1'],
      },
      { type: 'removePerson', id: 'u1' },
    );
    expect(lastLog(state, 'p1')).toBe('Decided "Shields first"');
    expect(state.decisions.d1?.deciders).toEqual([]);
    state = run(state, { type: 'deleteProject', id: 'p1' });
    expect(state.decisions.d1?.projectId).toBeNull();
  });

  it('organizeOrgs makes orgs from project text, links them, and is idempotent', () => {
    let state = run(
      base(),
      { type: 'editProject', id: 'p1', patch: { org: 'Rebel Alliance' } },
      {
        type: 'createProject',
        id: 'p2',
        name: 'Falcon',
        org: 'rebel alliance',
      },
      { type: 'createProject', id: 'p3', name: 'Yavin', org: 'Corellia' },
    );
    const plan = {
      type: 'organizeOrgs' as const,
      orgs: [
        { id: 'o1', name: 'Rebel Alliance' },
        { id: 'o2', name: 'Corellia', kind: 'vendor' as const },
      ],
    };
    state = at(state, plan).state;
    expect(Object.keys(state.orgs).sort()).toEqual(['o1', 'o2']);
    expect(state.orgs.o2?.kind).toBe('vendor');
    expect(state.projects.p1?.orgId).toBe('o1');
    // Case does not matter.
    expect(state.projects.p2?.orgId).toBe('o1');
    expect(state.projects.p3?.orgId).toBe('o2');
    expect(lastLog(state, 'general')).toBe(
      'Organized orgs: 2 new, 3 projects linked',
    );
    // Again, even with fresh ids: nothing changes.
    expect(
      at(state, {
        type: 'organizeOrgs',
        orgs: [{ id: 'o9', name: 'Rebel Alliance' }],
      }).changed,
    ).toEqual([]);
  });

  it('renaming an org renames it on its projects; deleting keeps the text', () => {
    let state = run(
      base(),
      { type: 'addOrg', id: 'o1', name: 'Alliance' },
      {
        type: 'editProject',
        id: 'p1',
        patch: { org: 'Alliance', orgId: 'o1' },
      },
      { type: 'editOrg', id: 'o1', patch: { name: 'Rebel Alliance' } },
    );
    expect(state.projects.p1).toMatchObject({
      org: 'Rebel Alliance',
      orgId: 'o1',
    });
    expect(() =>
      at(state, { type: 'addOrg', id: 'o2', name: 'rebel alliance' }),
    ).toThrow('There is already an org called rebel alliance');
    state = at(state, { type: 'deleteOrg', id: 'o1' }).state;
    expect(state.orgs.o1).toBeUndefined();
    expect(state.projects.p1?.org).toBe('Rebel Alliance');
    expect(state.projects.p1?.orgId).toBeUndefined();
    expect(() =>
      at(state, { type: 'editProject', id: 'p1', patch: { orgId: 'o1' } }),
    ).toThrow('That org no longer exists');
  });

  it('a template starts a project with its tasks in order and its tags', () => {
    let state = run(emptySnapshot(), {
      type: 'addTemplate',
      id: 'tp',
      name: 'Kickoff',
      tasks: [
        { title: 'Kickoff call', priority: 'high', tags: ['setup'] },
        { title: 'Access requests', priority: 'none', tags: [] },
      ],
      defaultTags: ['client', 'new'],
    });
    state = at(state, {
      type: 'createProject',
      id: 'p1',
      name: 'Echo Base',
      tags: ['new'],
      template: { id: 'tp', taskIds: ['k1', 'k2'] },
    }).state;
    expect(state.projects.p1?.tags).toEqual(['new', 'client']);
    expect(state.tasks.k1).toMatchObject({
      title: 'Kickoff call',
      projectId: 'p1',
      priority: 'high',
      tags: ['setup'],
      order: 1,
      status: 'open',
    });
    expect(state.tasks.k2?.order).toBe(2);
    expect(lastLog(state, 'p1')).toBe(
      'Created project from template "Kickoff"',
    );
    // Ids must match the template's tasks one for one.
    expect(() =>
      at(state, {
        type: 'createProject',
        id: 'p2',
        name: 'Hoth',
        template: { id: 'tp', taskIds: ['x1'] },
      }),
    ).toThrow('That template changed. Try again.');
    expect(() =>
      at(state, {
        type: 'createProject',
        id: 'p3',
        name: 'Hoth',
        template: { id: 'gone', taskIds: [] },
      }),
    ).toThrow('That template no longer exists');
    state = run(
      state,
      { type: 'editTemplate', id: 'tp', patch: { name: 'Client kickoff' } },
      { type: 'deleteTemplate', id: 'tp' },
    );
    expect(state.templates.tp).toBeUndefined();
  });

  it('a note template keeps its body and stays a note template', () => {
    let state = run(emptySnapshot(), {
      type: 'addTemplate',
      id: 'nt',
      name: 'Weekly 1:1',
      body: '## Wins\n-',
    });
    expect(state.templates.nt).toMatchObject({
      name: 'Weekly 1:1',
      body: '## Wins\n-',
      tasks: [],
      defaultTags: [],
    });
    // Templates are not project work: nothing is logged.
    expect(state.activity).toEqual({});
    state = run(state, {
      type: 'editTemplate',
      id: 'nt',
      patch: { name: '1:1', body: '## Blockers' },
    });
    expect(state.templates.nt).toMatchObject({
      name: '1:1',
      body: '## Blockers',
    });
    expect(() =>
      at(state, {
        type: 'addTemplate',
        id: 'n2',
        name: 'Mixed',
        body: 'x',
        tasks: [{ title: 'Kickoff', priority: 'none', tags: [] }],
      }),
    ).toThrow('A note template has no tasks or tags');
    expect(() =>
      at(state, {
        type: 'editTemplate',
        id: 'nt',
        patch: { defaultTags: ['client'] },
      }),
    ).toThrow('A note template has no tasks or tags');
    expect(() =>
      at(state, {
        type: 'createProject',
        id: 'p1',
        name: 'Echo Base',
        template: { id: 'nt', taskIds: [] },
      }),
    ).toThrow('That is a note template');
    state = run(state, { type: 'addTemplate', id: 'tp', name: 'Kickoff' });
    expect(state.templates.tp?.body).toBeUndefined();
    expect(() =>
      at(state, { type: 'editTemplate', id: 'tp', patch: { body: 'x' } }),
    ).toThrow('That is a project template');
  });

  it('a note template’s body is checked like a note’s', () => {
    for (const body of ['', '   ', 'x'.repeat(LIMITS.bodyMax + 1)]) {
      expect(
        OpSchema.safeParse({ type: 'addTemplate', id: 'n', name: 'N', body })
          .success,
      ).toBe(false);
    }
  });

  it('removePerson keeps a task blocked but on no one listed', () => {
    const state = run(base(), {
      type: 'setBlocked',
      id: 't1',
      blocked: { on: 'u1', note: 'Budget' },
    });
    const next = at(state, { type: 'removePerson', id: 'u1' }).state;
    expect(next.tasks.t1?.blocked).toEqual({ on: null, note: 'Budget' });
  });

  it('removePerson unassigns them and drops them from members and attendees; mentions stay', () => {
    const state = run(
      base(),
      {
        type: 'editTask',
        id: 't1',
        patch: { assignee: 'u1', desc: 'Ask @{u1}' },
      },
      { type: 'addPerson', id: 'u2', name: 'Han Solo' },
      { type: 'editTask', id: 't2', patch: { assignee: 'u2' } },
      { type: 'editProject', id: 'p1', patch: { members: ['u1', 'u2'] } },
      {
        type: 'addMeeting',
        id: 'e1',
        projectId: 'p1',
        title: 'Briefing',
        date: '2026-10-27',
        attendees: ['u2', 'u1'],
      },
    );
    const { state: next } = at(state, { type: 'removePerson', id: 'u1' });
    expect(next.people.u1).toBeUndefined();
    expect(next.tasks.t1).toMatchObject({ assignee: '', desc: 'Ask @{u1}' });
    expect(next.tasks.t2?.assignee).toBe('u2');
    expect(next.projects.p1?.members).toEqual(['u2']);
    expect(next.meetings.e1?.attendees).toEqual(['u2']);
  });
});

describe('generic ops and the log', () => {
  it('put replaces a whole document; remove deletes one', () => {
    const doc = {
      ...(base().tasks.t1 as NonNullable<Snapshot['tasks']['t1']>),
    };
    doc.title = 'Replaced';
    const { state, changed } = at(base(), { type: 'put', col: 'tasks', doc });
    expect(state.tasks.t1?.title).toBe('Replaced');
    expect(changed).toEqual([{ col: 'tasks', id: 't1' }]);
    const removed = at(state, { type: 'remove', col: 'tasks', id: 't1' });
    expect(removed.changed).toEqual([
      { col: 'tasks', id: 't1', deleted: true },
    ]);
  });

  it('log prepends to a project or General', () => {
    const { state } = at(base(), { type: 'log', scope: 'p1', text: 'Hello' });
    expect(state.activity.p1?.events[0]).toEqual({ t: T1, text: 'Hello' });
    expect(
      at(base(), { type: 'log', scope: GENERAL, text: 'Hi' }).state.activity
        .general?.events[0]?.text,
    ).toBe('Hi');
    expect(() => at(base(), { type: 'log', scope: 'p9', text: 'x' })).toThrow(
      'That project no longer exists',
    );
  });

  it('keeps the newest 150 activity entries', () => {
    let state = base();
    for (let i = 0; i < LIMITS.activityMax + 10; i += 1) {
      state = reduce(
        state,
        { type: 'log', scope: 'p1', text: `line ${i}` },
        T1,
      ).state;
    }
    const events = state.activity.p1?.events ?? [];
    expect(events).toHaveLength(LIMITS.activityMax);
    expect(events[0]?.text).toBe(`line ${LIMITS.activityMax + 9}`);
  });

  it('clips a log line that would not fit', () => {
    const title = 'x'.repeat(LIMITS.titleMax);
    const state = run(
      base(),
      { type: 'createProject', id: 'p2', name: 'y'.repeat(LIMITS.nameMax) },
      { type: 'addTask', id: 't9', projectId: 'p1', title },
      { type: 'moveTask', id: 't9', projectId: 'p2' },
    );
    const text = lastLog(state, 'p1') ?? '';
    expect(text.length).toBe(LIMITS.activityTextMax);
    expect(text.endsWith('…')).toBe(true);
  });

  it('refuses a document over the size limit', () => {
    const doc = {
      ...(base().tasks.t1 as NonNullable<Snapshot['tasks']['t1']>),
      desc: '𝕏'.repeat(LIMITS.docBytes / 4 + 1),
    };
    expect(() => at(base(), { type: 'put', col: 'tasks', doc })).toThrow(
      'That is too big to save',
    );
  });
});

describe('batch', () => {
  it('applies every op as one change, logging each', () => {
    const { state, changed } = at(base(), {
      type: 'batch',
      ops: [
        { type: 'toggleTask', id: 't1', done: true },
        { type: 'toggleTask', id: 't2', done: true },
      ],
    });
    expect(state.tasks.t1?.status).toBe('done');
    expect(state.tasks.t2?.status).toBe('done');
    expect(state.activity.p1?.events.slice(0, 2).map((e) => e.text)).toEqual([
      'Closed "Doors"',
      'Closed "Heaters"',
    ]);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'projects', id: 'p1' },
      { col: 'tasks', id: 't1' },
      { col: 'tasks', id: 't2' },
    ]);
  });

  it('is all or nothing', () => {
    const state = freeze(base());
    expect(() =>
      reduce(
        state,
        {
          type: 'batch',
          ops: [
            { type: 'toggleTask', id: 't1', done: true },
            { type: 'deleteTask', id: 'ghost' },
          ],
        },
        T1,
      ),
    ).toThrow('That task no longer exists');
    expect(state.tasks.t1?.status).toBe('open');
  });
});

describe('undo of a bulk change (#235)', () => {
  function taskOf(state: Snapshot, id: string): Task {
    const t = state.tasks[id];
    if (!t) throw new Error(`no task ${id}`);
    return t;
  }

  /** Run `ops` as one batch and return the batch that undoes it. */
  function change(state: Snapshot, ops: Op[]) {
    const before = Object.values(state.tasks);
    const after = run(state, {
      type: 'batch',
      ops: ops as OpOf<'batch'>['ops'],
    });
    const undo: Op = { type: 'batch', ops: undoTaskOps(before, ops) };
    return { after, undo };
  }

  it('restoreTask puts a deleted task back as it was, and logs', () => {
    const state = base();
    const t2 = taskOf(state, 't2');
    const deleted = run(state, { type: 'deleteTask', id: 't2' });
    const { state: next } = at(deleted, { type: 'restoreTask', task: t2 });
    expect(next.tasks.t2).toEqual({ ...t2, updatedAt: T1 });
    expect(lastLog(next, 'p1')).toBe('Restored task "Doors"');
    expect(next.projects.p1?.updatedAt).toBe(T1);
  });

  it('restoreTask refuses a taken id or a project that has gone', () => {
    const state = base();
    const t2 = taskOf(state, 't2');
    expect(() => at(state, { type: 'restoreTask', task: t2 })).toThrow(
      'That task already exists',
    );
    const gone = run(
      state,
      { type: 'deleteTask', id: 't2' },
      { type: 'deleteProject', id: 'p1' },
    );
    expect(() => at(gone, { type: 'restoreTask', task: t2 })).toThrow(
      'That project no longer exists',
    );
  });

  it('restoreTask drops an assignee, blocker or meeting that has gone', () => {
    const state = run(
      base(),
      { type: 'editTask', id: 't2', patch: { assignee: 'u1' } },
      { type: 'setBlocked', id: 't2', blocked: { on: 'u1', note: 'Waiting' } },
    );
    const t2 = taskOf(state, 't2');
    const gone = run(
      state,
      { type: 'deleteTask', id: 't2' },
      { type: 'removePerson', id: 'u1' },
    );
    const back = at(gone, {
      type: 'restoreTask',
      task: { ...t2, meetingId: 'm-gone' },
    }).state.tasks.t2;
    expect(back?.assignee).toBe('');
    expect(back?.blocked).toEqual({ on: null, note: 'Waiting' });
    expect(back?.meetingId).toBeUndefined();
  });

  it('undoes a close, a move, an edit and a delete with checked ops', () => {
    const state = run(base(), {
      type: 'createProject',
      id: 'p2',
      name: 'Hoth',
    });
    for (const ops of [
      [
        { type: 'toggleTask', id: 't1', done: true },
        { type: 'toggleTask', id: 't2', done: true },
      ],
      [{ type: 'moveTask', id: 't1', projectId: 'p2' }],
      [{ type: 'editTask', id: 't1', patch: { due: '2026-11-01' } }],
      [
        { type: 'setDecide', id: 't1', decide: true },
        { type: 'setDecide', id: 't2', decide: true },
      ],
      [{ type: 'deleteTask', id: 't1' }],
    ] as Op[][]) {
      const { after, undo } = change(state, ops);
      expect(
        undo.type === 'batch' && undo.ops.map((o) => o.type),
      ).not.toContain('put');
      const back = run(after, undo);
      for (const id of ['t1', 't2']) {
        const { updatedAt: _a, order: _o, ...was } = taskOf(state, id);
        const { updatedAt: _b, order: _p, ...now } = taskOf(back, id);
        // Never set and set to false read the same (`decideOf`).
        expect({ ...now, decide: now.decide ?? false }).toEqual({
          ...was,
          decide: was.decide ?? false,
        });
      }
    }
  });

  it("keeps another client's edit made between the change and its Undo", () => {
    const state = run(base(), {
      type: 'createProject',
      id: 'p2',
      name: 'Hoth',
    });
    const { after, undo } = change(state, [
      { type: 'moveTask', id: 't1', projectId: 'p2' },
      { type: 'editTask', id: 't2', patch: { assignee: 'u1' } },
    ]);
    // Another tab (or MCP) renames one and dates the other.
    const edited = run(
      after,
      { type: 'editTask', id: 't1', patch: { title: 'Fix the heaters' } },
      { type: 'editTask', id: 't2', patch: { due: '2026-11-02' } },
    );
    const back = run(edited, undo);
    expect(back.tasks.t1?.projectId).toBe('p1');
    expect(back.tasks.t1?.title).toBe('Fix the heaters');
    expect(back.tasks.t2?.assignee).toBe('');
    expect(back.tasks.t2?.due).toBe('2026-11-02');
  });

  it('refuses an Undo that would point at a project deleted since', () => {
    const state = run(base(), {
      type: 'createProject',
      id: 'p2',
      name: 'Hoth',
    });
    const moved = change(state, [
      { type: 'moveTask', id: 't1', projectId: 'p2' },
    ]);
    const gone = run(moved.after, { type: 'deleteProject', id: 'p1' });
    expect(() => at(gone, moved.undo)).toThrow('That project no longer exists');

    const deleted = change(state, [{ type: 'deleteTask', id: 't2' }]);
    const gone2 = run(deleted.after, { type: 'deleteProject', id: 'p1' });
    expect(() => at(gone2, deleted.undo)).toThrow(
      'That project no longer exists',
    );
  });
});

describe('to decide (#328)', () => {
  it('addTask takes decide, and leaves it out when false', () => {
    const { state } = at(base(), {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Pick a hangar',
      decide: true,
    });
    expect(state.tasks.t3?.decide).toBe(true);
    const plain = at(base(), {
      type: 'addTask',
      id: 't3',
      projectId: 'p1',
      title: 'Sweep',
      decide: false,
    }).state;
    expect(plain.tasks.t3).not.toHaveProperty('decide');
  });

  it('editTask takes decide in its patch', () => {
    const { state } = at(base(), {
      type: 'editTask',
      id: 't1',
      patch: { decide: true },
    });
    expect(state.tasks.t1).toMatchObject({ decide: true, updatedAt: T1 });
    expect(lastLog(state, 'p1')).toBe('Edited task "Heaters"');
  });

  it('setDecide marks a task to decide and decided, logs and bumps', () => {
    const { state, changed } = at(base(), {
      type: 'setDecide',
      id: 't1',
      decide: true,
    });
    expect(state.tasks.t1).toMatchObject({ decide: true, updatedAt: T1 });
    expect(lastLog(state, 'p1')).toBe('Marked "Heaters" to decide');
    expect(state.projects.p1?.updatedAt).toBe(T1);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p1' },
      { col: 'projects', id: 'p1' },
      { col: 'tasks', id: 't1' },
    ]);
    const decided = at(state, { type: 'setDecide', id: 't1', decide: false });
    expect(decided.state.tasks.t1?.decide).toBe(false);
    expect(lastLog(decided.state, 'p1')).toBe('Decided "Heaters"');
  });

  it('setDecide is idempotent, absent reading as false', () => {
    const state = base();
    expect(state.tasks.t1).not.toHaveProperty('decide');
    const same = at(state, { type: 'setDecide', id: 't1', decide: false });
    expect(same.state).toBe(state);
    expect(same.changed).toEqual([]);
    const marked = run(state, { type: 'setDecide', id: 't1', decide: true });
    const again = at(marked, { type: 'setDecide', id: 't1', decide: true });
    expect(again.changed).toEqual([]);
  });

  it('setDecide refuses a task that is gone', () => {
    expect(() =>
      at(base(), { type: 'setDecide', id: 'nope', decide: true }),
    ).toThrow('That task no longer exists');
  });
});

describe('filing a note (#328)', () => {
  const T2 = '2026-10-23T12:00:00.000Z';
  const withNotes = (): Snapshot =>
    run(
      base(),
      { type: 'createProject', id: 'p2', name: 'Hoth Ops' },
      { type: 'addNote', id: 'n1', projectId: null, body: 'Loose thought' },
      { type: 'addNote', id: 'n2', projectId: 'p1', body: 'On Echo' },
    );

  it('moveNote files a General note to a project, keeping id and createdAt', () => {
    const state = withNotes();
    const before = state.notes.n1;
    const { state: next, changed } = at(
      state,
      { type: 'moveNote', id: 'n1', projectId: 'p2' },
      T2,
    );
    expect(next.notes.n1).toEqual({ ...before, projectId: 'p2' });
    expect(Object.keys(next.notes).sort()).toEqual([
      'n1',
      'n2',
      'p1-notepad',
      'p2-notepad',
    ]);
    expect(lastLog(next, 'p2')).toBe('Filed a note to "Hoth Ops"');
    expect(next.projects.p2?.updatedAt).toBe(T2);
    expect(sorted(changed)).toEqual([
      { col: 'activity', id: 'p2' },
      { col: 'notes', id: 'n1' },
      { col: 'projects', id: 'p2' },
    ]);
  });

  it('moveNote moves a project note to another project or to General, bumping both', () => {
    const state = withNotes();
    const across = at(
      state,
      { type: 'moveNote', id: 'n2', projectId: 'p2' },
      T2,
    );
    expect(across.state.notes.n2?.projectId).toBe('p2');
    expect(across.state.projects.p1?.updatedAt).toBe(T2);
    expect(across.state.projects.p2?.updatedAt).toBe(T2);
    const home = at(state, { type: 'moveNote', id: 'n2', projectId: null }, T2);
    expect(home.state.notes.n2?.projectId).toBeNull();
    expect(lastLog(home.state, GENERAL)).toBe('Filed a note to "General"');
    expect(home.state.projects.p1?.updatedAt).toBe(T2);
  });

  it('moveNote to where it already is changes nothing', () => {
    const state = withNotes();
    const result = at(state, { type: 'moveNote', id: 'n2', projectId: 'p1' });
    expect(result.state).toBe(state);
    expect(result.changed).toEqual([]);
  });

  it('moveNote refuses a meeting note, a task note, the Notepad and a missing project', () => {
    const state = run(
      withNotes(),
      {
        type: 'addMeeting',
        id: 'm1',
        projectId: 'p1',
        title: 'Standup',
        date: '2026-10-27',
      },
      {
        type: 'addNote',
        id: 'n3',
        projectId: 'p1',
        body: 'Prep',
        meetingId: 'm1',
      },
      { type: 'addNote', id: 'n4', projectId: 'p1', body: 'Log', taskId: 't1' },
      { type: 'writeNotepad', id: 'pad', body: 'Scratch' },
    );
    expect(() =>
      at(state, { type: 'moveNote', id: 'n3', projectId: 'p2' }),
    ).toThrow(new OpError('That note belongs to a meeting'));
    expect(() =>
      at(state, { type: 'moveNote', id: 'n4', projectId: 'p2' }),
    ).toThrow(new OpError('That note belongs to a task'));
    expect(() =>
      at(state, { type: 'moveNote', id: 'pad', projectId: 'p2' }),
    ).toThrow(new OpError('The Notepad cannot be filed'));
    expect(() =>
      at(state, { type: 'moveNote', id: 'n1', projectId: 'p9' }),
    ).toThrow(new OpError('That project no longer exists'));
    expect(() =>
      at(state, { type: 'moveNote', id: 'nope', projectId: 'p2' }),
    ).toThrow(new OpError('That note no longer exists'));
  });

  it('old clients’ list and Notepad ops still reduce', () => {
    const state = run(
      base(),
      { type: 'addList', id: 'l1', title: 'Offsite', projectId: 'p1' },
      { type: 'addListItem', listId: 'l1', id: 'i1', text: 'Venue' },
      { type: 'writeNotepad', id: 'pad', body: 'Scratch' },
    );
    expect(state.lists.l1?.items).toHaveLength(1);
    expect(state.notes.pad?.body).toBe('Scratch');
  });
});

describe('the reducer is exhaustive', () => {
  it('refuses an op type it has no case for', () => {
    expect(() => at(base(), { type: 'nope' } as unknown as Op)).toThrow(
      new OpError('Unknown change: nope'),
    );
  });
});

describe('settings', () => {
  it('starts from the defaults and stores a patch, unlogged', () => {
    const state = base();
    // No default org until you pick one; nothing stored yet.
    expect(settingsOf(state).defaultOrg).toBe('');
    expect(stored(state)).toBeUndefined();
    const { state: next, changed } = at(state, {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    expect(settingsOf(next).defaultOrg).toBe('Rebel Alliance');
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    expect(next.activity).toBe(state.activity);
    // Empty means "no default org".
    const cleared = at(next, {
      type: 'setSettings',
      patch: { defaultOrg: '' },
    });
    expect(settingsOf(cleared.state).defaultOrg).toBe('');
  });

  it('stores and clears the projects hidden from the rail', () => {
    const on = run(base(), {
      type: 'setSettings',
      patch: { hiddenRooms: ['p1'] },
    });
    expect(settingsOf(on).hiddenRooms).toEqual(['p1']);
    expect(on.activity).toEqual(base().activity);
    const off = run(on, {
      type: 'setSettings',
      patch: { hiddenRooms: null },
    });
    expect(stored(off)?.hiddenRooms).toBeUndefined();
    expect(settingsOf(off).hiddenRooms).toEqual([]);
  });

  it('stores "Assign new tasks to me" and keeps the default org', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    const { state: on, changed } = at(state, {
      type: 'setSettings',
      patch: { assignToMe: true },
    });
    expect(stored(on)).toEqual({
      defaultOrg: 'Rebel Alliance',
      assignToMe: true,
    });
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    expect(on.activity).toBe(state.activity);
    const off = run(on, { type: 'setSettings', patch: { assignToMe: false } });
    expect(settingsOf(off).assignToMe).toBe(false);
  });

  it('stores the new task priority and keeps the rest', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    const { state: low, changed } = at(state, {
      type: 'setSettings',
      patch: { defaultPriority: 'low' },
    });
    expect(stored(low)).toEqual({
      defaultOrg: 'Rebel Alliance',
      defaultPriority: 'low',
    });
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    expect(low.activity).toBe(state.activity);
  });

  it('stores and clears the default due days, unlogged', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    const none = run(state, {
      type: 'setSettings',
      patch: { defaultDueDays: 0 },
    });
    expect(stored(none)).toEqual({
      defaultOrg: 'Rebel Alliance',
      defaultDueDays: 0,
    });
    expect(none.activity).toBe(state.activity);
    const back = run(none, {
      type: 'setSettings',
      patch: { defaultDueDays: null },
    });
    expect(stored(back)).toEqual({ defaultOrg: 'Rebel Alliance' });
    expect(() =>
      OpSchema.parse({ type: 'setSettings', patch: { defaultDueDays: 400 } }),
    ).toThrow();
  });

  it('stores the pinned rooms whole, in order, unlogged (#329)', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    const { state: pinned, changed } = at(state, {
      type: 'setSettings',
      patch: { pinned: ['p-echo', 'pe-leia', 'p-echo+pe-leia'] },
    });
    expect(stored(pinned)).toEqual({
      defaultOrg: 'Rebel Alliance',
      pinned: ['p-echo', 'pe-leia', 'p-echo+pe-leia'],
    });
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    expect(pinned.activity).toBe(state.activity);
    const reordered = run(pinned, {
      type: 'setSettings',
      patch: { pinned: ['pe-leia', 'p-echo'] },
    });
    expect(settingsOf(reordered).pinned).toEqual(['pe-leia', 'p-echo']);
  });

  it('stores the v2 options and clears one back to its default with null (#343)', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: {
        captureAs: 'task',
        mentionAssigns: false,
        roomNotes: 'unfiled',
        railOwed: false,
        roomTab: 'plan',
        laneLabels: { youOwe: 'On me' },
      },
    });
    expect(stored(state)).toEqual({
      defaultOrg: '',
      captureAs: 'task',
      mentionAssigns: false,
      roomNotes: 'unfiled',
      railOwed: false,
      roomTab: 'plan',
      laneLabels: { youOwe: 'On me' },
    });
    expect(settingsOf(state).laneLabels).toEqual({
      youOwe: 'On me',
      theyOwe: 'They owe you',
      discuss: 'To discuss',
    });
    const { state: cleared, changed } = at(state, {
      type: 'setSettings',
      patch: { captureAs: null, laneLabels: null, railOwed: null },
    });
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    expect(cleared.activity).toBe(state.activity);
    expect(stored(cleared)).toEqual({
      defaultOrg: '',
      mentionAssigns: false,
      roomNotes: 'unfiled',
      roomTab: 'plan',
    });
    expect(settingsOf(cleared).captureAs).toBe('note');
    expect(settingsOf(cleared).railOwed).toBe(true);
  });

  it('refuses a lane name that is empty or too long, and an unknown tab', () => {
    for (const patch of [
      { laneLabels: { youOwe: ' ' } },
      { laneLabels: { youOwe: 'x'.repeat(41) } },
      { roomTab: 'board' },
      { captureAs: 'decide' },
    ]) {
      expect(OpSchema.safeParse({ type: 'setSettings', patch }).success).toBe(
        false,
      );
    }
  });

  it('refuses pinned rooms named twice, or too many', () => {
    const twice = { type: 'setSettings', patch: { pinned: ['p-1', 'p-1'] } };
    expect(OpSchema.safeParse(twice).success).toBe(false);
    const many = Array.from(
      { length: LIMITS.pinnedMax + 1 },
      (_, i) => `p-${i}`,
    );
    expect(
      OpSchema.safeParse({ type: 'setSettings', patch: { pinned: many } })
        .success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({ type: 'setSettings', patch: { pinned: [] } })
        .success,
    ).toBe(true);
  });
});

describe('page preferences (#186)', () => {
  const pages = (state: Snapshot) => settingsOf(state).pages;
  const many = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'x']));

  it('setPagePrefs merges a patch, unlogged, and leaves the default org', () => {
    const state = run(base(), {
      type: 'setSettings',
      patch: { defaultOrg: 'Rebel Alliance' },
    });
    const { state: next, changed } = at(state, {
      type: 'setPagePrefs',
      page: 'tasks',
      patch: { view: 'board', group: 'due', filters: { status: 'done' } },
    });
    expect(pages(next)).toEqual({
      tasks: { view: 'board', group: 'due', filters: { status: 'done' } },
    });
    expect(settingsOf(next).defaultOrg).toBe('Rebel Alliance');
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    // Not logged: no activity text anywhere.
    expect(next.activity).toBe(state.activity);
  });

  it("saves All's views whole; null or an empty list clears (#338)", () => {
    const views = [
      { id: 'v1', name: 'Board', query: 'kind=task&view=board' },
      { id: 'v2', name: 'Echo', query: 'room=p1' },
    ];
    const state = run(base(), {
      type: 'setPagePrefs',
      page: 'all',
      patch: { views, filters: { taskView: 'table' } },
    });
    expect(pages(state)?.all).toEqual({
      views,
      filters: { taskView: 'table' },
    });
    const renamed = run(state, {
      type: 'setPagePrefs',
      page: 'all',
      patch: {
        views: [
          { id: 'v1', name: 'Tasks board', query: 'kind=task&view=board' },
        ],
      },
    });
    expect(pages(renamed)?.all?.views).toEqual([
      { id: 'v1', name: 'Tasks board', query: 'kind=task&view=board' },
    ]);
    const cleared = run(renamed, {
      type: 'setPagePrefs',
      page: 'all',
      patch: { views: null },
    });
    expect(pages(cleared)?.all).toEqual({ filters: { taskView: 'table' } });
    // Each view once, within the limit.
    expect(
      OpSchema.safeParse({
        type: 'setPagePrefs',
        page: 'all',
        patch: { views: [views[0], views[0]] },
      }).success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({
        type: 'setPagePrefs',
        page: 'all',
        patch: {
          views: Array.from({ length: LIMITS.viewsMax + 1 }, (_, i) => ({
            id: `v${i}`,
            name: `View ${i}`,
            query: '',
          })),
        },
      }).success,
    ).toBe(false);
  });

  it('merges key by key; null clears, and an emptied page goes', () => {
    const state = run(
      base(),
      {
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { view: 'board', filters: { status: 'done', who: 'mine' } },
      },
      {
        type: 'setPagePrefs',
        page: 'focus',
        patch: { sections: { 'day:later': true } },
      },
    );
    const next = run(state, {
      type: 'setPagePrefs',
      page: 'tasks',
      patch: { sort: 'title', filters: { who: null } },
    });
    expect(pages(next)?.tasks).toEqual({
      view: 'board',
      sort: 'title',
      filters: { status: 'done' },
    });
    const cleared = run(next, {
      type: 'setPagePrefs',
      page: 'tasks',
      patch: { view: null, sort: null, filters: { status: null } },
    });
    expect(pages(cleared)).toEqual({
      focus: { sections: { 'day:later': true } },
    });
  });

  it('sets, replaces and clears hidden and ordered sections (#310)', () => {
    const start = base();
    const { state, changed } = at(start, {
      type: 'setPagePrefs',
      page: 'project',
      patch: { hidden: ['activity'], order: ['tasks', 'milestones'] },
    });
    expect(pages(state)?.project).toEqual({
      hidden: ['activity'],
      order: ['tasks', 'milestones'],
    });
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    // Not logged.
    expect(state.activity).toBe(start.activity);
    // A list replaces the whole one; the other stays.
    const replaced = run(state, {
      type: 'setPagePrefs',
      page: 'project',
      patch: { hidden: ['whiteboard', 'lists'] },
    });
    expect(pages(replaced)?.project).toEqual({
      hidden: ['whiteboard', 'lists'],
      order: ['tasks', 'milestones'],
    });
    // null clears; an emptied page goes.
    const cleared = run(replaced, {
      type: 'setPagePrefs',
      page: 'project',
      patch: { hidden: null, order: null },
    });
    expect(pages(cleared)).toEqual({});
  });

  it('refuses a repeated or oversized section list (#310)', () => {
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
    for (const patch of [
      { hidden: ['tasks', 'tasks'] },
      { order: ['notes', 'tasks', 'notes'] },
      { hidden: keys(LIMITS.prefSectionsMax + 1) },
      { order: keys(LIMITS.prefSectionsMax + 1) },
    ]) {
      const op = { type: 'setPagePrefs', page: 'project', patch } as const;
      expect(OpSchema.safeParse(op).success, JSON.stringify(patch)).toBe(false);
      // The reducer does not trust the schema alone.
      expect(() => at(base(), op)).toThrow(OpError);
    }
    expect(
      OpSchema.safeParse({
        type: 'setPagePrefs',
        page: 'project',
        patch: { order: keys(LIMITS.prefSectionsMax) },
      }).success,
    ).toBe(true);
  });

  it('knows the task, meeting and list pages (#310)', () => {
    for (const page of ['task', 'meeting', 'list'] as const) {
      const op = { type: 'setPagePrefs', page, patch: { hidden: ['a'] } };
      expect(OpSchema.safeParse(op).success).toBe(true);
      expect(pages(run(base(), op as Op))?.[page]).toEqual({ hidden: ['a'] });
    }
  });

  it('resetPagePrefs resets one page, or every page, unlogged', () => {
    const state = run(
      base(),
      { type: 'setPagePrefs', page: 'tasks', patch: { view: 'board' } },
      { type: 'setPagePrefs', page: 'notes', patch: { view: 'grid' } },
    );
    const one = at(state, { type: 'resetPagePrefs', page: 'tasks' });
    expect(pages(one.state)).toEqual({ notes: { view: 'grid' } });
    expect(one.state.activity).toBe(state.activity);
    const all = at(state, { type: 'resetPagePrefs', page: null });
    // Kept, empty: the space has saved (nothing), so nothing carries over.
    expect(pages(all.state)).toEqual({});
    expect(all.changed).toEqual([{ col: 'settings', id: 'user' }]);
  });

  it('refuses more saved filters or sections than the limits', () => {
    const full = run(base(), {
      type: 'setPagePrefs',
      page: 'tasks',
      patch: {
        filters: many(LIMITS.prefFiltersMax),
        sections: Object.fromEntries(
          Array.from({ length: LIMITS.prefSectionsMax }, (_, i) => [
            `s${i}`,
            false,
          ]),
        ),
      },
    });
    expect(() =>
      at(full, {
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { filters: { extra: 'x' } },
      }),
    ).toThrow(`${LIMITS.prefFiltersMax} saved filters per page at most`);
    expect(() =>
      at(full, {
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { sections: { extra: true } },
      }),
    ).toThrow(OpError);
  });

  it('validates the ops: known pages, sizes, something to change', () => {
    const ok = (op: unknown) => OpSchema.safeParse(op).success;
    expect(
      ok({ type: 'setPagePrefs', page: 'tasks', patch: { view: 'board' } }),
    ).toBe(true);
    expect(ok({ type: 'resetPagePrefs', page: null })).toBe(true);
    expect(ok({ type: 'resetPagePrefs', page: 'project' })).toBe(true);
    expect(
      ok({ type: 'setPagePrefs', page: 'orgs', patch: { view: 'x' } }),
    ).toBe(false);
    expect(ok({ type: 'setPagePrefs', page: 'tasks', patch: {} })).toBe(false);
    expect(
      ok({
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { view: 'x'.repeat(LIMITS.prefValueMax + 1) },
      }),
    ).toBe(false);
    expect(
      ok({
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { filters: { 'Not a key': 'x' } },
      }),
    ).toBe(false);
    expect(
      ok({
        type: 'setPagePrefs',
        page: 'tasks',
        patch: { filters: many(LIMITS.prefFiltersMax + 1) },
      }),
    ).toBe(false);
  });

  it('round-trips through an export; one without pages imports unchanged', () => {
    const state = run(base(), {
      type: 'setPagePrefs',
      page: 'project',
      patch: { view: 'board', sections: { activity: true } },
    });
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...state }));
    const { state: next } = merge(emptySnapshot(), ExportSchema.parse(file));
    expect(pages(next)).toEqual({
      project: { view: 'board', sections: { activity: true } },
    });
    // An older export: settings without pages stay without pages.
    const old = ExportSchema.parse({
      settings: { user: { defaultOrg: 'Rebel Alliance' } },
    });
    expect(old.settings.user).toEqual({ defaultOrg: 'Rebel Alliance' });
    // A page this version does not know is dropped, not refused.
    const future = ExportSchema.parse({
      settings: {
        user: { defaultOrg: '', pages: { tasks: { view: 'x' }, later: {} } },
      },
    });
    expect(future.settings.user?.pages).toEqual({ tasks: { view: 'x' } });
  });
});

describe('merge (import)', () => {
  it('round-trips lists, and an export from before them imports unchanged', () => {
    const state = run(
      base(),
      { type: 'addList', id: 'l1', title: 'Offsite', projectId: 'p1' },
      { type: 'addListItem', listId: 'l1', id: 'i1', text: 'Venue' },
      { type: 'setListItemDone', listId: 'l1', id: 'i1', done: true },
    );
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...state }));
    const { state: next } = merge(emptySnapshot(), ExportSchema.parse(file));
    expect(next.lists).toEqual(state.lists);

    const { lists: _, ...before } = file;
    const { state: old } = merge(state, ExportSchema.parse(before));
    expect(old.lists).toEqual(state.lists);
  });

  it('round-trips a task’s notes, and leaves a note without taskId as it was', () => {
    const state = run(
      base(),
      {
        type: 'addNote',
        id: 'n1',
        projectId: 'p1',
        body: 'On t1',
        taskId: 't1',
      },
      { type: 'addNote', id: 'n2', projectId: 'p1', body: 'Loose' },
    );
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...state }));
    const { state: next } = merge(emptySnapshot(), ExportSchema.parse(file));
    expect(next.notes).toEqual(state.notes);
    expect(next.notes.n1?.taskId).toBe('t1');

    // An export from before taskId.
    const { taskId: _, ...old } = state.notes.n2 as NonNullable<
      typeof state.notes.n2
    >;
    const before = ExportSchema.parse({ exportedAt: T1, notes: { n2: old } });
    expect(before.notes.n2).toEqual(old);
    const merged = merge(emptySnapshot(), before).state.notes.n2;
    expect(merged).toEqual(old);
    expect(merged?.taskId ?? null).toBeNull();
  });

  it('round-trips an action item, and leaves a task without meetingId as it was', () => {
    const state = run(
      base(),
      {
        type: 'addMeeting',
        id: 'e1',
        projectId: 'p1',
        title: 'Review',
        date: '2026-10-27',
      },
      {
        type: 'addTask',
        id: 't3',
        projectId: 'p1',
        title: 'Send the redline',
        meetingId: 'e1',
      },
    );
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...state }));
    const { state: next } = merge(emptySnapshot(), ExportSchema.parse(file));
    expect(next.tasks).toEqual(state.tasks);
    expect(next.tasks.t3?.meetingId).toBe('e1');

    // An export from before meetingId.
    const old = state.tasks.t1 as NonNullable<typeof state.tasks.t1>;
    expect(old).not.toHaveProperty('meetingId');
    const before = ExportSchema.parse({ exportedAt: T1, tasks: { t1: old } });
    expect(before.tasks.t1).toEqual(old);
    const merged = merge(emptySnapshot(), before).state.tasks.t1;
    expect(merged).toEqual(old);
    expect(merged?.meetingId ?? null).toBeNull();
  });

  it('round-trips the Notepad in format 3, and keeps one when an import brings another', () => {
    const state = run(base(), {
      type: 'writeNotepad',
      id: 'pad1',
      body: 'Mine',
    });
    const file = JSON.parse(
      JSON.stringify({ format: EXPORT_FORMAT, exportedAt: T1, ...state }),
    );
    const { state: next } = merge(emptySnapshot(), ExportSchema.parse(file));
    expect(next.notes.pad1).toEqual(state.notes.pad1);
    expect(next.notes.pad1?.scratch).toBe(true);

    // A format 2 file's Notepad is an ordinary note (#328).
    const old = ExportSchema.parse({ ...file, format: 2 });
    expect(old.notes.pad1).not.toHaveProperty('scratch');

    // A later Notepad from another file becomes an ordinary note.
    const theirs = {
      ...(state.notes.pad1 as NonNullable<typeof state.notes.pad1>),
      id: 'pad9',
      body: 'Theirs',
      createdAt: '2026-10-24T09:00:00.000Z',
    };
    const incoming = ExportSchema.parse({
      format: EXPORT_FORMAT,
      exportedAt: T1,
      notes: { pad9: theirs },
    });
    const merged = merge(state, incoming).state;
    expect(merged.notes.pad1?.scratch).toBe(true);
    expect(merged.notes.pad9).toMatchObject({ body: 'Theirs' });
    expect(merged.notes.pad9).not.toHaveProperty('scratch');
  });

  it('adds new documents and replaces same ids', () => {
    const state = run(emptySnapshot(), {
      type: 'addTask',
      id: 't-1',
      projectId: null,
      title: 'Local version',
    });
    const incoming = ExportSchema.parse(fixture);
    const { state: next } = merge(state, incoming);
    expect(next.tasks['t-1']?.title).toBe('Confirm shield generator delivery');
    expect(Object.keys(next.projects)).toHaveLength(3);
    expect(next).toEqual(seeded());
  });

  it('keeps documents the import does not mention, and one me', () => {
    const state = run(emptySnapshot(), {
      type: 'addPerson',
      id: 'u-local',
      name: 'Local me',
      me: true,
    });
    const { state: next } = merge(state, ExportSchema.parse(fixture));
    expect(next.people['u-local']).toMatchObject({ me: false });
    expect(
      Object.values(next.people)
        .filter((p) => p.me)
        .map((p) => p.id),
    ).toEqual(['u-leia']);
  });
});

describe('setNav', () => {
  it('stores order, hidden and extras, unlogged, and validates names', () => {
    const state = base();
    expect(settingsOf(state).nav).toBeUndefined();
    const { state: next, changed } = at(state, {
      type: 'setNav',
      patch: { order: ['tasks', 'focus'], hidden: ['meetings'] },
    });
    expect(settingsOf(next).nav).toEqual({
      order: ['tasks', 'focus'],
      hidden: ['meetings'],
    });
    expect(settingsOf(next).defaultOrg).toBe('');
    expect(changed).toEqual([{ col: 'settings', id: 'user' }]);
    // Not logged, like setSettings.
    expect(next.activity).toBe(state.activity);
    expect(
      OpSchema.safeParse({ type: 'setNav', patch: { hidden: ['ideas'] } })
        .success,
    ).toBe(false);
    expect(OpSchema.safeParse({ type: 'setNav', patch: {} }).success).toBe(
      false,
    );
  });

  it('merges extras switch by switch and keeps the other keys', () => {
    const state = run(
      base(),
      { type: 'setSettings', patch: { defaultOrg: 'Rebel Alliance' } },
      { type: 'setNav', patch: { extras: { digest: false } } },
      { type: 'setNav', patch: { extras: { archived: false } } },
      { type: 'setNav', patch: { hidden: ['notes', 'notes'] } },
      { type: 'setNav', patch: { phoneHidden: ['whiteboard', 'whiteboard'] } },
    );
    expect(stored(state)).toEqual({
      defaultOrg: 'Rebel Alliance',
      nav: {
        extras: { digest: false, archived: false },
        hidden: ['notes'],
        phoneHidden: ['whiteboard'],
      },
    });
  });

  it('clears keys with null, and resets to no nav at all', () => {
    const state = run(
      base(),
      { type: 'setSettings', patch: { defaultOrg: 'Rebel Alliance' } },
      {
        type: 'setNav',
        patch: {
          order: ['notes'],
          hidden: ['focus'],
          phoneHidden: ['notes'],
          extras: { activeProjects: false },
        },
      },
    );
    const one = at(state, { type: 'setNav', patch: { hidden: null } }).state;
    expect(settingsOf(one).nav).toEqual({
      order: ['notes'],
      phoneHidden: ['notes'],
      extras: { activeProjects: false },
    });
    const reset = at(state, {
      type: 'setNav',
      patch: { order: null, hidden: null, phoneHidden: null, extras: null },
    }).state;
    expect(reset.settings.user).toEqual({ defaultOrg: 'Rebel Alliance' });
  });

  it('imports an export without nav unchanged, and one with stale names', () => {
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...base() }));
    const old = merge(emptySnapshot(), ExportSchema.parse(file)).state;
    expect(settingsOf(old).nav).toBeUndefined();

    file.settings = {
      user: {
        defaultOrg: '',
        nav: { order: ['reports', 'notes'], hidden: ['people'] },
      },
    };
    const next = merge(emptySnapshot(), ExportSchema.parse(file)).state;
    // Kept as stored; `navOf` ignores what it does not know.
    expect(settingsOf(next).nav).toEqual({
      order: ['reports', 'notes'],
      hidden: ['people'],
    });
  });

  it('stores the tools whole (#261), keeps the rest, and clears them with null', () => {
    const start = base();
    const state = run(
      start,
      { type: 'setNav', patch: { hidden: ['notes'] } },
      {
        type: 'setNav',
        patch: {
          tools: {
            order: ['digest', 'notepad', 'notepad', 'whiteboard'],
            hidden: ['notepad'],
            phoneHidden: ['digest', 'whiteboard'],
          },
        },
      },
    );
    expect(settingsOf(state).nav).toEqual({
      hidden: ['notes'],
      tools: {
        order: ['digest', 'notepad', 'whiteboard'],
        hidden: ['notepad'],
        phoneHidden: ['digest', 'whiteboard'],
      },
    });
    // Not logged.
    expect(state.activity).toEqual(start.activity);
    const cleared = at(state, { type: 'setNav', patch: { tools: null } });
    expect(settingsOf(cleared.state).nav).toEqual({ hidden: ['notes'] });
    // Only tools it knows, and every list together.
    expect(
      OpSchema.safeParse({
        type: 'setNav',
        patch: { tools: { order: ['focus'], hidden: [], phoneHidden: [] } },
      }).success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({
        type: 'setNav',
        patch: { tools: { order: ['notepad'], hidden: [] } },
      }).success,
    ).toBe(false);
    // An older client's section change naming the Whiteboard still applies.
    expect(
      OpSchema.safeParse({
        type: 'setNav',
        patch: { hidden: ['whiteboard'], phoneHidden: ['whiteboard'] },
      }).success,
    ).toBe(true);
  });

  it('imports tools with names it does not know, and old exports without', () => {
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...base() }));
    file.settings = {
      user: {
        defaultOrg: '',
        nav: {
          hidden: ['whiteboard'],
          extras: { digest: false },
          tools: { order: ['calendar', 'notepad'], hidden: ['calendar'] },
        },
      },
    };
    const next = merge(emptySnapshot(), ExportSchema.parse(file)).state;
    expect(settingsOf(next).nav).toEqual({
      hidden: ['whiteboard'],
      extras: { digest: false },
      tools: { order: ['calendar', 'notepad'], hidden: ['calendar'] },
    });
  });

  it('stores the + menu whole, keeps the rest, and clears it with null', () => {
    const start = base();
    const state = run(
      start,
      { type: 'setNav', patch: { hidden: ['notes'] } },
      {
        type: 'setNav',
        patch: {
          quickAdd: {
            order: ['meeting', 'task', 'task', 'note', 'project'],
            hidden: ['project'],
          },
        },
      },
    );
    expect(settingsOf(state).nav).toEqual({
      hidden: ['notes'],
      quickAdd: {
        order: ['meeting', 'task', 'note', 'project'],
        hidden: ['project'],
      },
    });
    // Not logged.
    expect(state.activity).toEqual(start.activity);
    const cleared = at(state, { type: 'setNav', patch: { quickAdd: null } });
    expect(settingsOf(cleared.state).nav).toEqual({ hidden: ['notes'] });
    const reset = at(cleared.state, {
      type: 'setNav',
      patch: { hidden: null },
    }).state;
    expect(settingsOf(reset).nav).toBeUndefined();
    // Only actions it knows, and both lists together.
    expect(
      OpSchema.safeParse({
        type: 'setNav',
        patch: { quickAdd: { order: ['decision'], hidden: [] } },
      }).success,
    ).toBe(false);
    expect(
      OpSchema.safeParse({
        type: 'setNav',
        patch: { quickAdd: { order: ['task'] } },
      }).success,
    ).toBe(false);
  });

  it('imports a + menu with names it does not know, kept as stored', () => {
    const file = JSON.parse(JSON.stringify({ exportedAt: T1, ...base() }));
    file.settings = {
      user: {
        defaultOrg: '',
        nav: { quickAdd: { order: ['template', 'note'], hidden: ['task'] } },
      },
    };
    const next = merge(emptySnapshot(), ExportSchema.parse(file)).state;
    expect(settingsOf(next).nav).toEqual({
      quickAdd: { order: ['template', 'note'], hidden: ['task'] },
    });
  });
});
