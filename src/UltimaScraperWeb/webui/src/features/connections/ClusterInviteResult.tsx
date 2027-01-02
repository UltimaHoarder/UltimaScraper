import { useState } from 'react';

import type { ClusterInvite } from '../../api/webui';
import { copyText } from '../../utils/clipboard';

/** What a copied cluster invite holds, and how to use it. */
export function ClusterInviteResult({ invite, error }: { invite: ClusterInvite | null; error: string }) {
  const [tokenCopied, setTokenCopied] = useState(false);

  const handleCopyToken = async () => {
    if (!invite?.invite) return;
    await copyText(invite.invite);
    setTokenCopied(true);
    setTimeout(() => setTokenCopied(false), 2000);
  };

  return (
    <>
      {invite && (
        <div className="connections-hint cluster-invite-result-card" role="status">
          <div className="cluster-invite-header">
            <div className="cluster-invite-status-badge">
              <span className="cluster-invite-status-dot">✓</span>
              <span>Invite Ready</span>
            </div>
            <div className="cluster-invite-meta-pills">
              {invite.version === 2 ? (
                <span className="cluster-invite-pill cluster-invite-pill--accent">One-time token</span>
              ) : (
                <span className="cluster-invite-pill cluster-invite-pill--warn">Admin token</span>
              )}
              {invite.expires_at && (
                <span className="cluster-invite-pill cluster-invite-pill--time" title={invite.expires_at}>
                  Expires {new Date(invite.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
          </div>

          <div className="cluster-invite-token-box">
            <span className="cluster-invite-token-label">Cluster Ticket</span>
            <div className="cluster-invite-token-row">
              <input
                type="text"
                readOnly
                value={invite.invite}
                className="cluster-invite-token-input"
                aria-label="Cluster invite token"
                onFocus={(e) => e.target.select()}
                spellCheck={false}
              />
              <button
                type="button"
                className={`cluster-invite-copy-btn${tokenCopied ? ' is-copied' : ''}`}
                onClick={() => void handleCopyToken()}
                title="Copy token to clipboard"
              >
                {tokenCopied ? (
                  <>
                    <span className="copy-check">✓</span> Copied
                  </>
                ) : (
                  <>
                    <svg
                      className="copy-icon"
                      viewBox="0 0 24 24"
                      width="12"
                      height="12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="cluster-invite-body">
            <p className="cluster-invite-desc">
              Invite for {invite.name} copied, with {invite.members.map((member) => member.name).join(', ')}. On the
              other WebUI, open <strong>Set up</strong>, choose <strong>Join a cluster</strong> and paste it.{' '}
              {invite.version === 2 ? (
                <>
                  It works once
                  {invite.expires_at ? `, until ${new Date(invite.expires_at).toLocaleString()}` : ''}, and gives that
                  WebUI its own access, which you can revoke.
                </>
              ) : (
                <>{invite.warning ?? 'It contains admin tokens: share it like a password.'}</>
              )}
            </p>
          </div>

          {invite.excluded.length > 0 && (
            <div className="cluster-invite-excluded-banner">
              <div className="cluster-invite-excluded-header">
                <span className="excluded-warn-glyph">⚠</span>
                <span className="excluded-warn-text">
                  {invite.excluded.length === 1 ? '1 node excluded' : `${invite.excluded.length} nodes excluded`}
                </span>
              </div>
              <ul className="cluster-invite-excluded-list">
                {invite.excluded.map((item) => (
                  <li key={item.name}>
                    <strong>Left out {item.name}:</strong> {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="connections-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
