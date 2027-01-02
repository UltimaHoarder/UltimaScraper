import { useEffect, useId, useState, type FormEvent } from 'react';

import type { DownloadLimits } from '../hooks/useNetworkDownloadLimits';
import {
  parseDownloadLimits,
  toDownloadLimitsDraft,
  type DownloadLimitsDraft,
} from '../lib/downloadLimits';

const FIELDS: { key: keyof DownloadLimits; label: string; help: string }[] = [
  {
    key: 'max_concurrency',
    label: 'Max concurrency',
    help: 'Parts transferring at once in one download task.',
  },
  {
    key: 'per_domain_concurrency',
    label: 'Per-domain concurrency',
    help: 'Connections to one host, such as the OnlyFans CDN. A large file can use them all.',
  },
  {
    key: 'head_concurrency',
    label: 'HEAD concurrency',
    help: 'Size checks running at once.',
  },
];

interface DownloadLimitsCardProps {
  limits: DownloadLimits | null;
  isLoading: boolean;
  loadError: Error | null;
  isSaving: boolean;
  saveError: Error | null;
  onSave: (limits: DownloadLimits) => Promise<unknown>;
}

export function DownloadLimitsCard({
  limits,
  isLoading,
  loadError,
  isSaving,
  saveError,
  onSave,
}: DownloadLimitsCardProps) {
  const baseId = useId();
  const [openTipId, setOpenTipId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DownloadLimitsDraft | null>(
    limits ? toDownloadLimitsDraft(limits) : null,
  );
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!('interestForElement' in HTMLButtonElement.prototype)) {
      void import('interestfor').catch(() => {});
    }

    const probe = document.createElement('div');
    probe.popover = 'hint';
    const needsHintFallback = probe.popover !== 'hint';

    const handleBeforeToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      const target = toggleEvent.target;
      if (!(target instanceof HTMLElement)) return;
      const isToggletip =
        target.getAttribute('popover') === 'hint' &&
        Boolean(target.id && document.querySelector(`[popovertarget="${CSS.escape(target.id)}"]`));
      if (toggleEvent.newState === 'open' && isToggletip) {
        target.popover = 'auto';
      }
    };

    const handleToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      const target = toggleEvent.target;
      if (!(target instanceof HTMLElement) || !target.id.startsWith(baseId)) return;
      setOpenTipId((current) => {
        if (toggleEvent.newState === 'open') return target.id;
        return current === target.id ? null : current;
      });
    };

    if (needsHintFallback) {
      document.addEventListener('beforetoggle', handleBeforeToggle, true);
    }
    document.addEventListener('toggle', handleToggle, true);
    return () => {
      if (needsHintFallback) {
        document.removeEventListener('beforetoggle', handleBeforeToggle, true);
      }
      document.removeEventListener('toggle', handleToggle, true);
    };
  }, [baseId]);

  // Start again from the saved values whenever they change.
  const savedKey = limits ? JSON.stringify(limits) : '';
  const [shownKey, setShownKey] = useState(savedKey);
  if (limits && savedKey !== shownKey) {
    setShownKey(savedKey);
    setDraft(toDownloadLimitsDraft(limits));
  }

  const parsed = draft ? parseDownloadLimits(draft) : null;
  const changed = Boolean(
    parsed && limits && FIELDS.some(({ key }) => parsed[key] !== limits[key]),
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!parsed || !changed) {
      return;
    }
    setSaved(false);
    try {
      await onSave(parsed);
      setSaved(true);
    } catch {
      // saveError shows the reason.
    }
  };

  return (
    <article className="network-pool-card network-download-limits">
      {isLoading ? <p>Loading download limits…</p> : null}
      {loadError ? (
        <p className="network-download-limits__error" role="alert">
          Could not load download limits: {loadError.message}
        </p>
      ) : null}
      {draft ? (
        <form className="network-download-limits__form" onSubmit={handleSubmit}>
          <div className="network-download-limits__fields">
            {FIELDS.map(({ key, label, help }) => {
              const inputId = `${baseId}-${key}`;
              const tipId = `${baseId}-${key}-tip`;
              return (
                <div key={key} className="network-download-limits__field">
                  <div className="network-download-limits__label-row">
                    <label htmlFor={inputId}>{label}</label>
                    <button
                      type="button"
                      className="network-download-limits__tip-trigger"
                      aria-label="More information"
                      aria-expanded={openTipId === tipId}
                      popoverTarget={tipId}
                      popoverTargetAction="show"
                      {...({ interestfor: tipId } as Record<string, string>)}
                    >
                      ?
                    </button>
                    <div
                      id={tipId}
                      role="tooltip"
                      className="network-download-limits__tip-popover"
                      {...({ popover: 'hint' } as Record<string, string>)}
                    >
                      {help}
                    </div>
                  </div>
                  <input
                    id={inputId}
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    value={draft[key]}
                    onChange={(event) => {
                      setSaved(false);
                      setDraft({ ...draft, [key]: event.target.value });
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="network-download-limits__footer">
            <button
              type="submit"
              className="network-button network-button--primary"
              disabled={!parsed || !changed || isSaving}
            >
              {isSaving ? 'Saving…' : 'Save limits'}
            </button>
          </div>
          {!parsed ? (
            <p className="network-download-limits__error" role="alert">
              Each limit must be a whole number of at least 1.
            </p>
          ) : null}
          {saveError ? (
            <p className="network-download-limits__error" role="alert">
              Could not save: {saveError.message}
            </p>
          ) : null}
          {saved && !changed ? (
            <p className="network-download-limits__saved" role="status">Saved.</p>
          ) : null}
        </form>
      ) : null}
    </article>
  );
}
