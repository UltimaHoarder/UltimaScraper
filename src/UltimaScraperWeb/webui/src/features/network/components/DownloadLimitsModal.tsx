import { useEffect } from 'react';

import type { DownloadLimits } from '../hooks/useNetworkDownloadLimits';
import { DownloadLimitsCard } from './DownloadLimitsCard';

interface DownloadLimitsModalProps {
  limits: DownloadLimits | null;
  isLoading: boolean;
  loadError: Error | null;
  isSaving: boolean;
  saveError: Error | null;
  onSave: (limits: DownloadLimits) => Promise<unknown>;
  onClose: () => void;
}

/** The connections each download task opens, edited in a dialog from the Network page. */
export function DownloadLimitsModal({ onClose, ...card }: DownloadLimitsModalProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <section
        className="modal-content network-download-limits-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="download-limits-title"
        aria-describedby="download-limits-description"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <span className="network-kicker">Transfers</span>
            <h3 id="download-limits-title">Download limits</h3>
          </div>
          <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <p id="download-limits-description" className="network-download-limits-modal__intro">
            Connections each download task opens, through every proxy and the direct route.
          </p>
          <DownloadLimitsCard {...card} />
        </div>
      </section>
    </div>
  );
}
