import { useEffect, useState } from 'react';

import { useI18n } from '../../../i18n/i18n';
import './TaskSearchField.css';

export const TASK_SEARCH_DEBOUNCE_MS = 350;

interface TaskSearchFieldProps {
  /** The search the task list is filtered by now. */
  value: string;
  /** Receives the trimmed search once typing pauses, or at once on Enter or clear. */
  onChange: (value: string) => void;
  delayMs?: number;
}

/** A search box for a job's tasks; the server does the matching, so paging stays correct. */
export function TaskSearchField({ value, onChange, delayMs = TASK_SEARCH_DEBOUNCE_MS }: TaskSearchFieldProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const [seenValue, setSeenValue] = useState(value);
  if (value !== seenValue) {
    // Another control (such as "Clear all filters") changed the search.
    setSeenValue(value);
    if (value !== draft.trim()) setDraft(value);
  }

  const pending = draft.trim() !== value;
  useEffect(() => {
    if (!pending) return undefined;
    const timer = window.setTimeout(() => onChange(draft.trim()), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, draft, onChange, pending]);

  const clear = () => {
    setDraft('');
    if (value) onChange('');
  };

  return (
    <div className="jdm-runbook-search" role="search">
      <input
        type="search"
        aria-label={t('jobs.pipeline.searchTasks')}
        placeholder={t('jobs.pipeline.searchPlaceholder')}
        aria-busy={pending || undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (pending) onChange(draft.trim());
          } else if (event.key === 'Escape' && draft) {
            event.preventDefault();
            clear();
          }
        }}
      />
      {draft && (
        <button type="button" className="jdm-runbook-search-clear" aria-label={t('jobs.pipeline.clearSearch')} onClick={clear}>
          ×
        </button>
      )}
    </div>
  );
}
