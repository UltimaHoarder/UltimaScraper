import { useState } from 'react';
import type {
  BulkProxyReplaceItem,
  BulkProxyReplaceRequest,
  BulkProxyReplaceResponse,
  NetworkProxy,
} from '../../../api/types/network';

type ReplaceScope = 'selected' | 'shown' | 'all';

interface ReplaceProxyHostsModalProps {
  proxies: NetworkProxy[];
  filteredProxies: NetworkProxy[];
  selectedProxyUrls: string[];
  runReplace: (request: BulkProxyReplaceRequest) => Promise<BulkProxyReplaceResponse>;
  onApplied: (response: BulkProxyReplaceResponse) => void;
  onClose: () => void;
}

const PREVIEW_LIMIT = 200;

const STATUS_LABELS: Record<BulkProxyReplaceItem['status'], string> = {
  changed: 'CHANGE',
  invalid: 'INVALID',
  conflict: 'CONFLICT',
  managed: 'PLUGIN',
};

/** A proxy URL's host or IP, without credentials, port or IPv6 brackets. */
function proxyHost(url: string): string | null {
  try {
    const hostname = new URL(url).hostname;
    return hostname.replace(/^\[(.*)\]$/, '$1') || null;
  } catch {
    return null;
  }
}

/** The host every given proxy uses, or null when they differ. */
function sharedProxyHost(urls: string[]): string | null {
  const hosts = new Set(urls.map(proxyHost));
  if (hosts.size !== 1) return null;
  const [host] = hosts;
  return host;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function errorMessage(error: unknown): string {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  return error instanceof Error ? error.message : 'Request failed';
}

/** Find/replace across proxy hosts: preview every rename, then apply it. */
export function ReplaceProxyHostsModal({
  proxies,
  filteredProxies,
  selectedProxyUrls,
  runReplace,
  onApplied,
  onClose,
}: ReplaceProxyHostsModalProps) {
  const isFiltered = filteredProxies.length !== proxies.length;
  const [scope, setScope] = useState<ReplaceScope>(
    selectedProxyUrls.length > 0 ? 'selected' : isFiltered ? 'shown' : 'all',
  );
  // null until the user types, so Find can follow the scope's shared host.
  const [typedFind, setTypedFind] = useState<string | null>(null);
  const [replace, setReplace] = useState('');
  const [target, setTarget] = useState<'host' | 'url'>('host');
  const [regex, setRegex] = useState(false);
  const [preview, setPreview] = useState<{ key: string; response: BulkProxyReplaceResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);

  const scopeUrls: Record<ReplaceScope, string[] | undefined> = {
    selected: selectedProxyUrls,
    shown: filteredProxies.map((proxy) => proxy.url),
    all: undefined,
  };
  const selectedSet = new Set(selectedProxyUrls);
  const scopeProxyUrls: Record<ReplaceScope, string[]> = {
    selected: proxies.filter((proxy) => selectedSet.has(proxy.url)).map((proxy) => proxy.url),
    shown: filteredProxies.map((proxy) => proxy.url),
    all: proxies.map((proxy) => proxy.url),
  };
  const sharedHost = sharedProxyHost(scopeProxyUrls[scope]);
  const suggestedFind = sharedHost ? (regex ? escapeRegex(sharedHost) : sharedHost) : '';
  const find = typedFind ?? suggestedFind;
  const findIsSuggested = typedFind === null && suggestedFind !== '';
  const scopeCounts: Record<ReplaceScope, number> = {
    selected: selectedProxyUrls.length,
    shown: filteredProxies.length,
    all: proxies.length,
  };

  const request: Omit<BulkProxyReplaceRequest, 'dry_run'> = {
    proxy_urls: scopeUrls[scope],
    find,
    replace,
    target,
    regex,
  };
  const requestKey = JSON.stringify(request);
  const currentPreview = preview?.key === requestKey ? preview.response : null;
  const canPreview = find !== '' && scopeCounts[scope] > 0 && busy === null;
  const canApply = currentPreview !== null && currentPreview.changed_count > 0 && busy === null;

  const runPreview = async () => {
    if (!canPreview) return;
    setBusy('preview');
    setError(null);
    try {
      const response = await runReplace({ ...request, dry_run: true });
      setPreview({ key: requestKey, response });
    } catch (previewError) {
      setPreview(null);
      setError(errorMessage(previewError));
    } finally {
      setBusy(null);
    }
  };

  const runApply = async () => {
    if (!canApply) return;
    setBusy('apply');
    setError(null);
    try {
      const response = await runReplace({ ...request, dry_run: false });
      onApplied(response);
    } catch (applyError) {
      setError(errorMessage(applyError));
      setBusy(null);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void runPreview();
    }
  };

  const scopeOptions: { value: ReplaceScope; label: string }[] = [
    { value: 'selected', label: `Selected (${scopeCounts.selected})` },
    ...(isFiltered ? [{ value: 'shown' as const, label: `Shown by filter (${scopeCounts.shown})` }] : []),
    { value: 'all', label: `All proxies (${scopeCounts.all})` },
  ];

  const items = currentPreview?.items ?? [];
  const shownItems = items.slice(0, PREVIEW_LIMIT);

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="replace-proxy-hosts-title">
      <div className="modal-content wy-dialog proxy-replace">
        <div className="modal-header">
          <div>
            <span className="network-kicker">BULK HOST REPLACE // USV-02</span>
            <h2 id="replace-proxy-hosts-title">Replace Proxy Hosts</h2>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close modal">
            ×
          </button>
        </div>
        <div className="modal-body">
          <fieldset className="proxy-replace__options">
            <legend>Apply to</legend>
            {scopeOptions.map((option) => (
              <label key={option.value}>
                <input
                  type="radio"
                  name="proxy-replace-scope"
                  value={option.value}
                  checked={scope === option.value}
                  disabled={scopeCounts[option.value] === 0}
                  onChange={() => setScope(option.value)}
                />
                {option.label}
              </label>
            ))}
          </fieldset>

          <fieldset className="proxy-replace__options">
            <legend>Search in</legend>
            <label>
              <input
                type="radio"
                name="proxy-replace-target"
                value="host"
                checked={target === 'host'}
                onChange={() => setTarget('host')}
              />
              Host / IP only
            </label>
            <label>
              <input
                type="radio"
                name="proxy-replace-target"
                value="url"
                checked={target === 'url'}
                onChange={() => setTarget('url')}
              />
              Whole URL (scheme, host, port)
            </label>
            <label>
              <input type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} />
              Regular expression
            </label>
          </fieldset>

          <div className="proxy-replace__fields">
            <div className="form-group">
              <label htmlFor="proxy-replace-find">Find</label>
              <input
                id="proxy-replace-find"
                type="text"
                value={find}
                onChange={(event) => setTypedFind(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={regex ? '^192\\.0\\.2\\.' : '192.0.2.'}
                autoFocus={!findIsSuggested}
                spellCheck={false}
              />
              {findIsSuggested ? (
                <span className="form-hint">Every proxy here uses this host.</span>
              ) : null}
            </div>
            <div className="form-group">
              <label htmlFor="proxy-replace-replace">Replace with</label>
              <input
                id="proxy-replace-replace"
                type="text"
                value={replace}
                onChange={(event) => setReplace(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="198.51.100."
                autoFocus={findIsSuggested}
                spellCheck={false}
              />
            </div>
          </div>
          <span className="form-hint">
            Credentials in proxy URLs are never searched or changed. Accounts assigned to a renamed proxy move with it.
          </span>

          {error ? (
            <p className="proxy-replace__error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="bulk-edit-preview proxy-replace__preview" aria-live="polite">
            <span className="network-kicker">
              {currentPreview
                ? `PREVIEW // ${currentPreview.changed_count} WILL CHANGE · ${currentPreview.skipped_count} SKIPPED · ${currentPreview.matched_count}/${currentPreview.scanned_count} MATCHED`
                : 'PREVIEW'}
            </span>
            {currentPreview === null ? (
              <p className="proxy-replace__empty">
                {preview ? 'Inputs changed. Preview again before applying.' : 'Preview to see which proxies change.'}
              </p>
            ) : items.length === 0 ? (
              <p className="proxy-replace__empty">No proxy matches.</p>
            ) : (
              <ul className="bulk-edit-preview-list proxy-replace__list" aria-label="Replace preview">
                {shownItems.map((item, index) => (
                  <li key={`${index}:${item.before}`} className={`proxy-replace__row proxy-replace__row--${item.status}`}>
                    <span className="proxy-replace__status">{STATUS_LABELS[item.status]}</span>
                    <code className="proxy-replace__before">{item.before}</code>
                    <span aria-hidden="true">→</span>
                    <code className="proxy-replace__after">{item.after ?? '—'}</code>
                    {item.message ? <span className="proxy-replace__message">{item.message}</span> : null}
                  </li>
                ))}
                {items.length > shownItems.length ? (
                  <li className="bulk-edit-preview-more">+ {items.length - shownItems.length} more</li>
                ) : null}
              </ul>
            )}
            {currentPreview?.errors.length ? (
              <ul className="proxy-replace__errors">
                {currentPreview.errors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn-cancel network-button" onClick={onClose}>
            Cancel
          </button>
          <button className="network-button network-button--secondary" onClick={() => void runPreview()} disabled={!canPreview}>
            {busy === 'preview' ? 'Previewing…' : 'Preview'}
          </button>
          <button
            className="btn-save network-button network-button--primary"
            onClick={() => void runApply()}
            disabled={!canApply}
          >
            {busy === 'apply'
              ? 'Applying…'
              : `Apply to ${currentPreview?.changed_count ?? 0} Prox${currentPreview?.changed_count === 1 ? 'y' : 'ies'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
