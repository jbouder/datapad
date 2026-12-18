import { PencilSimpleIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Edit, as an icon button on a row or card of a list (People, Orgs): it
 * opens the record's panel in place, so editing needs no trip to its
 * page. Always shown, 44px on touch; its name says whose it is.
 */
export function EditButton({
  name,
  onClick,
  className,
}: {
  /** Whose: "Edit {name}". */
  name: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title="Edit"
      className={cn('press size-11 shrink-0 desk:size-8', className)}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <PencilSimpleIcon />
      <span className="sr-only">Edit {name}</span>
    </Button>
  );
}
