import type { NetworkProxy } from '../../../api/types/network';
import type { SetupAuthRequest, SetupProxy } from '../../../api/types/setup';
import { ProxyPoolPicker } from '../../auths/components/ProxyPoolPicker';
import { proxyPoolRequest, type ProxyPool } from '../../auths/lib/proxyPool';
import { SetupHint } from './SetupHint';
import { SITES } from '../../../shared/lib/sites';

interface SetupAuthsStepProps {
  auths: SetupAuthRequest[];
  setAuths: (auths: SetupAuthRequest[]) => void;
  /** The proxies from the network step, which accounts can pick from. */
  availableProxies: SetupProxy[];
  onBack: () => void;
  onNext: () => void;
}

export function SetupAuthsStep({
  auths,
  setAuths,
  availableProxies,
  onBack,
  onNext,
}: SetupAuthsStepProps) {
  const addAuth = () => setAuths([...auths, { site: 'onlyfans', curl_command: '' }]);
  const removeAuth = (index: number) =>
    setAuths(auths.filter((_, currentIndex) => currentIndex !== index));
  const updateAuth = (index: number, changes: Partial<SetupAuthRequest>) => {
    const nextAuths = [...auths];
    nextAuths[index] = { ...nextAuths[index], ...changes };
    setAuths(nextAuths);
  };
  // The picker lists proxies as the Network page does; none exist yet.
  const pickerProxies: NetworkProxy[] = availableProxies
    .filter((proxy) => proxy.url.trim())
    .map((proxy) => ({
      id: proxy.url,
      url: proxy.url,
      username: proxy.username ?? null,
      enabled: true,
      max_connections: proxy.max_connections,
      group: proxy.group ?? null,
      assigned_auths: [],
    }));
  const poolOf = (auth: SetupAuthRequest): ProxyPool => ({
    proxyIds: auth.proxy_ids ?? (auth.proxy_id ? [auth.proxy_id] : []),
    proxyGroups: auth.proxy_groups ?? [],
  });

  return (
    <>
      <div className="setup-card-header">
        <h2>Authentication</h2>
        <p>
          Optional. Add your accounts by pasting the cURL command from your browser&apos;s network
          tab.
          <SetupHint text="Sign in to the site in your browser, open developer tools, go to Network, right-click a request to the site's API and choose Copy, then Copy as cURL. Paste the whole command here." />
        </p>
      </div>

      <div className="setup-card-body">
        <div className="setup-form-group">
          <div className="setup-dir-list">
            {auths.map((auth, index) => (
              <div key={index} className="setup-dir-row" style={{ alignItems: 'flex-start' }}>
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-2)',
                  }}
                >
                  <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                    <select
                      className="setup-form-input"
                      aria-label="Site"
                      title="The site this account belongs to"
                      value={auth.site}
                      onChange={(event) => updateAuth(index, { site: event.target.value })}
                      style={{ flex: 1 }}
                    >
                      {SITES.map((entry) => (
                        <option key={entry.key} value={entry.key}>
                          {entry.label}
                        </option>
                      ))}
                    </select>

                  </div>
                  <ProxyPoolPicker
                    proxies={pickerProxies}
                    value={poolOf(auth)}
                    onChange={(pool) => updateAuth(index, proxyPoolRequest(pool))}
                    label="Proxies (optional, from the previous step)"
                  />
                  <textarea
                    className="setup-form-input"
                    value={auth.curl_command}
                    onChange={(event) => updateAuth(index, { curl_command: event.target.value })}
                    placeholder="Paste cURL command here..."
                    rows={3}
                    style={{ resize: 'vertical' }}
                  />
                </div>
                <button
                  onClick={() => removeAuth(index)}
                  className="setup-dir-remove"
                  title="Remove this account"
                  style={{ marginTop: 'var(--space-1)' }}
                >
                  ✕
                </button>
              </div>
            ))}
            <button onClick={addAuth} className="setup-dir-add" title="Add an account from a cURL command">
              + Add Account
            </button>
          </div>
        </div>
      </div>

      <div className="setup-card-footer">
        <button onClick={onBack} className="btn-secondary btn-lg">
          Back
        </button>
        <button onClick={onNext} className="btn-primary btn-lg">
          Continue
        </button>
      </div>
    </>
  );
}
