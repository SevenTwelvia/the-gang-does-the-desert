import { useEffect, useId, useRef, type ReactNode } from 'react';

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

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      onClose={onClose}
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
