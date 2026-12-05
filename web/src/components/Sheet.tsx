import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * A sheet that slides up on phones and sits in the middle on wide screens. Built on <dialog>,
 * so focus stays inside, Escape closes it and the page behind is inert.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  trailing,
  closeLabel = 'Cancel',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  trailing?: ReactNode;
  closeLabel?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // A sheet that's only there while open closes before it goes, so focus goes back to the button
  // that opened it, not to the top of the page. (Its close event then comes too late to matter.)
  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Escape: close it here, so focus goes back to where it was, and tell the page at once
        // (the close event comes a moment later), so a tap right after opens it again.
        e.preventDefault();
        e.currentTarget.close();
        onClose();
      }}
      onClose={(e) => {
        // The close event comes a moment after the dialog closes, so it can land after the
        // sheet was opened again (Escape or Cancel, then Enter on the button that opens it).
        // That one is stale: the sheet stays open.
        if (!e.currentTarget.open) onClose();
      }}
      onClick={(e) => {
        // A tap on the dimmed backdrop closes the sheet.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {open ? (
        <>
          <div className="sheet-header">
            <button type="button" className="btn btn-plain" onClick={onClose}>
              {closeLabel}
            </button>
            <h2 className="sheet-title" id={titleId}>
              {title}
            </h2>
            {trailing ?? <span />}
          </div>
          <div className="sheet-body">{children}</div>
        </>
      ) : null}
    </dialog>
  );
}
