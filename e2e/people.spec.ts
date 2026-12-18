import type { APIRequestContext, Page } from '@playwright/test';
import {
  addFromSearch,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  expectSaved,
  fillNote,
  isMobile,
  openLive,
  SEED,
  test,
} from './fixtures';

interface Stored {
  tasks: Record<string, { title: string; assignee: string }>;
  people: Record<string, { name: string; me: boolean }>;
}

async function stored(request: APIRequestContext): Promise<Stored> {
  return (await request.get('/api/export.json')).json();
}

const people = (page: Page) => page.getByRole('list', { name: 'People' });
const room = (page: Page) =>
  page.locator('article[aria-labelledby="person-title"]');

async function addPerson(page: Page, name: string, me = false) {
  await page.getByRole('button', { name: 'Add person' }).click();
  const panel = page.getByRole('dialog', { name: 'Add person' });
  await panel.getByRole('textbox', { name: 'Name' }).fill(name);
  if (me) await panel.getByRole('checkbox', { name: 'This is me' }).click();
  await panel.getByRole('button', { name: 'Add person' }).click();
  await expect(panel).toBeHidden();
}

test('add, assign, mention, the person’s room, This is me, remove', async ({
  page,
  request,
}) => {
  await openLive(page, '/settings/people');
  await addPerson(page, 'Leia Organa', true);
  // Adding someone keeps you in Settings, to add the next.
  await expect(page).toHaveURL(/\/settings\/people$/);
  await expect(
    people(page).getByRole('listitem').filter({ hasText: 'Leia' }),
  ).toContainText('you');
  await addPerson(page, 'Han Solo');

  // A task assigned to Han, and a note that mentions him.
  await openLive(page, '/');
  await addFromSearch(page, 'New task');
  const panel = page.getByRole('dialog', { name: 'New task' });
  const title = panel.getByRole('textbox', { name: 'Title' });
  await title.fill('Fix the compressor');
  const who = panel.getByRole('combobox', { name: 'Assignee' });
  await who.click();
  await who.fill('han');
  await page.getByRole('option', { name: /^Han Solo/ }).click();
  await title.press('Enter');
  await expect(panel).toBeHidden();

  await addFromSearch(page, 'New note');
  const write = page.getByRole('dialog', { name: 'New note' });
  await fillNote(
    write.getByRole('textbox', { name: 'Note' }),
    'Ask @Han Solo about the **compressor**',
  );
  await write.getByRole('button', { name: 'Add note' }).click();
  await expect(write).toBeHidden();
  await expectSaved(page);

  // Han's room: no projects, the task he owes, the note in the stream.
  await page.goto('/settings/people');
  await people(page)
    .getByRole('link', { name: /Han Solo/ })
    .click();
  await expect(page).toHaveURL(/\/people\/[^/]+$/);
  const han = room(page);
  await expect(han.locator('[data-state-line]')).toContainText('No projects');
  await expect(
    han.getByRole('list', { name: 'Waiting on Han Solo' }),
  ).toContainText('Fix the compressor');
  await expect(han.getByRole('list', { name: 'Stream' })).toContainText(
    'about the compressor',
  );
  const hanUrl = page.url();

  // This is me moves to Han, and Mine follows at once.
  await han.getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Han Solo' });
  await form.getByRole('checkbox', { name: 'This is me' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(
    page.getByRole('heading', { level: 1, name: /Han Solo/ }),
  ).toContainText('you');
  await page.goto('/settings/people');
  await expect(
    people(page).getByRole('listitem').filter({ hasText: 'Leia' }),
  ).not.toContainText('you');
  await page.goto('/all?kind=task&person=me');
  await expect(page.getByRole('main')).toContainText('Fix the compressor');

  // Remove Han from his room: the note reads @unknown, the task is
  // unassigned.
  await page.goto(hanUrl);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  const ask = page.getByRole('dialog', { name: 'Remove person' });
  await expect(ask).toContainText(
    'Remove Han Solo? Mentions of them show as @unknown and 1 task becomes unassigned.',
  );
  await ask.getByRole('button', { name: 'Remove' }).click();
  await expect(page).toHaveURL(/\/settings\/people$/);
  await expect(people(page).getByRole('listitem')).toHaveText([/Leia Organa/]);
  await page.goto('/all?kind=note&view=list');
  await expect(page.getByText('Ask @unknown about the')).toBeVisible();
  await expectSaved(page);
  const data = await stored(request);
  expect(
    Object.values(data.tasks).find((t) => t.title === 'Fix the compressor')
      ?.assignee,
  ).toBe('');
});

test('a person’s room, and their old address under Settings', async ({
  page,
  request,
}) => {
  await request.post('/api/import', { data: SEED });
  await openLive(page, '/settings/people/u-chewie');
  await expect(page).toHaveURL(/\/people\/u-chewie$/);
  await expect(page).toHaveTitle('Chewbacca · Datapad');
  await expect(
    page
      .getByRole('navigation', { name: 'Narrow to a project' })
      .getByRole('link'),
  ).toHaveText(['Echo Base relocation', 'Falcon hyperdrive refit']);
  await expectAccessible(page);
});

test('Cards: counts match the detail, and a card opens the person', async ({
  page,
  request,
}) => {
  await request.post('/api/import', { data: SEED });
  await openLive(page, '/settings/people');
  await page.locator('label', { hasText: 'Cards' }).click();
  await expect(page).toHaveURL(/view=cards/);
  const cards = page.getByRole('list', { name: 'People' });
  const han = cards.getByRole('link', { name: /Han Solo/ });
  await expect(han).toContainText('2 projects · 1 open task');
  await han.click();
  await expect(page).toHaveURL(/\/people\/u-han$/);
  const pane = room(page);
  await expect(
    pane
      .getByRole('navigation', { name: 'Narrow to a project' })
      .getByRole('link'),
  ).toHaveText(['Echo Base relocation', 'Falcon hyperdrive refit']);
  await expect(
    pane.getByRole('list', { name: 'Waiting on Han Solo' }),
  ).toContainText('Find a replacement motivator');
  // The layout is remembered after navigating.
  await page.goto('/settings/people');
  await expect(page.getByRole('radio', { name: 'Cards' })).toBeChecked();
});

test('Find narrows People by name or role, and Clear filters brings them back', async ({
  page,
  request,
}) => {
  await request.post('/api/import', { data: SEED });
  await openLive(page, '/settings/people');
  const links = people(page).getByRole('link');
  await expect(links).toHaveCount(4);
  const find = page.getByRole('searchbox', { name: 'Find' });
  await find.fill('captain');
  await expect(page).toHaveURL(/q=captain/);
  await expect(links).toHaveCount(1);
  await expect(links).toContainText('Han Solo');
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);

  // Nothing matches: the filtered empty state, then everyone again.
  await find.fill('wookiee captain');
  await expect(page.getByText('None match these filters.')).toBeVisible();
  await expectAccessible(page);
  await page
    .getByRole('button', { name: 'Clear filters' })
    .filter({ visible: true })
    .first()
    .click();
  await expect(find).toHaveValue('');
  await expect(page).not.toHaveURL(/q=/);
  await expect(links).toHaveCount(4);

  // Picking someone opens their room.
  await find.fill('captain');
  await expect(links).toHaveCount(1);
  await links.first().click();
  await expect(page).toHaveURL(/\/people\/u-han$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Han Solo' }),
  ).toBeVisible();
});

test('a location on a person, Find by it, and the Table of every detail', async ({
  page,
  request,
}) => {
  await request.post('/api/import', { data: SEED });
  await openLive(page, '/people/u-chewie');
  const chewie = room(page);
  await expect(chewie.locator('[data-state-line]')).not.toContainText(
    'Kashyyyk',
  );
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Edit Chewbacca' });
  await panel.getByRole('textbox', { name: 'Location' }).fill('Kashyyyk');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel).toBeHidden();
  await expect(chewie.locator('[data-state-line]')).toContainText(
    'First mate · Kashyyyk',
  );
  await expectSaved(page);
  const data = await (await request.get('/api/export.json')).json();
  expect(data.people['u-chewie'].location).toBe('Kashyyyk');

  // Find reads the location; the list shows it beside the role.
  await page.goto('/settings/people');
  await page.getByRole('searchbox', { name: 'Find' }).fill('kashyyyk');
  await expect(people(page).getByRole('link')).toHaveText([
    /Chewbacca\s*First mate · Kashyyyk/,
  ]);
  await page.getByRole('searchbox', { name: 'Find' }).fill('');

  // The Table: one row per person, every detail in its own column.
  await page.locator('label', { hasText: 'Table' }).click();
  await expect(page).toHaveURL(/view=table/);
  if (isMobile(page)) {
    const han = page.getByRole('link', { name: /Han Solo/ });
    await expect(han).toContainText('Captain · Corellia');
    await expect(han).toContainText('1 open');
  } else {
    const table = page.getByRole('table', { name: 'People' });
    await expect(
      table.getByRole('columnheader').filter({ visible: true }),
    ).toHaveText([
      /Name/,
      /Role/,
      /Location/,
      /Orgs/,
      /Projects/,
      /Open/,
      /Waiting on them/,
      /Notes/,
      '',
    ]);
    const han = table.getByRole('row').filter({ hasText: 'Han Solo' });
    await expect(han).toContainText('Captain');
    await expect(han).toContainText('Corellia');
    await expect(han).toContainText('Echo Base relocation');
    // Location sorts A–Z with blanks last.
    await table.getByRole('button', { name: /Location/ }).click();
    await expect(
      table.getByRole('row').nth(1).getByRole('link').first(),
    ).toHaveText('Mon Mothma');
  }
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
  // The layout is remembered after navigating.
  await page.goto('/settings/people');
  await expect(page.getByRole('radio', { name: 'Table' })).toBeChecked();
});

test('notes on a person, and Edit from People and Orgs without leaving the list', async ({
  page,
  request,
}) => {
  await request.post('/api/import', { data: SEED });

  // Han's notes show in his room.
  await openLive(page, '/people/u-han');
  await expect(
    page.getByRole('region', { name: 'Notes on Han Solo' }),
  ).toContainText('Prefers short updates');

  // Edit from the list opens the panel in place; the notes save.
  await page.goto('/settings/people');
  await people(page).getByRole('button', { name: 'Edit Chewbacca' }).click();
  const panel = page.getByRole('dialog', { name: 'Edit Chewbacca' });
  await expect(page).toHaveURL(/\/settings\/people$/);
  await fillNote(
    panel.getByRole('textbox', { name: 'Notes' }),
    'Speaks Shyriiwook. Ask @Han Solo to translate',
  );
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/people$/);
  await expectSaved(page);
  const data = await (await request.get('/api/export.json')).json();
  expect(data.people['u-chewie'].notes).toBe(
    'Speaks Shyriiwook. Ask @{u-han} to translate',
  );

  // Find reads the notes; the Table shows them, with Edit on each row.
  await page.getByRole('searchbox', { name: 'Find' }).fill('shyriiwook');
  await expect(people(page).getByRole('link')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Find' }).fill('');
  await page.locator('label', { hasText: 'Table' }).click();
  await expect(page).toHaveURL(/view=table/);
  if (!isMobile(page)) {
    await expect(
      page
        .getByRole('table', { name: 'People' })
        .getByRole('row')
        .filter({ hasText: 'Chewbacca' }),
    ).toContainText('Speaks Shyriiwook. Ask @Han Solo to translate');
  }
  await page
    .getByRole('button', { name: 'Edit Han Solo' })
    .filter({ visible: true })
    .click();
  await expect(
    page.getByRole('dialog', { name: 'Edit Han Solo' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);

  // Orgs: Edit on the row opens the org panel in place.
  await page.goto('/settings/orgs');
  await page.getByRole('button', { name: 'Organize orgs' }).click();
  await page
    .getByRole('list', { name: 'Orgs' })
    .getByRole('button', { name: /^Edit / })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'Org' })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/orgs$/);
});
