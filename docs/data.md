# Data

## The repository holds no data

This repository is public. It contains code, docs and fictional test
fixtures only. Never commit real projects, notes or people, and never
commit `.dev.vars`.

## Where your data lives

| What                                     | Where                                                                                                                                                                                                | Who can reach it                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Everything you enter                     | One SQLite-backed Durable Object in your Cloudflare account, named by your verified email, holding each of your spaces                                                                               | The Worker, only after verifying your Access sign-in |
| Nightly backups                          | The `BACKUPS` R2 bucket in your account, one folder per space (see [Backups](#backups)), latest 30 kept in each                                                                                      | You, through the Cloudflare dashboard or API         |
| Which MCP clients you connected          | The `OAUTH_KV` namespace in your account: each client that registered and each grant you allowed, with its tokens (as hashes) and email (encrypted); key names carry the email URL-encoded           | You, through the Cloudflare dashboard or API         |
| When each MCP client last called         | Your Durable Object's `mcp_clients` table (client id, time), for Settings → Connected apps                                                                                                           | The Worker, only after verifying your Access sign-in |
| Last snapshot, and changes not yet saved | IndexedDB in each browser you use (`datapad:snapshot`, `datapad:pending`), and the unsaved changes again in `localStorage` (`datapad:pending-now`); spaces other than `main` add `:<id>` to each key | That browser profile                                 |
| Which space is open                      | `localStorage` (`datapad:space`) in each browser                                                                                                                                                     | That browser profile                                 |
| Theme, motion and clock preferences      | `localStorage` (`datapad:theme`, `datapad:motion`, `datapad:clock`) in each browser                                                                                                                  | That browser profile                                 |
| A note you are still writing             | `localStorage` (`datapad:draft:…`) in each browser, until it is saved or discarded                                                                                                                   | That browser profile                                 |
| Where each whiteboard was left scrolled  | `localStorage` (`datapad:board-view:…`) in each browser                                                                                                                                              | That browser profile                                 |
| Summary model weights                    | The browser's cache, downloaded from Hugging Face after you agree                                                                                                                                    | That browser profile                                 |
| Summary model choice                     | `localStorage` (`datapad:summary-model`) in each browser                                                                                                                                             | That browser profile                                 |
| Summaries on or off                      | `localStorage` (`datapad:summaries`, `off` while off) in each browser                                                                                                                                | That browser profile                                 |
| Brief me's text for the day              | `localStorage` (`datapad:brief`, `:<id>` for other spaces) in each browser, until the next day, Regenerate or dismiss                                                                                | That browser profile                                 |

**Spaces.** Your object holds one or more spaces, each a complete,
separate Datapad: its own projects, tasks, notes, meetings, lists, people, orgs,
decisions, templates, whiteboards, settings and activity. Nothing is shared between
them. Everyone starts with one, Main (id `main`); data from before spaces
is in it. You can have up to 12. Each browser remembers which space it
has open; the URL does not say.

**Staging has its own copy.** If you run staging (the `datapad-v2`
Worker, [self-hosting.md](self-hosting.md#staging)), it keeps its data
apart from production: its own Durable Object, its own backups bucket
(`datapad-v2-backups`) and its own `OAUTH_KV`. Nothing is shared or
synced either way. Staging starts empty. It holds your data only if you
put it there: export each space on production (Settings → Data →
**Export**) and import the file on staging (**Import…**). From then on
the two copies drift apart, and the steps below apply to each one.

Cloudflare Access logs record your email and sign-ins, by design. Worker
logs follow your account's Workers observability settings; the Worker logs
errors with the path only, never document content.

## What leaves your account

Nothing about your projects, tasks, notes, meetings or people.

**Summaries run on your device.** Summarize builds a plain-text context of
the one item, room or meeting (`shared/summaries.ts`) and hands it to a small language model
running in a Web Worker in your browser (WebLLM, on WebGPU). The context
and the summary never leave the tab; a summary is stored only if you press
Save as note, and then like any other note.

The only thing downloaded is the model itself: its weights from Hugging
Face (about 1 GB for the default Qwen3 1.7B) and its WebGPU library from
`raw.githubusercontent.com`, once, after you agree in the summary panel or card.
Both come from fixed commits, and the library, config and tokenizer are
checked against hashes before they are used.
Those requests carry no referrer and nothing of yours. Settings →
Summaries picks the model and removes the downloaded weights again.

## Export and import

Export, Import and Backups work on the space you have open; Settings →
Data names it (Export <space>, Import into <space>, Backups of <space>).
The file format is the same for every space, so a file exported from one
space imports into any other. Over HTTP the scoped routes take
`?space=<id>`, and use `main` without one.

**Export:** Settings → Data → Export downloads `datapad-YYYY-MM-DD.json` (your
local date). If the browser cannot save a file, the JSON goes to the
clipboard instead. The same file is at `GET /api/export.json`.

**Import:** Settings → Data → Import… picks a file, checks it in the browser,
and asks before writing anything ("Import 14 projects, 212 tasks, …; same
ids are replaced"). The server checks it again and merges it in one
transaction: a document whose id you already have is replaced, everything
else you have stays. Repeating an import is safe. A file with any invalid
document is refused whole, with the first problem named
(`tasks › t-2 › due: …`); nothing is written.

### The format

The original artifact's export, extended, so its `ledger-*.json` imports
as it is (migrated on the way in, below):

```json
{
  "format": 3,
  "exportedAt": "2026-10-23T12:00:00.000Z",
  "projects": { "<id>": { "id": "<id>", "name": "…", … } },
  "tasks": { … },
  "notes": { … },
  "people": { … },
  "activity": { "<projectId>": { "events": [{ "t": "…", "text": "…" }] }, "general": { … } },
  "meetings": { … },
  "settings": { "user": { "defaultOrg": "Rebel Alliance", "pages": { "tasks": { "view": "board", "group": "due", "filters": { "status": "all" } } } } },
  "decisions": { "<id>": { "id": "<id>", "title": "…", "status": "decided", … } },
  "orgs": { "<id>": { "id": "<id>", "name": "…", "kind": "client", … } },
  "templates": { "<id>": { "id": "<id>", "name": "…", "tasks": [{ "title": "…", "priority": "high", "tags": [] }], "defaultTags": [] } },
  "boardItems": { "<id>": { "id": "<id>", "boardId": "<projectId>", "kind": "sticky", "x": 0, "y": 0, "w": 200, "h": 200, "z": 0, "color": "warn", "text": "…", "points": [] } },
  "lists": { "<id>": { "id": "<id>", "projectId": "<projectId>", "title": "…", "items": [{ "id": "<id>", "text": "…", "done": false, "createdAt": "…", "doneAt": null }], "createdAt": "…", "updatedAt": "…" } }
}
```

- `format` (#240) is the file's format version, `3` today
  (`EXPORT_FORMAT` in [`shared/types.ts`](../shared/types.ts)); every
  export and nightly backup writes it. A file without it (the
  artifact's, or Datapad's from before #240) is legacy, read as before
  and migrated by its shape (below). A file with a higher `format` than this Datapad knows is
  from a newer version: Import and restoring a backup refuse it whole,
  before reading anything else, with "This file is from a newer version
  of Datapad (export format 4; this one reads up to 3). Update Datapad,
  then try again." A `format` that is not a whole number from 1 is
  refused as invalid. The number goes up only when a change would be
  misread by an older Datapad, and CHANGELOG.md says so under **Export
  format**. Format 2 (#298) adds `lists`: a format 1 Datapad drops
  unknown keys, so it would import such a file and lose its lists
  without a word. With `2` it refuses the file instead, and says to
  update. Every format 1 file reads as it is, with no lists. Format 3
  (#328) adds `tasks[].decide` and retires lists and the Notepad; a
  format 1 or 2 file (or one without `format`) is brought up to it on
  the way in (below).
- `settings` is Datapad's own (the artifact has none, and a file without
  it imports fine): preferences that follow your data, per space: the
  default org for new projects (none until you pick one in Orgs; a new
  space starts with no orgs), optionally `assignToMe` (`true` when new
  tasks go to the person marked as you, from Settings → People; absent
  is off), optionally `defaultPriority` (`none`, `low`, `med` or `high`:
  what a new task starts with, from Settings → Capture; absent is `med`),
  optionally `defaultDueDays` (0 to 365: how many days from today a new
  task is due when no date is given, 0 for none, from Settings → Capture;
  absent is 7),
  optionally `pinned` (#329), the rooms pinned to the rail, in order:
  `["p-echo", "pe-leia", "p-echo+pe-leia", "view:v-1"]`, each a project
  id, a person id, a project and a person joined by `+`, or `view:` and
  the id of a view saved on All (#338), each once, 50 at most,
  absent until something is pinned; an entry that names nothing in the
  space is kept and skipped when read, optionally `hiddenRooms`, the ids
  of the projects the rail leaves off its list of active projects, each
  once, 500 at most, absent until one is hidden. Settings for v2 (#343) add, each
  optional and absent at its default: `captureAs` (`note` or `task`: what
  a plain line on the capture line becomes; absent is `note`),
  `mentionAssigns` (`false` when `@Name` on a captured task only mentions
  the person; absent assigns), `roomNotes` (`room` or `unfiled`: where a
  note captured in a room goes when it names no project, `unfiled`
  being Scratch under its old name; absent is `room`), `railOwed`
  (`false` hides the people who owe you from the rail; absent shows
  them), `roomTab` (`stream`, `plan` or `whiteboard`:
  the tab a project room opens on; absent is `stream`) and `laneLabels`
  (the person room's lane names, `{ "youOwe": "On me" }`, keys `youOwe`,
  `theyOwe` and `discuss`, each 1 to 40 characters; a lane left out keeps
  its own name). Every default is in `DEFAULT_SETTINGS`
  (`shared/types.ts`) and the stored document holds only what was
  changed. And, optionally, `nav`, the
  navigation preferences from Settings → Navigation (#187), which v2
  (#329) retired: kept as written, so an older file round-trips, and no
  longer read. Its shape:
  `{ "order": ["focus", "notes", …], "hidden": ["meetings"], "extras": { "activeProjects": true, "archived": true }, "tools": { "order": ["digest", "notepad", "whiteboard"], "hidden": ["notepad"], "phoneHidden": ["digest", "whiteboard"] }, "quickAdd": { "order": ["meeting", "task", "note", "project"], "hidden": ["project"] } }`
  (`quickAdd`, #201, was the top bar's + menu, removed in v2: `task`, `note`, `meeting`,
  `project`; an action it never names keeps its default. `tools`, #261,
  is the rail's Tools: `notepad`, `whiteboard`, `digest`, written whole;
  a tool it never names keeps its default place, shown and off the
  phone's tab bar. Until `tools` is written, a `whiteboard` in `hidden`
  or `phoneHidden` and `extras.digest: false`, from before tools, still
  decide those two tools; among the sections `whiteboard` is ignored).
  Every key is optional and `nav` is absent until you change something, so
  a file without it imports unchanged. Section names are kept as written
  and checked when read: an unknown one is ignored, and a section missing
  from `order` shows at its default place. `lists` (#299) is off the
  phone's tab bar until `order` names it (Settings writes `order` with
  `phoneHidden`), so a file from before it keeps its tab bar. `pages` (#186), also absent
  until something is saved, holds each page's layout, sort, grouping,
  filters and sections as you left them (never the search text); a file
  without it imports unchanged, and a value a page no longer has is
  ignored. Its keys are `focus`, `all` (#338), `projects`, `archive`, `tasks`,
  `meetings`, `notes`, `lists`, `people` and the detail pages `project`,
  `task`, `meeting` and `list` (#310), one set each for every item of
  that kind. A page may also carry `hidden` (section keys it leaves out)
  and `order` (section keys in the order it shows them) (#310): each
  key at most once, 24 at most, a key the page does not have ignored, a
  section `order` does not name shown in its default place, and a
  `hidden` that names every section read as none. Settings kept out of
  the address (a threshold, say) are saved under `filters` like the rest.
  The meeting page's sections are `topics`, `actions`, `notes` and
  `series`, and its settings `covered` and `doneActions` (`show` or
  `hide`); meeting mode reads them and ignores `order` (#336). The list
  page's setting is `done` (`collapsed`, `expanded` or `hidden`) (#313).
  Today's settings (#331, #343) live under `focus`, so what Focus saved
  carries over: `who` (`anyone` or `mine`), `days`, `weekStart` (`mon` or
  `sun`) and `brief` (`on` or `off`), with the lanes `mine`, `waiting` and
  `decide` as its sections. All's settings are `kinds` (the kinds All
  opens on, comma-joined in All's order, or `all` for every kind; absent
  is `task`), `taskView` (`list`, `table` or `board`), `meetingView`
  (`list` or `calendar`) and `projectView` (`list`, `cards` or
  `timeline`), each kind's layout, and `taskSort` and `projectSort`, the
  sort tasks or projects alone start with. On the way in, and once in
  each space when the Durable Object's schema goes to 5, a space that has
  saved nothing for All takes the old Tasks, Meetings and Projects pages'
  layouts and sorts that All has (`migrateSettings()`); those pages'
  entries, like `lists`, `list` and `archive`, stay as stored and are
  read by nothing. All may also carry
  `views` (#338), its saved views in chip order:
  `[{ "id": "v-1", "name": "Echo tasks", "query": "kind=task&room=p-echo&view=table" }]`,
  each id once, 30 at most, a name of 1 to 120 characters and `query` All's
  address without the `?` (1,000 characters at most), read as All reads
  its address, so a value it no longer has is ignored.
- `decisions`, `orgs` and `templates` are Datapad's own too (M7): the
  decision log, org records and templates. A template with `body`
  (Markdown, mentions as `@{personId}`) is a note template, with empty
  `tasks` and `defaultTags`; one without is a project template, as every
  template was before note templates. Decisions are retired
  (#183): the app no longer shows them, but the collection is still
  imported, exported, kept and moved with its project. A file without them imports fine; its projects' `org` text
  is kept, and Orgs offers to organize it into records
  (`project.orgId` links one). Deleting an org leaves the text. Projects may carry `health` and tasks `blocked`; both
  are optional and absent in older files.
- `boardItems` is Datapad's own (M12): whiteboard stickies, text, rects,
  arrows and ink strokes. `boardId` is a project's id, or `general` for
  the space's board; `points` (arrows and ink) are `[x0, y0, x1, y1, …]`
  relative to `x, y`; `color` is `neutral`, `accent`, `ok`, `warn` or
  `danger`. A project's items go with it when it moves to another space
  and when it is deleted. A file without them imports with empty boards.
  Sizes: at most `boardItemsMax` (2 000) items on one board,
  `boardTextMax` (2 000) characters of text on one, and `inkPointsMax`
  (1 000) coordinates in one ink stroke (the client simplifies a stroke
  until it fits). Board ops are silent in Activity, except the first item
  on a project's board each day ("Drew on the whiteboard").
- `lists` is Datapad's own (#298): titled checklists. Each has a
  `title` (required, 200 characters at most), a `projectId` (null for
  General), its `items` in the order chosen and its timestamps. An item
  is `{ id, text, done, createdAt, doneAt }`: one line of `text` (200
  characters at most), `done`, and `doneAt`, when it was checked (null
  while open). A list holds at most `listItemsMax` (200) items. Adding
  and deleting a list log a line in its project's activity, or
  General's ("Added the list "…"", "Deleted the list "…""); renaming or
  moving it and every item change are not logged, and each bumps the
  list's `updatedAt` and its project's. Deleting a project deletes its
  lists; moving one takes them along. A file without them imports with
  none. They are stored like every other document, one row each in the
  object's `docs` table keyed `(space, col, id)`. Lists are retired in
  format 3 (#328), as decisions were: each became a checklist note
  (below). The collection is still imported, exported, kept and moved
  with its project, and an old client's list ops still apply, but
  nothing new reads it.
- A whiteboard's own **Download as PNG / SVG** (its ⋯ menu) is a picture,
  not data: it is made in the browser from the items with the theme's
  colors resolved, and never sent anywhere. The JSON export above is the
  way to keep or move a board.
- Each collection is a map from id to document, fields exactly as in
  [SPEC.md § Data model](SPEC.md#data-model). An array of documents that
  carry their `id` is accepted too.
- Timestamps are ISO 8601, dates `YYYY-MM-DD`, times `HH:MM`; an empty
  string means "not set" for dates, times and the assignee.
- Mentions stay as `@{personId}` tokens; `order`, `sourceNoteId`,
  `meetingId` / `phase`, `archived` and `links[]` carry over untouched.
- `phase` (`pre`, `post` or null) is legacy: notes written with Prep or
  Debrief (#163) carry it. Since #167 the app neither sets nor shows it,
  but keeps it, so old files import and export unchanged and their notes
  list with the meeting's others.
- A note may carry `taskId` (#164): a running note on that task, in the
  task's project. It is optional: a file from before it imports
  unchanged, its notes without one (read as null), and an export writes
  it only on notes that have it.
- A note may carry `scratch: true` (#218): the space's Notepad, its one
  running General note. Retired in format 3 (#328): the migration
  clears it, so the Notepad is an ordinary General note. Only an old
  client's Notepad still writes one. An export writes it only on that
  note. An import that brings a second one keeps the older as the
  Notepad; the other loses the mark and stays an ordinary note.
- A task may carry `decide: true` (#328, format 3): something to
  decide, not just to do. Optional: absent reads as false, and an
  export writes it only on tasks that have it (last among their
  fields).
- A note is in **Scratch** (#328) when it is General, on no meeting or
  task, and mentions nobody (`inScratch()` in
  [`shared/notes.ts`](../shared/notes.ts)). That is worked out, never
  stored: filing a note is moving it to a project or mentioning
  someone in it.
- A task may carry `meetingId` (#185): an action item of that meeting,
  in the meeting's project. It is optional too: a file from before it
  imports unchanged (read as null), and an export writes it only on
  tasks that have it. Deleting the meeting sets it to null.
- A project may carry `milestones` (`[{ "id", "title", "date" }]`, by
  date, 50 at most); a deadline is its `targetDate`.
- A meeting may carry `topics` (`[{ "id", "title", "done", "outcome" }]`,
  in agenda order, 50 at most, outcomes 300 characters); a file without
  them, or from before topics (M11), imports with none. A topic carried
  forward from an earlier meeting also has `carriedFrom`, the day
  (`YYYY-MM-DD`) it was first raised; `done` and `outcome` may be left
  out and read as `false` and `''`.
- A format 1 or 2 file, or one without `format`, is brought up to
  format 3 on the way in (`migrateFormat3()` in
  [`shared/migrate.ts`](../shared/migrate.ts)); the Durable Object ran
  the same rules over each space at schema 4:
  - An open task tagged `decide` gets `decide: true`. The tag is kept.
  - Each list becomes a note on the same project (or General), under
    the list's id: `## <title>`, then one `- [ ] <text>` or
    `- [x] <text>` line per item, in order. The note keeps the list's
    `createdAt` and takes its `updatedAt` as `editedAt`. A list too long
    for one note (20 000 characters) goes on in more, `<id>-2`, `<id>-3`
    and so on, under the same heading. The list itself is kept.
  - The Notepad's `scratch` is cleared.

  A note already under a list's id is left alone, so running it twice
  changes nothing. A format 3 file is read as it is: its lists are not
  turned into notes again.
- A file from before meetings (the artifact's, or an older Datapad
  export or backup) has `events` instead of `meetings`, and notes with
  `eventId`. It imports as it is, migrated on the way in
  ([`shared/migrate.ts`](../shared/migrate.ts)), by each entry's `type`:
  - `meeting`, `demo`, `other` or no type: a meeting, same id, the type
    dropped.
  - `milestone` or `deadline` on a project in the same file: a milestone
    on that project (same id, title and date). Its linked notes keep
    their text and lose the link (`meetingId` and `phase` null).
  - `milestone` or `deadline` in General, on a project the file does not
    hold, or on a project that already has 50 milestones: a meeting
    titled `Milestone: …` or `Deadline: …` (clipped to 200 characters),
    so nothing is lost.
  - `eventId` on a note becomes `meetingId`. Activity keeps its text.

  A file already in the new shape passes through unchanged, so running
  it twice changes nothing.
- Unknown keys are dropped. A field an older file lacks gets its empty
  value (`[]`, `''`, `false`, `null`); names, titles, meeting dates and
  timestamps must be there.
- Limits: [`shared/limits.ts`](../shared/limits.ts) (titles 200, bodies
  20 000 characters, 150 activity entries, 16 MiB per file).
  `test/fixtures/export.json` is a complete, fictional example.

### Moving from the artifact

1. In the artifact, use Export in the sidebar footer. You get
   `ledger-YYYY-MM-DD.json`.
2. Open Datapad, signed in as yourself. Settings → Data → Import… → pick the
   file → check the counts → Import.
3. Projects, tasks, notes, meetings, people and activity appear in every
   open tab at once. Archived projects stay archived.
4. Keep the artifact's file until you have used Datapad for a while; you
   can import it again at any time without making duplicates.

## Backups

Every night at `BACKUP_HOUR` in `BACKUP_TIME_ZONE` (3 AM America/New_York
unless you change the values in `cloudflare.config.ts`) your Durable Object's
alarm writes each space's export JSON to the `BACKUPS` R2 bucket (the
day in that zone), deletes all but that space's latest 30, and books the
next night. A space with no documents writes nothing.

```
datapad-backups/
  you@example.com/
    datapad-2026-10-24.json             main, where backups were before spaces
    <spaceId>/datapad-2026-10-24.json   every other space, in a folder named by its id
    before-erase-2026-10-28T14-05-09-120Z.json   the copy kept before a destructive change
```

**Before a destructive change**, the space's export is written to its
folder as `before-<what>-<time>.json`, where `<what>` is `erase`,
`delete` (deleting the space), `import` or `restore`. If R2 cannot take
the copy, the change does not happen. The app never lists these files.
An empty space has nothing to copy.

**How long they stay** is up to you. By default nothing prunes them: they
stay until you delete them. To have them go by themselves, set
`BEFORE_COPIES_MAX_DAYS` in `cloudflare.config.ts` to a number of days (say
`"90"`) and deploy; every night the backup alarm then deletes each
`before-*` file under your email older than that, by its upload time, in
every space's folder and a deleted space's too. Nothing else is touched:
the nightly files keep their latest 30. Empty, `0` or anything but a
whole number of days leaves it off.

If a night is missed, the next time any tab connects writes one at once.

The alarm only adds to and prunes the bucket. It never changes or deletes
a document; the only way to delete your data is the erase below.

**Restore in the app:** Settings → Data → Backups lists the open space's
backups with their sizes. Download saves one; Restore counts what it holds, asks, and merges
it in one transaction exactly like an import: same ids are replaced,
nothing else is deleted. A document you created after the backup stays.

**Restore without the app** (say the Worker is broken):

```bash
npx wrangler@4 r2 object get "datapad-backups/you@example.com/datapad-2026-10-24.json" \
  --file datapad-2026-10-24.json --remote
```

The file is an ordinary export: read it as JSON, or import it into any
Datapad through Settings → Data → Import… once the app is back.
To see what there is, every space's folder included, browse the bucket
in the dashboard (R2 → `datapad-backups` → your email). A space's id is in
the `/api/spaces` list.

## Moving a project to another space

With more than one space, a project room's More menu has **Move to…**. The
project goes with its tasks (action items keep `meetingId` when their meeting goes too), notes (its tasks' running notes among them, `taskId` kept), meetings (and their topics), milestones, lists (and their items), decisions and
activity log (unlike deleting a project, its meetings and decisions go with it rather
than to General), and the log gains "Moved from <space>". The people it
refers to (members, assignees, who its tasks are blocked on, meeting
attendees, deciders, its org's contacts, and anyone @-mentioned in its
description, tasks, notes, decisions or the org's notes) and its org are
copied; the source space keeps its copies. If the target already has an
org by that name, the project joins it. A copied person is not "me" when
the target already has a "me".

Both spaces change in one transaction: the move happens whole or not at
all. It is not undoable from the toast; move the project back instead.

## Deleting a space

Settings → Spaces → Delete… asks you to type the space's name, then
fetches a one-time token for that space (good for five minutes) and
deletes the space and every document in it. The last space cannot be
deleted; Main can, once another exists. Every tab open on it is closed and
opens the first space left.

Its backups stay in R2, with a `before-delete-…` copy of the space as it
was a moment before: nothing prunes a deleted space's nightly files, but
the app no longer lists them (`BEFORE_COPIES_MAX_DAYS`, above, ages out its
`before-*` copies with the rest). Restore one by hand (above) and import
it, or delete the folder (`<email>/<spaceId>/`) in the dashboard.

## Deleting everything

- **One browser:** clear the site's data in the browser settings.
- **Your data, keeping the app:** there is no button for it on purpose.
  Ask for a confirmation token, then post it back within five minutes:

  ```js
  // In the browser console on the Datapad tab (you are already signed in).
  const { token } = await (await fetch('/api/erase-token')).json();
  await fetch('/api/erase', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  ```

  Every document in that space (`main` here; add `?space=<id>` to both
  calls for another) is deleted and every tab open on it is sent the empty
  state. The space itself stays. The token works once; a wrong one uses it up. This is the
  only code path that deletes everything, and nothing runs it on a timer.
  The space's export is written to R2 first (`before-erase-…`, above).

- **Everyone's data, and the class:** in `cloudflare.config.ts`, replace
  the class's entry under `exports` with `exports.durableObject({ state:
  'deleted' })`, remove the `DATAPAD` binding and deploy. Cloudflare
  then deletes every Datapad object and its storage. Empty the `BACKUPS`
  bucket too. To start again, restore both lines and deploy again. This cannot be undone; export first if in doubt.

### Every store, for one email

Your data is in three stores in your account, and erasing a space empties
only the first. To leave nothing of an email behind, go through all three.
Below, `you@example.com` is the email and `you%40example.com` the same
email URL-encoded, as the KV key names carry it. Export each space first
if you might want it back.

1. **MCP grants (KV).** While the app still works, Settings → Connected
   apps → revoke each one: that deletes the grant and its tokens. Then
   check nothing is left, and delete what is (`<id>` is the namespace's,
   under Storage & Databases → KV):

   ```bash
   npx wrangler@4 kv key list --namespace-id <id> --remote --prefix "grant:you%40example.com:"
   npx wrangler@4 kv key list --namespace-id <id> --remote --prefix "token:you%40example.com:"
   npx wrangler@4 kv key delete --namespace-id <id> --remote "<name from the list>"
   ```

   The `client:…` keys are the apps' registrations, not tied to an email;
   each expires 60 days after it was last used.
2. **The object (Durable Object).** Erase every space and delete every one
   but the last (above). That empties the object of documents; what stays
   is its bookkeeping (the space list, the op-id table, `mcp_clients`). Only
   deleting the class (above) removes the object itself, and with it every
   other email's: on a single-owner deployment, that is the full delete.
3. **The backups (R2).** Every space's nightly files and `before-*` copies
   are under `you@example.com/`. In the dashboard, R2 → `datapad-backups` →
   select the `you@example.com` folder → Delete. Or let a lifecycle rule do
   it, then remove the rule:

   ```bash
   npx wrangler@4 r2 bucket lifecycle add datapad-backups delete-you "you@example.com/" --expire-days 1
   # a day or two later, once the folder is empty:
   npx wrangler@4 r2 bucket lifecycle remove datapad-backups --name delete-you
   ```

   Do this last: erasing and deleting spaces write `before-*` copies.

If you run staging and imported your data there, do all three again on
staging: its Settings → Connected apps and `OAUTH_KV` (its own
namespace, so its own `<id>` in the commands), its object, and the
`you@example.com/` folder in `datapad-v2-backups`.

Access keeps its own sign-in logs (Zero Trust → Logs) for its retention
period; they are not Datapad's to delete.
