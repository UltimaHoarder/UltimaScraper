import { useId, useMemo } from 'react';

import type { NetworkProxy } from '../../../api/types/network';
import { proxyGroupNames, type ProxyPool } from '../lib/proxyPool';
import './ProxyPoolPicker.css';

interface ProxyPoolPickerProps {
  /** Configured proxies, as the Network page lists them. */
  proxies: NetworkProxy[] | undefined;
  value: ProxyPool;
  onChange: (next: ProxyPool) => void;
  /** Group names to offer besides those of the listed proxies. */
  extraGroups?: string[];
  label?: string;
  disabled?: boolean;
}

const isEnabled = (proxy: NetworkProxy) => proxy.enabled !== false;

/**
 * Chooses the proxies and proxy groups an account's tasks spread across.
 * Each task takes the least busy of them and keeps it to the end; the first
 * chosen proxy is the account's primary one.
 */
export function ProxyPoolPicker({
  proxies,
  value,
  onChange,
  extraGroups = [],
  label = 'Proxies (optional)',
  disabled = false,
}: ProxyPoolPickerProps) {
  const baseId = useId();
  const { proxyIds, proxyGroups } = value;
  const configured = useMemo(() => proxies ?? [], [proxies]);
  const byUrl = useMemo(
    () => new Map(configured.map((proxy) => [proxy.url, proxy])),
    [configured],
  );

  const groupNames = useMemo(() => {
    const names = new Set([...proxyGroupNames(configured), ...extraGroups, ...proxyGroups]);
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [configured, extraGroups, proxyGroups]);

  const enabledMembers = (group: string) =>
    configured.filter((proxy) => proxy.group?.trim() === group && isEnabled(proxy));

  const addable = configured.filter(
    (proxy) => isEnabled(proxy) && !proxyIds.includes(proxy.url),
  );

  /** Distinct proxies the tasks may land on. */
  const poolSize = useMemo(() => {
    const urls = new Set(proxyIds);
    for (const group of proxyGroups) {
      for (const proxy of configured) {
        if (proxy.group?.trim() === group && isEnabled(proxy)) urls.add(proxy.url);
      }
    }
    return urls.size;
  }, [configured, proxyGroups, proxyIds]);

  const setProxyIds = (next: string[]) => onChange({ proxyIds: next, proxyGroups });

  const move = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= proxyIds.length) return;
    const next = [...proxyIds];
    [next[index], next[target]] = [next[target], next[index]];
    setProxyIds(next);
  };

  const toggleGroup = (group: string, checked: boolean) => {
    const next = checked
      ? [...proxyGroups.filter((name) => name !== group), group]
      : proxyGroups.filter((name) => name !== group);
    onChange({ proxyIds, proxyGroups: next });
  };

  const isEmpty = proxyIds.length === 0 && proxyGroups.length === 0;
  const titleId = `${baseId}-title`;
  const groupsLegendId = `${baseId}-groups`;

  return (
    <div className="proxy-pool" role="group" aria-labelledby={titleId}>
      <span id={titleId} className="proxy-pool__title">
        {label}
      </span>
      {isEmpty ? (
        <p className="proxy-pool__empty">🌐 Direct connection</p>
      ) : proxyIds.length > 0 ? (
        <ol className="proxy-pool__list" aria-label="Chosen proxies">
          {proxyIds.map((url, index) => {
            const proxy = byUrl.get(url);
            const note = !proxy ? 'not configured' : !isEnabled(proxy) ? 'disabled' : null;
            return (
              <li key={url} className="proxy-pool__item">
                <div className="proxy-pool__item-body">
                  {index === 0 ? <span className="proxy-pool__primary">Primary</span> : null}
                  <code className="proxy-pool__url" title={url}>{url}</code>
                  {proxy?.username ? (
                    <small className="proxy-pool__meta">{proxy.username}</small>
                  ) : null}
                  {note ? <small className="proxy-pool__warn">{note}</small> : null}
                </div>
                <div className="proxy-pool__item-actions">
                  <button
                    type="button"
                    onClick={() => move(index, -1)}
                    disabled={disabled || index === 0}
                    aria-label={`Move ${url} up`}
                    title="Move up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 1)}
                    disabled={disabled || index === proxyIds.length - 1}
                    aria-label={`Move ${url} down`}
                    title="Move down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => setProxyIds(proxyIds.filter((entry) => entry !== url))}
                    disabled={disabled}
                    aria-label={`Remove ${url}`}
                    title="Remove"
                  >
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="proxy-pool__empty">
          Primary: the first enabled proxy of group <strong>{proxyGroups[0]}</strong>
        </p>
      )}

      <select
        className="proxy-pool__add"
        aria-label="Add proxy"
        value=""
        disabled={disabled || addable.length === 0}
        onChange={(event) => {
          if (event.target.value) setProxyIds([...proxyIds, event.target.value]);
        }}
      >
        <option value="">
          {addable.length === 0
            ? configured.length === 0
              ? 'No proxies configured'
              : 'Every enabled proxy is chosen'
            : '+ Add a proxy…'}
        </option>
        {addable.map((proxy) => (
          <option key={proxy.id} value={proxy.url}>
            {proxy.url}
            {proxy.username ? ` (${proxy.username})` : ''}
            {proxy.group ? ` · ${proxy.group}` : ''}
          </option>
        ))}
      </select>

      {groupNames.length > 0 ? (
        <div className="proxy-pool__groups" role="group" aria-labelledby={groupsLegendId}>
          <span id={groupsLegendId} className="proxy-pool__groups-title">
            Proxy groups
          </span>
          {groupNames.map((group) => {
            const members = enabledMembers(group).length;
            return (
              <label key={group} className="proxy-pool__group">
                <input
                  type="checkbox"
                  checked={proxyGroups.includes(group)}
                  disabled={disabled}
                  onChange={(event) => toggleGroup(group, event.target.checked)}
                />
                <span>{group}</span>
                <small>
                  {members} enabled prox{members === 1 ? 'y' : 'ies'}
                </small>
              </label>
            );
          })}
        </div>
      ) : null}

      {poolSize > 1 ? (
        <span className="form-hint proxy-pool__hint">
          Tasks spread across these proxies; the site sees this account from several IPs at once.
        </span>
      ) : poolSize === 1 ? (
        <span className="form-hint proxy-pool__hint">All requests will use this proxy.</span>
      ) : !isEmpty ? (
        <span className="form-hint proxy-pool__hint">
          The chosen groups have no enabled proxies.
        </span>
      ) : null}
    </div>
  );
}
