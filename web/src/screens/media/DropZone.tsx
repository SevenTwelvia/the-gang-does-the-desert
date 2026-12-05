// STUB (wave 2, the queue agent replaces the implementation; keep this interface): drag and drop
// photos and videos anywhere inside it to add them to the upload queue for `trip` (desktop).
// Shows "Drop to upload to <trip>" while dragging, then "5 added to the upload queue for <trip>
// · Change trip".
import type { ReactNode } from 'react';

export function MediaDropZone({
  children,
  className,
}: {
  /** The trip files go to (null: no trip, dropping does nothing). */
  trip: { id: string; name: string } | null;
  className?: string;
  children: ReactNode;
}) {
  return <div className={className}>{children}</div>;
}
