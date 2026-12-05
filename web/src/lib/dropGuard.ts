// Files dropped outside a drop zone (a little off Home's upload card, on the sidebar, on a screen
// without one) would make the browser open them in the tab, unloading the app and every upload
// held only in memory (files over MEDIA_QUEUE_KEEP_MAX_BYTES). One listener on the window stops
// that. Drop zones handle their own drops first (their handlers call preventDefault, which this
// sees), so they keep working; drags without files (text, links) are left alone.

const carriesFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');

/** Stops the browser opening a dropped file that no drop zone took. */
export function guardFileDrop(e: DragEvent): void {
  if (e.defaultPrevented || !carriesFiles(e)) return;
  e.preventDefault();
  // No "copy" cursor where a drop does nothing.
  if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none';
}

/** Listens on the window (bubbling, so drop zones go first); returns the way to stop. */
export function installDropGuard(target: Window = window): () => void {
  target.addEventListener('dragover', guardFileDrop);
  target.addEventListener('drop', guardFileDrop);
  return () => {
    target.removeEventListener('dragover', guardFileDrop);
    target.removeEventListener('drop', guardFileDrop);
  };
}
