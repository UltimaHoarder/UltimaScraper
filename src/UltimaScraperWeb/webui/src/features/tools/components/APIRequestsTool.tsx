import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  executeApiMethod,
  getApiMethods,
  type ApiMethodSpec,
  type ApiRequestResponse,
  type ApiSite,
} from '../../../api/apiRequests';
import { getAuthList } from '../../../api/auths';
import type { AuthCredential } from '../../../api/types/auths';
import { methodsForSite } from '../lib/apiRequestSites';
import JsonView from '@uiw/react-json-view';
import { githubDarkTheme } from '@uiw/react-json-view/githubDark';

// Backends that predate the site list in the method catalogue.
const FALLBACK_SITES: ApiSite[] = [
  { key: 'onlyfans', label: 'OnlyFans' },
  { key: 'fansly', label: 'Fansly' },
];

function isJsonTreeValue(value: unknown): value is Record<string, unknown> | unknown[] {
  return Array.isArray(value) || (typeof value === 'object' && value !== null);
}

function formatResultValue(value: unknown): string {
  if (value === undefined) {
    return 'No data returned.';
  }
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function APIRequestsTool() {
  // --- catalogues ---
  const [methods, setMethods] = useState<Record<string, ApiMethodSpec>>({});
  const [sites, setSites] = useState<ApiSite[]>(FALLBACK_SITES);
  const [auths, setAuths] = useState<AuthCredential[]>([]);

  // --- selections ---
  const [site, setSite] = useState<string>(FALLBACK_SITES[0].key);
  const [authId, setAuthId] = useState<number | null>(null);
  const [methodKey, setMethodKey] = useState<string>('');
  const [argValues, setArgValues] = useState<Record<string, string>>({});

  // --- execution state ---
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ApiRequestResponse | null>(null);

  // Fetch method catalogue once
  useEffect(() => {
    getApiMethods()
      .then((res) => {
        setMethods(res.methods);
        if (res.sites?.length) setSites(res.sites);
      })
      .catch(console.error);
  }, []);

  // Fetch auths when site changes
  useEffect(() => {
    getAuthList(site, true)
      .then((res) => {
        setAuths(res.auths ?? []);
        setAuthId(null);
      })
      .catch(console.error);
  }, [site]);

  // Auto-select first auth
  useEffect(() => {
    if (authId === null && auths.length > 0) {
      setAuthId(auths[0].id);
    }
  }, [auths, authId]);

  const siteMethods = useMemo(() => methodsForSite(methods, site), [methods, site]);

  // The chosen method when this site has it, else its first. Derived while
  // rendering: an effect that corrected it could land after a newer choice.
  const shownMethodKey = methodKey in siteMethods ? methodKey : (Object.keys(siteMethods)[0] ?? '');

  // Reset arg values when method changes
  const selectedMethod = siteMethods[shownMethodKey] ?? null;
  useEffect(() => {
    if (!selectedMethod) return;
    const defaults: Record<string, string> = {};
    for (const [key, spec] of Object.entries(selectedMethod.args)) {
      defaults[key] = spec.default !== undefined ? String(spec.default) : '';
    }
    setArgValues(defaults);
  }, [selectedMethod]);

  const filteredAuths = useMemo(
    () => auths.filter((a) => a.site === site),
    [auths, site],
  );

  const setArg = useCallback((key: string, value: string) => {
    setArgValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const canExecute = site && authId !== null && selectedMethod !== null;
  const resultCanUseJsonTree = isJsonTreeValue(result?.data);
  const resultTextValue = formatResultValue(result?.data);

  const handleExecute = async () => {
    if (!canExecute) return;
    setLoading(true);
    setResult(null);

    // Build args — skip blanks for optional params
    const args: Record<string, unknown> = {};
    if (selectedMethod) {
      for (const [key, spec] of Object.entries(selectedMethod.args)) {
        const raw = argValues[key] ?? '';
        if (raw === '' && !spec.required) continue;
        if (spec.type === 'integer') {
          args[key] = parseInt(raw, 10) || 0;
        } else if (spec.type === 'float') {
          args[key] = parseFloat(raw) || 0;
        } else {
          args[key] = raw;
        }
      }
    }

    try {
      const res = await executeApiMethod({
        site,
        auth_id: authId!,
        method: shownMethodKey,
        args,
      });
      setResult(res);
    } catch (err: unknown) {
      setResult({
        success: false,
        method: shownMethodKey,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tools-panel">
      {/* Header */}
      <div className="tools-panel-head">
        <span className="tools-step">API</span>
        <div>
          <h2>API Requests</h2>
          <p>Execute API methods on an authenticated session and inspect the response.</p>
        </div>
      </div>

      {/* Form */}
      <div className="tools-form-grid">
        {/* Site */}
        <div className="tools-field">
          <span>Site</span>
          <select
            value={site}
            onChange={(e) => {
              // A site without the chosen method falls back to its first one, and stays there.
              setMethodKey(shownMethodKey in methodsForSite(methods, e.target.value) ? shownMethodKey : '');
              setSite(e.target.value);
            }}
          >
            {sites.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        {/* Auth */}
        <div className="tools-field">
          <span>Auth</span>
          <select
            value={authId ?? ''}
            onChange={(e) => setAuthId(e.target.value ? Number(e.target.value) : null)}
          >
            {filteredAuths.length === 0 && <option value="">No auths available</option>}
            {filteredAuths.map((a) => (
              <option key={a.id} value={a.id}>
                {a.username ?? `User ${a.user_id}`} (ID {a.id})
              </option>
            ))}
          </select>
        </div>

        {/* Method */}
        <div className="tools-field tools-field-full">
          <span>Method</span>
          <select value={shownMethodKey} onChange={(e) => setMethodKey(e.target.value)}>
            {Object.keys(siteMethods).length === 0 && (
              <option value="">No methods available for this site</option>
            )}
            {Object.entries(siteMethods).map(([key, spec]) => (
              <option key={key} value={key}>
                {key} — {spec.description}
              </option>
            ))}
          </select>
        </div>

        {/* Dynamic arguments */}
        {selectedMethod &&
          Object.entries(selectedMethod.args).map(([key, spec]) => (
            <div className="tools-field" key={key}>
              <span>
                {key}
                {spec.required && <span style={{ color: '#ef4444' }}> *</span>}
              </span>
              {spec.options ? (
                <select value={argValues[key] ?? ''} onChange={(e) => setArg(key, e.target.value)}>
                  {spec.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={spec.type === 'integer' || spec.type === 'float' ? 'number' : 'text'}
                  placeholder={spec.description}
                  value={argValues[key] ?? ''}
                  onChange={(e) => setArg(key, e.target.value)}
                />
              )}
            </div>
          ))}
      </div>

      {/* Execute */}
      <div className="tools-actions">
        <button
          className="tools-btn tools-btn-primary"
          disabled={!canExecute || loading}
          onClick={handleExecute}
        >
          {loading ? 'Executing…' : 'Execute'}
        </button>
      </div>

      {/* Result */}
      {result && (
        <div style={{ marginTop: 16 }}>
          {result.success ? (
            <div className="tools-alert success" style={{ marginBottom: 8 }}>
              ✓ {result.method} completed successfully
            </div>
          ) : (
            <div className="tools-alert error" style={{ marginBottom: 8 }}>
              ✗ {result.method} failed: {result.error}
            </div>
          )}
          <div className="api-requests-result">
            {resultCanUseJsonTree ? (
              <JsonView
                value={result.data as Record<string, unknown> | unknown[]}
                style={githubDarkTheme}
                collapsed={2}
                displayDataTypes={false}
              />
            ) : (
              <pre
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'var(--font-family-mono, monospace)',
                }}
              >
                {resultTextValue}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
