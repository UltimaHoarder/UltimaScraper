import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  addUploadAccount,
  createAutoAccounts,
  deleteUpload,
  resumeUpload,
  linkUploadParts,
  deleteUploadAccount,
  estimateUpload,
  getUpload,
  getUploadAccountCredentials,
  getUploadEncoders,
  getUploadReference,
  listUploadAccounts,
  listUploads,
  planUpload,
  startUpload,
  syncUploadAccount,
  updateUploadAccount,
  type BackendMediaCapabilities,
  type EncodeOptions,
  type QualityMetric,
  type UploadPartLive,
  type UploadAccount,
  type UploadAccountCredentials,
  type UploadEstimate,
  type UploadPlan,
  type UploadPlanRequest,
  type UploadProviderName,
  type UploadReference,
  type UploadView,
} from '../../../api/uploads';
import { browseUsers } from '../../../api/users';
import type { UserBrowserItem } from '../../../api/types/users';
import { SITES, siteLabel } from '../../../shared/lib/sites';
import { copyText } from '../../../utils/clipboard';
import { formatBytes, requestErrorMessage } from '../../system/lib/systemUtils';
import megaLogo from '../../../assets/hosts/mega.svg';
import gofileLogo from '../../../assets/hosts/gofile.png';
import {
  accountUsable,
  accountUsedPercent,
  contentTypeLabel,
  DEFAULT_DIRECTORY_FORMAT,
  groupByContentType,
  isTerminalStatus,
  mediaTypeLabel,
  previewDirectory,
  rowSelected,
  selectedTotals,
  selectionFromBreakdown,
  statusLabel,
  toFilters,
  totalFreeSpace,
  shareLinks,
  unknownTokens,
  type FilterSelection,
} from '../lib/uploadPlan';
import './UploadTool.css';

const POLL_MS = 3000;
// Parts report live progress about once a second.
const RUN_POLL_MS = 1500;
const LIST_LIMIT = 50;
const STEPS = [
  { id: 'host', label: 'Host' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'performer', label: 'Performer' },
  { id: 'layout', label: 'Layout & encoding' },
  { id: 'plan', label: 'Plan' },
] as const;
type StepId = (typeof STEPS)[number]['id'];

const DEFAULT_ENCODE: EncodeOptions = {
  enabled: false,
  mode: 'fixed',
  encoder: 'libsvtav1',
  quality: 30,
  preset: null,
  audio: 'copy',
  container: 'mp4',
  metric: 'vmaf',
  min_vmaf: 95,
  min_xpsnr: 40,
  max_encoded_percent: 80,
  samples: null,
};

const PHASE_LABELS: Record<string, string> = {
  searching: 'Finding CRF',
  encoding: 'Encoding',
  verifying: 'Verifying',
  uploading: 'Uploading',
};

const HOST_LOGOS: Record<UploadProviderName, string> = {
  mega: megaLogo,
  gofile: gofileLogo,
};

function HostLogo({ provider, size = 16 }: { provider: UploadProviderName; size?: number }) {
  return (
    <img
      className="upload-host-logo"
      src={HOST_LOGOS[provider]}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
    />
  );
}

function duration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

/** What a running part is doing right now. */
function LiveFile({ live }: { live: UploadPartLive }) {
  const current = live.current;
  if (!current) return <div className="upload-live upload-muted">Between files…</div>;
  const left = duration(current.eta_seconds);
  const facts = [
    current.phase === 'uploading' && current.bytes_total
      ? `${formatBytes(current.bytes_done)} / ${formatBytes(current.bytes_total)}`
      : null,
    current.phase === 'uploading' && current.speed_bps ? `${formatBytes(current.speed_bps)}/s` : null,
    left ? `${left} left` : null,
  ].filter(Boolean);
  return (
    <div className="upload-live" aria-label={`Now: ${PHASE_LABELS[current.phase] ?? current.phase} ${current.name}`}>
      <div className="upload-live__head">
        <span className={`upload-phase is-${current.phase}`}>{PHASE_LABELS[current.phase] ?? current.phase}</span>
        <code className="upload-path" title={current.name}>{current.name}</code>
        <span className="upload-muted">file {current.index} of {current.count}</span>
      </div>
      {current.percent !== null ? (
        <ProgressBar value={Math.round(current.percent)} label={`${PHASE_LABELS[current.phase] ?? current.phase} ${current.name}`} />
      ) : (
        <div className="upload-bar is-indeterminate" aria-hidden="true"><span /></div>
      )}
      <div className="upload-muted">
        {current.percent !== null ? `${current.percent.toFixed(1)}%` : ''}
        {facts.length ? `${current.percent !== null ? ' · ' : ''}${facts.join(' · ')}` : ''}
      </div>
      {current.detail && current.phase !== 'uploading' ? <div className="upload-live__detail">{current.detail}</div> : null}
    </div>
  );
}

function bytes(value: number | null | undefined, unlimited = 'No limit'): string {
  return value === null || value === undefined ? unlimited : formatBytes(value);
}

function percent(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="upload-bar" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${value}%` }} />
    </div>
  );
}

/* ------------------------------------------------------------------ accounts */

function AccountsStep({
  provider,
  reference,
  accounts,
  chosen,
  setChosen,
  onChanged,
}: {
  provider: UploadProviderName;
  reference: UploadReference;
  accounts: UploadAccount[];
  chosen: number[];
  setChosen: (ids: number[]) => void;
  onChanged: () => Promise<void>;
}) {
  const info = reference.providers.find((item) => item.name === provider);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [label, setLabel] = useState('');
  const [capGb, setCapGb] = useState('');
  const [autoCount, setAutoCount] = useState(1);
  const [tempMail, setTempMail] = useState(reference.default_temp_mail);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<UploadAccountCredentials | null>(null);
  const mail = reference.temp_mail.find((item) => item.name === tempMail);

  const act = async (key: string, run: () => Promise<unknown>, fallback: string) => {
    setBusy(key);
    setError(null);
    try {
      await run();
      await onChanged();
    } catch (actError) {
      setError(requestErrorMessage(actError, fallback));
    } finally {
      setBusy(null);
    }
  };

  const add = () =>
    act(
      'add',
      async () => {
        const created = await addUploadAccount({
          provider,
          label: label || null,
          email: provider === 'mega' ? email : null,
          password: provider === 'mega' ? password : null,
          token: provider === 'gofile' ? token : null,
          cap_bytes: capGb ? Math.round(Number(capGb) * 1024 ** 3) : null,
        });
        setChosen([...chosen, created.id]);
        setEmail('');
        setPassword('');
        setToken('');
        setLabel('');
        setCapGb('');
      },
      'Could not add the account',
    );

  const usable = accounts.filter(accountUsable);
  const free = totalFreeSpace(accounts.filter((account) => chosen.includes(account.id) && accountUsable(account)));

  return (
    <div className="upload-step">
      <div className="upload-summary-row">
        <span>
          <strong>{usable.length}</strong> usable {info?.label} account{usable.length === 1 ? '' : 's'}
        </span>
        <span>
          Free on the chosen ones: <strong>{bytes(free, 'No limit')}</strong>
        </span>
      </div>

      {accounts.length > 0 ? (
        <table className="upload-table" aria-label="Upload accounts">
          <thead>
            <tr>
              <th aria-label="Use" />
              <th>Account</th>
              <th>Status</th>
              <th>Used</th>
              <th>Free</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => {
              const used = accountUsedPercent(account);
              return (
                <tr key={account.id} className={account.status === 'disabled' || account.status === 'full' ? 'is-muted' : ''}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Use account ${account.label ?? account.email ?? account.id}`}
                      disabled={!accountUsable(account)}
                      checked={chosen.includes(account.id)}
                      onChange={(event) =>
                        setChosen(event.target.checked ? [...chosen, account.id] : chosen.filter((id) => id !== account.id))
                      }
                    />
                  </td>
                  <td>
                    <div className="upload-account-name">{account.label ?? account.email ?? `#${account.id}`}</div>
                    <div className="upload-muted">
                      {account.email && account.label ? `${account.email} · ` : ''}
                      {account.origin === 'auto' ? `auto · ${account.temp_mail_provider ?? 'no mailbox'}` : 'own account'}
                    </div>
                  </td>
                  <td>
                    <span className={`upload-status is-${account.status}`}>{statusLabel(account.status)}</span>
                    {account.last_error ? <div className="upload-error-text">{account.last_error}</div> : null}
                  </td>
                  <td>
                    {used !== null ? <ProgressBar value={used} label={`Account ${account.id} used`} /> : null}
                    <span className="upload-muted">
                      {formatBytes(account.used_bytes)} / {bytes(account.cap_bytes ?? account.quota_bytes)}
                    </span>
                  </td>
                  <td>{bytes(account.free_bytes)}</td>
                  <td>
                    <div className="upload-row-actions">
                    <button type="button" disabled={busy !== null} onClick={() => void act(`sync-${account.id}`, () => syncUploadAccount(account.id), 'Sync failed')}>
                      {busy === `sync-${account.id}` ? 'Syncing…' : 'Sync'}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void act(
                          `cred-${account.id}`,
                          async () => setShown(await getUploadAccountCredentials(account.id)),
                          'Could not read the login',
                        )
                      }
                    >
                      Login
                    </button>
                    {account.status === 'disabled' ? (
                      <button type="button" disabled={busy !== null} onClick={() => void act(`en-${account.id}`, () => updateUploadAccount(account.id, { status: 'active' }), 'Update failed')}>
                        Enable
                      </button>
                    ) : (
                      <button type="button" disabled={busy !== null} onClick={() => void act(`dis-${account.id}`, () => updateUploadAccount(account.id, { status: 'disabled' }), 'Update failed')}>
                        Disable
                      </button>
                    )}
                    <button
                      type="button"
                      className="is-danger"
                      disabled={busy !== null}
                      onClick={() => {
                        if (window.confirm(`Remove ${account.label ?? account.email ?? 'this account'} from UltimaScraper? The account itself stays on ${info?.label}.`)) {
                          void act(`del-${account.id}`, () => deleteUploadAccount(account.id), 'Remove failed');
                        }
                      }}
                    >
                      Remove
                    </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="upload-muted">No {info?.label} accounts yet. Add your own, or create some below.</p>
      )}

      {shown ? (
        <div className="upload-credentials" role="region" aria-label="Account login">
          <strong>Login for account #{shown.id}</strong>
          {shown.email ? <div>Email: <code>{shown.email}</code></div> : null}
          {shown.password ? <div>Password: <code>{shown.password}</code></div> : null}
          {shown.token ? <div>Token: <code>{shown.token}</code></div> : null}
          {shown.temp_mail ? <div className="upload-muted">Mailbox ({shown.temp_mail_provider}): <code>{String(shown.temp_mail.address ?? '')}</code></div> : null}
          <button type="button" onClick={() => setShown(null)}>Hide</button>
        </div>
      ) : null}

      <div className="upload-columns">
        <section className="upload-card" aria-labelledby="upload-add-heading">
          <h4 id="upload-add-heading">Add your own account</h4>
          <label>
            Label
            <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Optional" />
          </label>
          {provider === 'mega' ? (
            <>
              <label>
                Email
                <input type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <label>
                Password
                <input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
              </label>
            </>
          ) : (
            <label>
              API token
              <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder="From your Gofile profile page" />
            </label>
          )}
          <label>
            Use at most (GB)
            <input type="number" min={0} step="0.1" value={capGb} onChange={(event) => setCapGb(event.target.value)} placeholder="Whole account" />
          </label>
          <button
            type="button"
            className="tools-btn tools-btn-primary"
            disabled={busy !== null || (provider === 'mega' ? !email || !password : !token)}
            onClick={() => void add()}
          >
            {busy === 'add' ? 'Checking…' : 'Add account'}
          </button>
        </section>

        {info?.supports_auto_accounts ? (
          <section className="upload-card" aria-labelledby="upload-auto-heading">
            <h4 id="upload-auto-heading">Create accounts automatically</h4>
            <p className="upload-muted">
              {info.requires_mailbox
                ? 'Each account is registered with a temporary mailbox, which receives and confirms the verification mail.'
                : 'Gofile hands out guest accounts with no mail needed.'}
            </p>
            {!info.available_here ? (
              <p className="upload-warning">This backend lacks the {info.label} tools (megatools or megacmd), so it cannot create {info.label} accounts.</p>
            ) : null}
            <label>
              How many
              <input type="number" min={1} max={20} value={autoCount} onChange={(event) => setAutoCount(Math.max(1, Math.min(20, Number(event.target.value) || 1)))} />
            </label>
            {info.requires_mailbox ? (
              <label>
                Temporary mail
                <select value={tempMail} onChange={(event) => setTempMail(event.target.value)}>
                  {reference.temp_mail.map((option) => (
                    <option key={option.name} value={option.name} disabled={!option.available}>
                      {option.label}
                      {option.private ? '' : ' (public inbox)'}
                      {option.available ? '' : ' — not set up'}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {info.requires_mailbox && mail && !mail.private ? (
              <p className="upload-warning">
                {mail.label} inboxes are public: anyone who guesses the address can read the verification mail and could reset the account&apos;s password.
              </p>
            ) : null}
            <button
              type="button"
              className="tools-btn tools-btn-primary"
              disabled={busy !== null || !info.available_here}
              onClick={() => void act('auto', () => createAutoAccounts(provider, autoCount, info.requires_mailbox ? tempMail : null), 'Could not create accounts')}
            >
              {busy === 'auto' ? 'Starting…' : `Create ${autoCount} account${autoCount === 1 ? '' : 's'}`}
            </button>
          </section>
        ) : null}
      </div>
      {error ? <p className="upload-error" role="alert">{error}</p> : null}
    </div>
  );
}

/* ----------------------------------------------------------------- performer */

function PerformerStep({
  site,
  setSite,
  performer,
  setPerformer,
  estimate,
  selection,
  setSelection,
  reference,
  loading,
}: {
  site: string;
  setSite: (site: string) => void;
  performer: { id: number; username: string } | null;
  setPerformer: (value: { id: number; username: string } | null) => void;
  estimate: UploadEstimate | null;
  selection: FilterSelection;
  setSelection: (value: FilterSelection) => void;
  reference: UploadReference;
  loading: boolean;
}) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<UserBrowserItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = search.trim();
    if (query.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const response = await browseUsers(site, query, false, true, 1, 15);
        if (!cancelled) setResults(response.users ?? []);
      } catch (searchError) {
        if (!cancelled) setError(requestErrorMessage(searchError, 'Search failed'));
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, site]);

  const totals = estimate ? selectedTotals(estimate.breakdown, selection) : null;

  const updateContentType = (
    contentType: string,
    updater: (current: { enabled: boolean; contentValues: string[]; mediaTypes: string[] }) => {
      enabled: boolean;
      contentValues: string[];
      mediaTypes: string[];
    },
  ) => {
    if (!estimate) return;
    const base =
      selection.byContentType ??
      selectionFromBreakdown(estimate.breakdown, {
        contentTypes: reference.content_types,
        contentValues: reference.content_values,
        mediaTypes: reference.media_types,
      }).byContentType!;
    const current = base[contentType] ?? { enabled: false, contentValues: [], mediaTypes: [] };
    const nextByType = { ...base, [contentType]: updater(current) };
    const enabledTypes = Object.entries(nextByType)
      .filter(([, rule]) => rule.enabled && rule.contentValues.length > 0 && rule.mediaTypes.length > 0)
      .map(([type]) => type);
    const contentValues = [
      ...new Set(enabledTypes.flatMap((type) => nextByType[type].contentValues)),
    ];
    const mediaTypes = [
      ...new Set(enabledTypes.flatMap((type) => nextByType[type].mediaTypes)),
    ];
    setSelection({
      contentTypes: enabledTypes,
      contentValues,
      mediaTypes,
      byContentType: nextByType,
    });
  };

  return (
    <div className="upload-step">
      <div className="upload-performer-row">
        <label>
          Site
          <select
            value={site}
            onChange={(event) => {
              setSite(event.target.value);
              setPerformer(null);
            }}
          >
            {SITES.map((option) => (
              <option key={option.key} value={option.key}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="upload-grow">
          Performer
          <input
            type="search"
            value={search}
            placeholder={performer ? performer.username : 'Search by username'}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>
      {searching ? <p className="upload-muted">Searching…</p> : null}
      {results.length > 0 ? (
        <ul className="upload-results" aria-label="Performers found">
          {results.map((user) => (
            <li key={user.id}>
              <button
                type="button"
                onClick={() => {
                  setPerformer({ id: user.id, username: user.username ?? String(user.id) });
                  setSearch('');
                  setResults([]);
                }}
              >
                <strong>{user.username ?? user.id}</strong>
                <span className="upload-muted">{user.media_count} media · {user.video_count} videos</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="upload-error" role="alert">{error}</p> : null}

      {performer ? (
        <p>
          Uploading <strong>{performer.username}</strong> from {siteLabel(site)}.
        </p>
      ) : null}
      {loading ? <p className="upload-muted">Reading what is downloaded…</p> : null}

      {estimate ? (
        <>
          <div className="upload-estimate-layout">
            <div className="upload-options-panel">
              <table className="upload-table upload-options-table" aria-label="Upload options">
                <thead>
                  <tr>
                    <th>Content</th>
                    <th>Paid / free</th>
                    <th>Media</th>
                  </tr>
                </thead>
                <tbody>
                  {reference.content_types.map((contentType) => {
                    const typeRows = estimate.breakdown.filter((row) => row.content_type === contentType);
                    const hasFiles = typeRows.length > 0;
                    const availableValues = reference.content_values.filter((value) =>
                      typeRows.some((row) => row.content_value === value),
                    );
                    const availableMedia = reference.media_types.filter((value) =>
                      typeRows.some((row) => row.media_type === value),
                    );
                    const rule = selection.byContentType?.[contentType] ?? {
                      enabled: hasFiles && selection.contentTypes.includes(contentType),
                      contentValues: availableValues.filter((value) => selection.contentValues.includes(value)),
                      mediaTypes: availableMedia.filter((value) => selection.mediaTypes.includes(value)),
                    };
                    const typeLabel = contentTypeLabel(contentType);
                    return (
                      <tr key={contentType} className={hasFiles && rule.enabled ? 'is-selected' : 'is-muted'}>
                        <td>
                          <label className="upload-inline-check">
                            <input
                              type="checkbox"
                              checked={hasFiles && rule.enabled}
                              disabled={!hasFiles}
                              onChange={(event) =>
                                updateContentType(contentType, (current) => ({
                                  ...current,
                                  enabled: event.target.checked,
                                  contentValues:
                                    event.target.checked && current.contentValues.length === 0
                                      ? availableValues
                                      : current.contentValues,
                                  mediaTypes:
                                    event.target.checked && current.mediaTypes.length === 0
                                      ? availableMedia
                                      : current.mediaTypes,
                                }))
                              }
                            />
                            <span>{typeLabel}</span>
                          </label>
                        </td>
                        <td>
                          {/* Both always show; one this performer has no files for is greyed out. */}
                          <div className="upload-inline-checks">
                            {reference.content_values.map((value) => {
                              const available = availableValues.includes(value);
                              return (
                                <label
                                  key={value}
                                  className={`upload-inline-check${available ? '' : ' is-empty'}`}
                                  title={available ? undefined : `${typeLabel}: nothing ${value.toLowerCase()} downloaded`}
                                >
                                  <input
                                    type="checkbox"
                                    aria-label={`${typeLabel} ${value}`}
                                    checked={available && rule.enabled && rule.contentValues.includes(value)}
                                    disabled={!available || !rule.enabled}
                                    onChange={(event) =>
                                      updateContentType(contentType, (current) => ({
                                        ...current,
                                        contentValues: event.target.checked
                                          ? [...current.contentValues, value]
                                          : current.contentValues.filter((item) => item !== value),
                                      }))
                                    }
                                  />
                                  <span>{value}</span>
                                </label>
                              );
                            })}
                          </div>
                        </td>
                        <td>
                          {hasFiles ? (
                            <div className="upload-inline-checks">
                              {availableMedia.map((media) => (
                                <label key={media} className="upload-inline-check">
                                  <input
                                    type="checkbox"
                                    aria-label={`${typeLabel} ${mediaTypeLabel(media)}`}
                                    checked={rule.enabled && rule.mediaTypes.includes(media)}
                                    disabled={!rule.enabled}
                                    onChange={(event) =>
                                      updateContentType(contentType, (current) => ({
                                        ...current,
                                        mediaTypes: event.target.checked
                                          ? [...current.mediaTypes, media]
                                          : current.mediaTypes.filter((item) => item !== media),
                                      }))
                                    }
                                  />
                                  <span>{mediaTypeLabel(media)}</span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <span className="upload-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="upload-report-panel">
              <table className="upload-table" aria-label="Downloaded media">
                <thead>
                  <tr>
                    <th>Content</th>
                    <th>Paid/free</th>
                    <th>Media</th>
                    <th>Files</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {groupByContentType(estimate.breakdown).flatMap((group) =>
                    group.rows.map((row, index) => (
                      <tr key={`${row.content_type}-${row.content_value}-${row.media_type}`} className={rowSelected(row, selection) ? 'is-selected' : 'is-muted'}>
                        <td>{index === 0 ? contentTypeLabel(group.contentType) : ''}</td>
                        <td>{row.content_value}</td>
                        <td>{mediaTypeLabel(row.media_type)}</td>
                        <td>{row.count.toLocaleString()}</td>
                        <td>
                          {formatBytes(row.bytes)}
                          {row.unknown_count ? <span className="upload-muted"> + {row.unknown_count} unsized</span> : null}
                        </td>
                      </tr>
                    )),
                  )}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={3}>Selected</th>
                    <th>{totals?.count.toLocaleString()} of {estimate.total.count.toLocaleString()}</th>
                    <th>
                      {formatBytes(totals?.bytes ?? 0)}
                      {totals?.unknown_count ? <span className="upload-muted"> + {totals.unknown_count} unsized</span> : null}
                    </th>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
          {estimate.total.count === 0 ? <p className="upload-warning">Nothing of this performer is downloaded yet.</p> : null}
        </>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------- layout */

interface MetadataChoice {
  enabled: boolean;
  sqlite: boolean;
}

function LayoutStep({
  reference,
  format,
  setFormat,
  encode,
  setEncode,
  backends,
  backendIds,
  setBackendIds,
  site,
  performer,
  meta,
  setMeta,
}: {
  meta: MetadataChoice;
  setMeta: (value: MetadataChoice) => void;
  reference: UploadReference;
  format: string;
  setFormat: (value: string) => void;
  encode: EncodeOptions;
  setEncode: (value: EncodeOptions) => void;
  backends: BackendMediaCapabilities[];
  backendIds: string[];
  setBackendIds: (ids: string[]) => void;
  site: string;
  performer: { id: number; username: string } | null;
}) {
  const unknown = unknownTokens(format, reference.directory_tokens);
  const preview = previewDirectory(format, {
    site,
    userId: performer?.id ?? 0,
    username: performer?.username ?? 'performer',
    contentType: 'Messages',
    contentValue: 'Paid',
    mediaType: 'videos',
    part: 1,
  });
  // Encoders any chosen backend (or any backend, with none chosen) can run.
  const pool = backendIds.length ? backends.filter((backend) => backendIds.includes(backend.backend_id)) : backends;
  const encoders = useMemo(() => {
    const seen = new Map<string, { name: string; hardware: boolean; codec: string; backends: string[] }>();
    for (const backend of pool) {
      for (const encoder of backend.encoders) {
        const entry = seen.get(encoder.name) ?? { name: encoder.name, hardware: encoder.hardware, codec: encoder.codec, backends: [] };
        entry.backends.push(backend.backend_id);
        seen.set(encoder.name, entry);
      }
    }
    return [...seen.values()].sort((a, b) => a.codec.localeCompare(b.codec) || Number(b.hardware) - Number(a.hardware) || a.name.localeCompare(b.name));
  }, [pool]);
  const mode = encode.mode ?? 'fixed';
  // Scores some chosen backend can run a CRF search with.
  const searchMetrics = [...new Set(pool.flatMap((backend) => (backend.ab_av1 ? backend.quality_metrics ?? [] : [])))];

  return (
    <div className="upload-step">
      <section className="upload-card" aria-labelledby="upload-layout-heading">
        <h4 id="upload-layout-heading">Folder layout on the host</h4>
        <label>
          Directory format
          <input value={format} onChange={(event) => setFormat(event.target.value)} spellCheck={false} />
        </label>
        <div className="upload-tokens" aria-label="Tokens">
          {reference.directory_tokens.map((token) => (
            <button key={token} type="button" onClick={() => setFormat(`${format.replace(/\/$/, '')}/{${token}}`)}>
              {`{${token}}`}
            </button>
          ))}
          <button type="button" onClick={() => setFormat(reference.default_directory_format || DEFAULT_DIRECTORY_FORMAT)}>Reset</button>
        </div>
        {unknown.length ? (
          <p className="upload-error" role="alert">Unknown tokens: {unknown.map((token) => `{${token}}`).join(', ')}</p>
        ) : (
          <p className="upload-muted">
            Example: <code>{preview}/file.mp4</code>. Files keep their names. <code>{'{part}'}</code> is the part number.
          </p>
        )}
      </section>

      <section className="upload-card" aria-labelledby="upload-metadata-heading">
        <h4 id="upload-metadata-heading">Metadata</h4>
        <label className="upload-inline">
          <input type="checkbox" checked={meta.enabled} onChange={(event) => setMeta({ ...meta, enabled: event.target.checked })} />
          Include metadata (<code>metadata.json</code>)
        </label>
        <label className={`upload-inline${meta.enabled ? '' : ' is-disabled'}`}>
          <input
            type="checkbox"
            checked={meta.enabled && meta.sqlite}
            disabled={!meta.enabled}
            onChange={(event) => setMeta({ ...meta, sqlite: event.target.checked })}
          />
          Also as SQLite (<code>metadata.db</code>)
        </label>
        <p className="upload-muted">
          The posts, messages and stories of the uploaded media (prices, dates, post text; message text is left out), and each
          file&apos;s part, path and original name. It goes into part 1&apos;s folder once every part has finished.
        </p>
      </section>

      <section className="upload-card" aria-labelledby="upload-backends-heading">
        <h4 id="upload-backends-heading">Backends that upload</h4>
        <p className="upload-muted">Parts are spread over the ticked backends; with none ticked, any backend with the files takes them.</p>
        {backends.length === 0 ? <p className="upload-muted">No backend has reported its encoders yet.</p> : null}
        <ul className="upload-backends">
          {backends.map((backend) => (
            <li key={backend.backend_id}>
              <label>
                <input
                  type="checkbox"
                  checked={backendIds.includes(backend.backend_id)}
                  onChange={(event) =>
                    setBackendIds(event.target.checked ? [...backendIds, backend.backend_id] : backendIds.filter((id) => id !== backend.backend_id))
                  }
                />
                <strong>{backend.backend_id}</strong>
                <span className="upload-muted">
                  {backend.encoders.length} encoder{backend.encoders.length === 1 ? '' : 's'}{backend.megatools ? ' · mega CLI' : ''}
                  {backend.ab_av1 ? ` · ab-av1 ${backend.ab_av1}${backend.quality_metrics?.length ? ` (${backend.quality_metrics.map((m) => m.toUpperCase()).join(', ')})` : ''}` : ''}
                </span>
              </label>
              {backend.gpus.map((gpu) => (
                <div key={`${backend.backend_id}-${gpu.index}`} className="upload-gpu">
                  <span>{gpu.name}</span>
                  <span>GPU {gpu.utilization_percent ?? '–'}%</span>
                  <span>Encoder {gpu.encoder_percent ?? '–'}%</span>
                  {gpu.memory_total_bytes ? (
                    <span>
                      VRAM {formatBytes(gpu.memory_used_bytes ?? 0)} / {formatBytes(gpu.memory_total_bytes)}
                    </span>
                  ) : null}
                  {gpu.encode_sessions !== null ? <span>{gpu.encode_sessions} encoding now</span> : null}
                </div>
              ))}
            </li>
          ))}
        </ul>
      </section>

      <section className="upload-card" aria-labelledby="upload-encode-heading">
        <h4 id="upload-encode-heading">Re-encode videos</h4>
        <label className="upload-inline">
          <input type="checkbox" checked={encode.enabled} onChange={(event) => setEncode({ ...encode, enabled: event.target.checked })} />
          Re-encode videos before uploading (kept only when smaller)
        </label>
        {encode.enabled ? (
          <div className="upload-modes" role="radiogroup" aria-label="How to pick the quality">
            <label className="upload-inline">
              <input type="radio" name="upload-encode-mode" checked={mode === 'fixed'} onChange={() => setEncode({ ...encode, mode: 'fixed' })} />
              Same quality for every video
            </label>
            <label className="upload-inline">
              <input
                type="radio"
                name="upload-encode-mode"
                checked={mode === 'crf_search'}
                disabled={searchMetrics.length === 0}
                onChange={() =>
                  setEncode({ ...encode, mode: 'crf_search', metric: searchMetrics.includes(encode.metric ?? 'vmaf') ? encode.metric ?? 'vmaf' : searchMetrics[0] })
                }
              />
              Find the best CRF per video (ab-av1)
            </label>
            {searchMetrics.length === 0 ? (
              <span className="upload-muted">No chosen backend has ab-av1 with VMAF or XPSNR.</span>
            ) : null}
          </div>
        ) : null}
        {encode.enabled && mode === 'crf_search' ? (
          <p className="upload-muted">
            Each video gets a CRF search over short sample encodes: the highest CRF whose samples still score at least the target, within the
            size limit. Videos no CRF satisfies, and ones already in AV1, go up as they are.
          </p>
        ) : null}
        {encode.enabled ? (
          <div className="upload-encode-grid">
            <label>
              Encoder
              <select value={encode.encoder} onChange={(event) => setEncode({ ...encode, encoder: event.target.value, preset: null })}>
                {encoders.map((encoder) => (
                  <option key={encoder.name} value={encoder.name}>
                    {encoder.name} · {encoder.codec.toUpperCase()} · {encoder.hardware ? 'GPU' : 'CPU'}
                    {pool.length > 1 ? ` (${encoder.backends.length}/${pool.length} backends)` : ''}
                  </option>
                ))}
              </select>
            </label>
            {mode === 'crf_search' ? (
              <>
                <label>
                  Score by
                  <select value={encode.metric ?? 'vmaf'} onChange={(event) => setEncode({ ...encode, metric: event.target.value as QualityMetric })}>
                    {searchMetrics.map((metric) => (
                      <option key={metric} value={metric}>{metric.toUpperCase()}</option>
                    ))}
                  </select>
                </label>
                {(encode.metric ?? 'vmaf') === 'vmaf' ? (
                  <label>
                    Minimum VMAF
                    <input type="number" min={0} max={100} step="0.5" value={encode.min_vmaf ?? 95} onChange={(event) => setEncode({ ...encode, min_vmaf: Number(event.target.value) })} />
                  </label>
                ) : (
                  <label>
                    Minimum XPSNR
                    <input type="number" min={0} max={100} step="0.5" value={encode.min_xpsnr ?? 40} onChange={(event) => setEncode({ ...encode, min_xpsnr: Number(event.target.value) })} />
                  </label>
                )}
                <label>
                  Max size (% of original)
                  <input type="number" min={1} max={100} value={encode.max_encoded_percent ?? 80} onChange={(event) => setEncode({ ...encode, max_encoded_percent: Number(event.target.value) })} />
                </label>
                <label>
                  Samples
                  <input type="number" min={1} max={50} value={encode.samples ?? ''} placeholder="ab-av1 decides" onChange={(event) => setEncode({ ...encode, samples: event.target.value ? Number(event.target.value) : null })} />
                </label>
              </>
            ) : (
              <label>
                Quality (lower is better)
                <input type="number" min={0} max={63} value={encode.quality} onChange={(event) => setEncode({ ...encode, quality: Number(event.target.value) })} />
              </label>
            )}
            <label>
              Preset
              <input value={encode.preset ?? ''} placeholder="Encoder default" onChange={(event) => setEncode({ ...encode, preset: event.target.value || null })} />
            </label>
            <label>
              Container
              <select value={encode.container ?? 'mp4'} onChange={(event) => setEncode({ ...encode, container: event.target.value as 'mp4' | 'mkv' })}>
                <option value="mp4">MP4</option>
                <option value="mkv">MKV</option>
              </select>
            </label>
            <label>
              Audio
              <select value={encode.audio ?? 'copy'} onChange={(event) => setEncode({ ...encode, audio: event.target.value })}>
                <option value="copy">Keep as is</option>
                <option value="aac">AAC</option>
                <option value="libopus">Opus</option>
              </select>
            </label>
          </div>
        ) : null}
        {encode.enabled && !encoders.some((encoder) => encoder.name === encode.encoder) ? (
          <p className="upload-warning">No chosen backend reports {encode.encoder}; pick another encoder.</p>
        ) : null}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------------- plan */

function PlanStep({ plan, accounts }: { plan: UploadPlan | null; accounts: UploadAccount[] }) {
  if (!plan) return <p className="upload-muted">Planning…</p>;
  const names = new Map(accounts.map((account) => [account.id, account.label ?? account.email ?? `#${account.id}`]));
  return (
    <div className="upload-step">
      <div className="upload-summary-row">
        <span><strong>{plan.planned_files.toLocaleString()}</strong> files · <strong>{formatBytes(plan.planned_bytes)}</strong> to upload</span>
        <span><strong>{plan.parts.length}</strong> part{plan.parts.length === 1 ? '' : 's'}</span>
        {plan.encode_files ? <span>{plan.encode_files} videos re-encoded (from {formatBytes(plan.source_bytes)})</span> : null}
      </div>
      <table className="upload-table" aria-label="Planned parts">
        <thead>
          <tr>
            <th>Part</th>
            <th>Account</th>
            <th>Files</th>
            <th>Size</th>
            <th>Room</th>
            <th>Example path</th>
          </tr>
        </thead>
        <tbody>
          {plan.parts.map((part) => (
            <tr key={part.part_number}>
              <td>Part {part.part_number}</td>
              <td>{part.account_id === null ? <em>{part.account_label} (created on start)</em> : names.get(part.account_id) ?? part.account_label}</td>
              <td>{part.file_count.toLocaleString()}</td>
              <td>{formatBytes(part.planned_bytes)}</td>
              <td>{bytes(part.capacity_bytes)}</td>
              <td><code className="upload-path">{part.sample_path}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      {plan.auto_accounts_needed ? (
        <p className="upload-muted">{plan.auto_accounts_needed} new account{plan.auto_accounts_needed === 1 ? '' : 's'} will be created as their parts start.</p>
      ) : null}
      {plan.unplaceable_count ? (
        <p className="upload-warning">
          {plan.unplaceable_count} file{plan.unplaceable_count === 1 ? '' : 's'} ({formatBytes(plan.shortfall_bytes)}) do not fit: add accounts or allow automatic
          ones, or leave them out.
        </p>
      ) : null}
      {plan.missing_files ? (
        <p className="upload-warning">{plan.missing_files} selected file{plan.missing_files === 1 ? ' is' : 's are'} marked downloaded but not on disk and will be skipped.</p>
      ) : null}
    </div>
  );
}

/* ----------------------------------------------------------------------- run */

/** Confirm, then ask the backend to delete the upload from its host and here. */
function confirmDelete(upload: UploadView): boolean {
  const host = upload.provider === 'mega' ? 'Mega' : 'Gofile';
  const parts = upload.parts.filter((part) => part.status !== 'spilled').length;
  return window.confirm(
    `Delete ${upload.username}'s upload? This deletes the files of its ${parts} part${parts === 1 ? '' : 's'} from ${host}, ` +
      'then the upload here. A running upload is stopped first. This cannot be undone.',
  );
}

function CopyButton({ text, label, ariaLabel }: { text: string; label: string; ariaLabel: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="upload-copy"
      aria-label={ariaLabel}
      onClick={() => {
        copyText(text).then(() => setState('copied'), () => setState('failed'));
      }}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </button>
  );
}

function UploadProgress({
  upload,
  accounts,
  onDelete,
  onResume,
  resuming,
  onLink,
  linking,
}: {
  upload: UploadView;
  accounts: UploadAccount[];
  onDelete: (upload: UploadView) => void;
  onResume: (upload: UploadView) => void;
  resuming: boolean;
  onLink: (upload: UploadView) => void;
  linking: boolean;
}) {
  const names = new Map(accounts.map((account) => [account.id, account]));
  // Parts that did not finish; the backend decides which of them really stopped.
  const unfinished = upload.parts.some((part) => ['pending', 'cancelled', 'failed'].includes(part.status));
  const canResume = unfinished && upload.status !== 'deleting' && upload.status !== 'delete_failed';
  // Finished parts whose link could not be made when they ended.
  const missingLinks = upload.parts.some(
    (part) => ['completed', 'completed_with_errors'].includes(part.status) && !part.share_link && part.remote_root,
  );
  // An upload that asked for metadata and finished without it.
  const firstPart = upload.parts.reduce<UploadView['parts'][number] | null>(
    (first, part) => (part.status !== 'spilled' && (!first || part.part_number < first.part_number) ? part : first),
    null,
  );
  const wantsMetadata = Boolean((upload.options as { metadata?: { enabled?: boolean } } | null)?.metadata?.enabled);
  const missingMetadata =
    wantsMetadata && ['completed', 'completed_with_errors'].includes(upload.status) && !firstPart?.metadata_files?.length;
  const canLink = (missingLinks || missingMetadata) && upload.status !== 'deleting' && upload.status !== 'delete_failed';
  return (
    <div className="upload-run">
      {upload.status === 'deleting' ? (
        <p className="upload-warning" role="status">Deleting this upload's files from {upload.provider === 'mega' ? 'Mega' : 'Gofile'}…</p>
      ) : null}
      {upload.status === 'delete_failed' && upload.error ? (
        <p className="upload-error" role="alert">Delete failed: {upload.error}. Delete again to retry.</p>
      ) : null}
      <div className="upload-summary-row">
        <span className="upload-host-inline">
          <strong>{upload.username}</strong> → <HostLogo provider={upload.provider} size={16} /> {upload.provider === 'mega' ? 'Mega' : 'Gofile'}
        </span>
        <span className={`upload-status is-${upload.status}`}>{statusLabel(upload.status)}</span>
        <span>{formatBytes(upload.uploaded_bytes)} / {formatBytes(upload.planned_bytes)}</span>
        {canResume ? (
          <button type="button" className="upload-resume" disabled={resuming} onClick={() => onResume(upload)}>
            {resuming ? 'Resuming…' : 'Resume stopped parts'}
          </button>
        ) : null}
        {canLink ? (
          <button type="button" className="upload-resume" disabled={linking} onClick={() => onLink(upload)}>
            {linking ? 'Finishing…' : missingLinks && missingMetadata ? 'Finish links & metadata' : missingLinks ? 'Create missing links' : 'Upload metadata'}
          </button>
        ) : null}
        <button type="button" className="upload-delete" disabled={upload.status === 'deleting'} onClick={() => onDelete(upload)}>
          {upload.status === 'deleting' ? 'Deleting…' : 'Delete upload'}
        </button>
      </div>
      <ProgressBar value={percent(upload.uploaded_bytes, upload.planned_bytes)} label="Upload progress" />
      <table className="upload-table" aria-label="Parts">
        <thead>
          <tr>
            <th>Part</th>
            <th>Account</th>
            <th>Status</th>
            <th>Progress</th>
            <th>Link</th>
          </tr>
        </thead>
        <tbody>
          {upload.parts.map((part) => {
            const account = part.account_id !== null ? names.get(part.account_id) : undefined;
            return (
              <tr key={part.id} className={part.status === 'spilled' ? 'is-muted' : ''}>
                <td>Part {part.part_number}</td>
                <td>
                  {account ? account.label ?? account.email ?? `#${account.id}` : part.account_id === null ? 'Being created' : `#${part.account_id}`}
                  {part.backend_id ? <div className="upload-muted">on {part.backend_id}</div> : null}
                </td>
                <td>
                  <span className={`upload-status is-${part.status}`}>{statusLabel(part.status)}</span>
                  {part.error ? <div className="upload-error-text">{part.error}</div> : null}
                  {part.files.failed ? <div className="upload-error-text">{part.files.failed} failed</div> : null}
                </td>
                <td>
                  <ProgressBar value={percent(part.uploaded_bytes, part.planned_bytes)} label={`Part ${part.part_number} progress`} />
                  <span className="upload-muted">
                    {(part.files.done ?? 0).toLocaleString()} / {part.file_count.toLocaleString()} files · {formatBytes(part.uploaded_bytes)}
                  </span>
                  {part.status === 'running' && part.live ? <LiveFile live={part.live} /> : null}
                  {part.metadata_files?.length ? (
                    <span className="upload-muted upload-metadata-files">
                      + {part.metadata_files.map((name) => <code key={name}>{name}</code>)}
                    </span>
                  ) : null}
                </td>
                <td>
                  {part.share_link ? (
                    <span className="upload-link-actions">
                      <a href={part.share_link} target="_blank" rel="noreferrer noopener">Open</a>
                      <CopyButton text={part.share_link} label="Copy link" ariaLabel={`Copy part ${part.part_number}'s link`} />
                    </span>
                  ) : isTerminalStatus(part.status) && part.status !== 'spilled' ? (
                    <span className="upload-muted">No link</span>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {upload.job_id ? (
        <p className="upload-muted">
          Runs as job <code>{upload.job_id}</code>; pause or cancel it from Jobs.
        </p>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------------- tool */

export function UploadTool() {
  const [reference, setReference] = useState<UploadReference | null>(null);
  const [backends, setBackends] = useState<BackendMediaCapabilities[]>([]);
  // The list of uploads first; the wizard for a new one; one upload's progress.
  const [view, setView] = useState<'list' | 'new' | 'upload'>('list');
  const [step, setStep] = useState<StepId>('host');
  const [provider, setProvider] = useState<UploadProviderName>('mega');
  const [accounts, setAccounts] = useState<UploadAccount[]>([]);
  const [chosenAccounts, setChosenAccounts] = useState<number[]>([]);
  const [allowAuto, setAllowAuto] = useState(false);
  const [site, setSite] = useState<string>(SITES[0].key);
  const [performer, setPerformer] = useState<{ id: number; username: string } | null>(null);
  const [estimate, setEstimate] = useState<UploadEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [selection, setSelection] = useState<FilterSelection>({ contentTypes: [], contentValues: [], mediaTypes: [] });
  const [format, setFormat] = useState(DEFAULT_DIRECTORY_FORMAT);
  const [encode, setEncode] = useState<EncodeOptions>(DEFAULT_ENCODE);
  const [meta, setMeta] = useState<MetadataChoice>({ enabled: true, sqlite: false });
  const [backendIds, setBackendIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<UploadPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [upload, setUpload] = useState<UploadView | null>(null);
  const [history, setHistory] = useState<UploadView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const knownAccounts = useRef<Set<number>>(new Set());

  useEffect(() => {
    void (async () => {
      try {
        const [nextReference, nextBackends, nextHistory] = await Promise.all([
          getUploadReference(),
          getUploadEncoders().catch(() => []),
          listUploads({ limit: LIST_LIMIT }).catch(() => ({ total: 0, items: [] })),
        ]);
        setReference(nextReference);
        setFormat(nextReference.default_directory_format || DEFAULT_DIRECTORY_FORMAT);
        setBackends(nextBackends);
        setHistory(nextHistory.items);
      } catch (loadError) {
        setError(requestErrorMessage(loadError, 'Could not load the upload tool'));
      }
    })();
  }, []);

  const refreshAccounts = useCallback(async () => {
    const next = await listUploadAccounts(provider);
    setAccounts(next);
    // New usable accounts are ticked once; the user's unticks stick.
    const fresh = next.filter((account) => !knownAccounts.current.has(account.id) && accountUsable(account));
    next.forEach((account) => {
      if (account.status !== 'creating') knownAccounts.current.add(account.id);
    });
    if (fresh.length) setChosenAccounts((current) => [...new Set([...current, ...fresh.map((account) => account.id)])]);
  }, [provider]);

  useEffect(() => {
    knownAccounts.current = new Set();
    setChosenAccounts([]);
    void refreshAccounts().catch((loadError) => setError(requestErrorMessage(loadError, 'Could not load accounts')));
  }, [refreshAccounts]);

  // Accounts being created: poll until each is active or failed.
  const creating = accounts.some((account) => account.status === 'creating');
  useEffect(() => {
    if (!creating) return;
    const timer = window.setInterval(() => void refreshAccounts().catch(() => undefined), POLL_MS);
    return () => window.clearInterval(timer);
  }, [creating, refreshAccounts]);

  useEffect(() => {
    if (!performer) {
      setEstimate(null);
      return;
    }
    let cancelled = false;
    setEstimating(true);
    setError(null);
    estimateUpload(site, performer.id, {})
      .then((next) => {
        if (cancelled) return;
        setEstimate(next);
        setSelection(
          selectionFromBreakdown(next.breakdown, {
            contentTypes: reference?.content_types ?? [...new Set(next.breakdown.map((row) => row.content_type))],
            contentValues: reference?.content_values ?? [...new Set(next.breakdown.map((row) => row.content_value))],
            mediaTypes: reference?.media_types ?? [...new Set(next.breakdown.map((row) => row.media_type))],
          }),
        );
      })
      .catch((estimateError) => !cancelled && setError(requestErrorMessage(estimateError, 'Could not size the performer')))
      .finally(() => !cancelled && setEstimating(false));
    return () => {
      cancelled = true;
    };
  }, [performer, reference, site]);

  const request = useMemo<UploadPlanRequest | null>(() => {
    if (!performer || !reference) return null;
    return {
      site,
      user_id: performer.id,
      provider,
      filters: toFilters(selection, {
        contentTypes: reference.content_types,
        contentValues: reference.content_values,
        mediaTypes: reference.media_types,
      }),
      directory_format: format,
      encode: encode.enabled ? encode : null,
      account_ids: chosenAccounts,
      allow_auto_accounts: allowAuto,
      temp_mail: reference.default_temp_mail,
      backend_ids: backendIds.length ? backendIds : null,
      metadata: meta.enabled,
      metadata_sqlite: meta.enabled && meta.sqlite,
    };
  }, [performer, reference, site, provider, selection, format, encode, chosenAccounts, allowAuto, backendIds, meta]);

  const runPlan = useCallback(async () => {
    if (!request) return;
    setPlanning(true);
    setPlan(null);
    setError(null);
    try {
      setPlan(await planUpload(request));
    } catch (planError) {
      setError(requestErrorMessage(planError, 'Planning failed'));
    } finally {
      setPlanning(false);
    }
  }, [request]);

  useEffect(() => {
    if (step === 'plan') void runPlan();
  }, [step, runPlan]);

  // Follow the running upload.
  const uploadId = upload?.id;
  const uploadDone = upload ? isTerminalStatus(upload.status) : true;
  useEffect(() => {
    if (uploadId === undefined || uploadDone) return;
    const timer = window.setInterval(() => {
      void getUpload(uploadId)
        .then(setUpload)
        .catch((pollError: unknown) => {
          // A deleted upload is gone: back to the start.
          if ((pollError as { response?: { status?: number } }).response?.status === 404) {
            setUpload((current) => {
              if (current?.id === uploadId) setNotice(`Deleted ${current.username}'s upload.`);
              return null;
            });
            setView('list');
            void listUploads({ limit: LIST_LIMIT }).then((next) => setHistory(next.items)).catch(() => undefined);
          }
        });
    }, RUN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [uploadId, uploadDone]);

  // The list follows uploads that are running or being deleted.
  const historyBusy = view === 'list' && history.some((item) => !isTerminalStatus(item.status));
  useEffect(() => {
    if (!historyBusy) return;
    const timer = window.setInterval(() => {
      void listUploads({ limit: LIST_LIMIT }).then((next) => setHistory(next.items)).catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [historyBusy]);

  const [resuming, setResuming] = useState(false);
  const resume = async (target: UploadView) => {
    setResuming(true);
    setError(null);
    setNotice(null);
    try {
      const result = await resumeUpload(target.id);
      setNotice(
        result.parts
          ? `Resumed ${result.parts} part${result.parts === 1 ? '' : 's'}.`
          : 'Nothing to resume: the unfinished parts are still running.',
      );
      setUpload(await getUpload(target.id));
    } catch (resumeError) {
      setError(requestErrorMessage(resumeError, 'Could not resume the upload'));
    } finally {
      setResuming(false);
    }
  };

  const [linking, setLinking] = useState(false);
  const createLinks = async (target: UploadView) => {
    setLinking(true);
    setError(null);
    setNotice(null);
    try {
      const result = await linkUploadParts(target.id);
      const made = result.linked.length;
      const failed = result.failed.map((item) => `part ${item.part}: ${item.error ?? 'unknown error'}`);
      const done: string[] = [];
      const problems: string[] = [];
      if (made) done.push(`Created ${made} link${made === 1 ? '' : 's'}`);
      if (failed.length) problems.push(`no link for ${failed.join('; ')}`);
      if (result.metadata === 'uploaded') done.push('uploaded the metadata');
      else if (result.metadata) problems.push(`metadata ${result.metadata}`);
      const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
      if (problems.length) {
        setError(sentence([...done, ...problems].join('; ')));
      } else {
        setNotice(done.length ? `${sentence(done.join(' and '))}.` : 'Nothing was missing.');
      }
      setUpload(await getUpload(target.id));
    } catch (linkError) {
      setError(requestErrorMessage(linkError, 'Could not create the links'));
    } finally {
      setLinking(false);
    }
  };

  const removeUpload = async (target: UploadView) => {
    if (!confirmDelete(target)) return;
    setError(null);
    setNotice(null);
    try {
      await deleteUpload(target.id);
      const deleting = { ...target, status: 'deleting' as const, error: null };
      setHistory((current) => current.map((item) => (item.id === target.id ? deleting : item)));
      setUpload((current) => (current?.id === target.id ? deleting : current));
    } catch (deleteError) {
      setError(requestErrorMessage(deleteError, 'Could not delete the upload'));
    }
  };

  const start = async () => {
    if (!request) return;
    setStarting(true);
    setError(null);
    try {
      const created = await startUpload(request);
      setUpload(await getUpload(created.id));
      setView('upload');
      setHistory((await listUploads({ limit: LIST_LIMIT })).items);
    } catch (startError) {
      setError(requestErrorMessage(startError, 'Could not start the upload'));
    } finally {
      setStarting(false);
    }
  };

  if (!reference) {
    return <div className="upload-tool">{error ? <p className="upload-error" role="alert">{error}</p> : <p className="upload-muted">Loading…</p>}</div>;
  }

  const index = STEPS.findIndex((item) => item.id === step);
  const usableChosen = accounts.filter((account) => chosenAccounts.includes(account.id) && accountUsable(account));
  const totals = estimate ? selectedTotals(estimate.breakdown, selection) : null;
  const canNext: Record<StepId, boolean> = {
    host: true,
    accounts: usableChosen.length > 0 || allowAuto,
    performer: Boolean(estimate && totals && totals.count > 0),
    layout: unknownTokens(format, reference.directory_tokens).length === 0 && !(encode.enabled && !encode.encoder),
    plan: Boolean(plan && plan.parts.length > 0),
  };
  const providerInfo = reference.providers.find((item) => item.name === provider);

  const openUpload = (item: UploadView) => {
    setNotice(null);
    setError(null);
    setUpload(item);
    setView('upload');
  };
  const newUpload = () => {
    setNotice(null);
    setError(null);
    setUpload(null);
    setPlan(null);
    setStep('host');
    setView('new');
  };
  const backToList = () => {
    setUpload(null);
    setError(null);
    setView('list');
    void listUploads({ limit: LIST_LIMIT }).then((next) => setHistory(next.items)).catch(() => undefined);
  };

  if (view === 'list') {
    return (
      <div className="upload-tool">
        <div className="upload-list-head">
          <div>
            <h4>Uploads</h4>
            <span className="upload-muted">
              {history.length ? `${history.length} upload${history.length === 1 ? '' : 's'}` : 'Performers uploaded to Mega or Gofile show here.'}
            </span>
          </div>
          <button type="button" className="tools-btn tools-btn-primary" onClick={newUpload}>New upload</button>
        </div>
        {notice ? <p className="upload-notice" role="status">{notice}</p> : null}
        {error ? <p className="upload-error" role="alert">{error}</p> : null}
        {history.length ? (
          <ul className="upload-history" aria-label="Uploads">
            {history.map((item) => (
              <li key={item.id} className="upload-history__item">
                <button type="button" className="upload-history__open" onClick={() => openUpload(item)}>
                  <span className="upload-history__title upload-host-inline">
                    <strong>{item.username}</strong> · {siteLabel(item.site)} → <HostLogo provider={item.provider} size={15} /> {item.provider === 'mega' ? 'Mega' : 'Gofile'}
                  </span>
                  <span className={`upload-status is-${item.status}`}>{statusLabel(item.status)}</span>
                  <span className="upload-muted">
                    {item.parts.filter((p) => p.status !== 'spilled').length} parts · {formatBytes(item.uploaded_bytes)} / {formatBytes(item.planned_bytes)}
                    {item.created_at ? ` · ${new Date(item.created_at).toLocaleDateString()}` : ''}
                  </span>
                  {!isTerminalStatus(item.status) && item.status !== 'deleting' ? (
                    <ProgressBar value={percent(item.uploaded_bytes, item.planned_bytes)} label={`${item.username} upload progress`} />
                  ) : null}
                </button>
                {shareLinks(item) ? (
                  <CopyButton text={shareLinks(item)} label="Copy links" ariaLabel={`Copy ${item.username}'s links`} />
                ) : null}
                <button
                  type="button"
                  className="upload-delete"
                  aria-label={`Delete ${item.username}'s upload`}
                  title="Delete from the host and from this list"
                  disabled={item.status === 'deleting'}
                  onClick={() => void removeUpload(item)}
                >
                  {item.status === 'deleting' ? 'Deleting…' : 'Delete'}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="upload-empty">No uploads yet.</p>
        )}
      </div>
    );
  }

  if (view === 'upload' && upload) {
    return (
      <div className="upload-tool">
        <div>
          <button type="button" className="upload-back" onClick={backToList}>← All uploads</button>
        </div>
        {notice ? <p className="upload-notice" role="status">{notice}</p> : null}
        {error ? <p className="upload-error" role="alert">{error}</p> : null}
        <UploadProgress
          upload={upload}
          accounts={accounts}
          onDelete={(target) => void removeUpload(target)}
          onResume={(target) => void resume(target)}
          resuming={resuming}
          onLink={(target) => void createLinks(target)}
          linking={linking}
        />
      </div>
    );
  }

  return (
    <div className="upload-tool">
      <ol className="upload-steps" aria-label="Steps">
        {STEPS.map((item, position) => (
          <li key={item.id} className={position === index ? 'is-current' : position < index ? 'is-done' : ''} aria-current={position === index ? 'step' : undefined}>
            <span>{position + 1}</span>
            {item.label}
          </li>
        ))}
      </ol>

      {step === 'host' ? (
        <div className="upload-step">
          <div className="upload-providers" role="radiogroup" aria-label="Upload to">
            {reference.providers.map((option) => (
              <button
                key={option.name}
                type="button"
                role="radio"
                aria-checked={provider === option.name}
                className={`upload-provider${provider === option.name ? ' is-active' : ''}`}
                onClick={() => setProvider(option.name)}
              >
                <span className="upload-provider-head">
                  <HostLogo provider={option.name} size={28} />
                  <strong>{option.label}</strong>
                </span>
                <span>{option.default_quota ? `${formatBytes(option.default_quota)} per free account` : 'No fixed storage limit'}</span>
                <span>{option.supports_folder_links ? 'Share link per part' : 'Sign in to view each part'}</span>
                {!option.available_here ? <span className="upload-warning">Tools missing on this backend</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {step === 'accounts' ? (
        <>
          <AccountsStep provider={provider} reference={reference} accounts={accounts} chosen={chosenAccounts} setChosen={setChosenAccounts} onChanged={refreshAccounts} />
          {providerInfo?.supports_auto_accounts ? (
            <label className="upload-inline">
              <input type="checkbox" checked={allowAuto} onChange={(event) => setAllowAuto(event.target.checked)} />
              If the chosen accounts run out of space, create more automatically
            </label>
          ) : null}
        </>
      ) : null}

      {step === 'performer' ? (
        <PerformerStep
          site={site}
          setSite={setSite}
          performer={performer}
          setPerformer={setPerformer}
          estimate={estimate}
          selection={selection}
          setSelection={setSelection}
          reference={reference}
          loading={estimating}
        />
      ) : null}

      {step === 'layout' ? (
        <LayoutStep
          reference={reference}
          format={format}
          setFormat={setFormat}
          encode={encode}
          setEncode={setEncode}
          backends={backends}
          backendIds={backendIds}
          setBackendIds={setBackendIds}
          site={site}
          performer={performer}
          meta={meta}
          setMeta={setMeta}
        />
      ) : null}

      {step === 'plan' ? <PlanStep plan={planning ? null : plan} accounts={accounts} /> : null}

      {error ? <p className="upload-error" role="alert">{error}</p> : null}

      <div className="upload-footer">
        {index === 0 ? (
          <button type="button" onClick={backToList}>Cancel</button>
        ) : (
          <button type="button" onClick={() => setStep(STEPS[index - 1].id)}>Back</button>
        )}
        {step === 'plan' ? (
          <>
            <button type="button" disabled={planning} onClick={() => void runPlan()}>Re-plan</button>
            <button type="button" className="tools-btn tools-btn-primary" disabled={!canNext.plan || starting} onClick={() => void start()}>
              {starting ? 'Starting…' : `Start upload (${plan?.parts.length ?? 0} part${plan?.parts.length === 1 ? '' : 's'})`}
            </button>
          </>
        ) : (
          <button type="button" className="tools-btn tools-btn-primary" disabled={!canNext[step]} onClick={() => setStep(STEPS[index + 1].id)}>
            Next
          </button>
        )}
      </div>
    </div>
  );
}
