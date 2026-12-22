import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ContentMediaModalProps {
  title: string;
  /** The player is open on top, and takes the Escape key. */
  covered: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** Every media item of a post or message, over the page. */
export function ContentMediaModal({ title, covered, onClose, children }: ContentMediaModalProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (covered) return;
    const handleKey = (event: KeyboardEvent) => {
      // The Escape that closes the player still arrives here afterwards.
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [covered, onClose]);

  return createPortal(
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal content-media-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button ref={closeRef} type="button" className="modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body content-media-modal-grid">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
