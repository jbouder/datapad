import { useMemo, useState } from 'react';
import { LIMITS } from '#shared/limits';
import { namesToTokens, tokensToNames } from '#shared/mentions';
import type { Person } from '#shared/types';
import { Field } from '@/components/Field';
import { NoteComposer } from '@/components/NoteComposer';
import { SidePanel, SidePanelCancel, useDirty } from '@/components/SidePanel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useDatapad } from '@/hooks/useDatapad';
import { useToast } from '@/providers/ToastProvider';

/**
 * What Remove asks: their mentions read @unknown, and how many tasks
 * lose their assignee. The person form and a person's room ask the same.
 */
export function removeQuestion(name: string, assigned: number): string {
  const tasks =
    assigned > 0
      ? ` and ${assigned === 1 ? '1 task becomes' : `${assigned} tasks become`} unassigned.`
      : '.';
  return `Remove ${name}? Mentions of them show as @unknown${tasks}`;
}

/**
 * Add a person, or edit one: name, role, location, notes, "This is me" (at most one person;
 * ticking it here moves it). Remove confirms and says what happens to
 * their mentions and assignments.
 */
export function PersonForm({
  person,
  open,
  onClose,
  onExited,
  onAdded,
  onRemoved,
}: {
  /** Omit to add someone new. */
  person?: Person;
  open: boolean;
  onClose: () => void;
  onExited: () => void;
  onAdded?: (id: string) => void;
  onRemoved?: () => void;
}) {
  const { state, actions } = useDatapad();
  const { show } = useToast();
  const people = state?.people ?? {};
  const [initial] = useState(() => ({
    name: person?.name ?? '',
    role: person?.role ?? '',
    location: person?.location ?? '',
    notes: person ? tokensToNames(person.notes ?? '', state?.people ?? {}) : '',
    me: person?.me ?? false,
  }));
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const dirty = useDirty(values, initial);

  const assigned = useMemo(
    () =>
      person
        ? Object.values(state?.tasks ?? {}).filter(
            (t) => t.assignee === person.id,
          ).length
        : 0,
    [state?.tasks, person],
  );

  const save = () => {
    const name = values.name.trim();
    if (!name) {
      setError('Give them a name');
      document.getElementById('person-name')?.focus();
      return;
    }
    const role = values.role.trim();
    const location = values.location.trim();
    const notes = namesToTokens(values.notes.trim(), people);
    if (!person) {
      const id = actions.addPerson({
        name,
        role,
        location,
        notes,
        me: values.me,
      });
      if (!id) return;
      show(`Added ${name}`);
      onAdded?.(id);
      onClose();
      return;
    }
    const patch = Object.fromEntries(
      Object.entries({ name, role, location, notes, me: values.me }).filter(
        ([k, v]) => v !== (person[k as keyof Person] ?? ''),
      ),
    );
    if (Object.keys(patch).length) {
      if (!actions.editPerson({ id: person.id, patch })) return;
      show(`Saved ${name}`);
    }
    onClose();
  };

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      onExited={onExited}
      title={person ? `Edit ${person.name}` : 'Add person'}
      dirty={dirty}
      onSubmit={save}
      footer={
        person && confirming ? (
          <div
            role="alertdialog"
            aria-labelledby="remove-question"
            className="flex w-full flex-wrap items-center gap-2"
          >
            <p id="remove-question" className="flex-1 text-sm">
              {removeQuestion(person.name, assigned)}
            </p>
            <Button
              type="button"
              variant="outline"
              className="press"
              autoFocus
              onClick={() => setConfirming(false)}
            >
              Keep them
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="press"
              onClick={() => {
                if (!actions.removePerson({ id: person.id })) return;
                onClose();
                onRemoved?.();
                show(`Removed ${person.name}`);
              }}
            >
              Remove
            </Button>
          </div>
        ) : (
          <>
            {person && (
              <Button
                type="button"
                variant="ghost"
                className="press text-destructive"
                onClick={() => setConfirming(true)}
              >
                Remove
              </Button>
            )}
            <span className="flex-1" />
            <SidePanelCancel />
            <Button type="submit" className="press">
              {person ? 'Save' : 'Add person'}
            </Button>
          </>
        )
      }
    >
      <Field label="Name" required error={error}>
        <Input
          id="person-name"
          value={values.name}
          maxLength={LIMITS.nameMax}
          autoComplete="off"
          className="h-11 text-base desk:h-8 desk:text-xs"
          onChange={(e) => {
            setValues((v) => ({ ...v, name: e.target.value }));
            if (error && e.target.value.trim()) setError(null);
          }}
        />
      </Field>
      <Field label="Role">
        <Input
          value={values.role}
          maxLength={LIMITS.nameMax}
          autoComplete="off"
          className="h-11 text-base desk:h-8 desk:text-xs"
          onChange={(e) => setValues((v) => ({ ...v, role: e.target.value }))}
        />
      </Field>
      <Field label="Location">
        <Input
          value={values.location}
          maxLength={LIMITS.nameMax}
          autoComplete="off"
          placeholder="City, timezone or office"
          className="h-11 text-base desk:h-8 desk:text-xs"
          onChange={(e) =>
            setValues((v) => ({ ...v, location: e.target.value }))
          }
        />
      </Field>
      <Field
        label="Notes"
        hint="Background, preferences, context. Markdown; @ to mention"
      >
        <NoteComposer
          value={values.notes}
          onChange={(notes) => setValues((v) => ({ ...v, notes }))}
          people={people}
          rows={4}
        />
      </Field>
      <label
        htmlFor="person-me"
        className="flex min-h-11 items-center gap-2 text-sm desk:min-h-8"
      >
        <Checkbox
          id="person-me"
          checked={values.me}
          onCheckedChange={(me) =>
            setValues((v) => ({ ...v, me: me === true }))
          }
        />
        This is me
        <span className="text-xs text-muted-foreground">
          (enables the “Mine” filter)
        </span>
      </label>
    </SidePanel>
  );
}
