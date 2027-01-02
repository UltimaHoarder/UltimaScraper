import { useState, type FormEvent } from 'react';
import { changeWebUIPassword, MIN_WEBUI_PASSWORD_LENGTH, revokeAllWebUISessions, signOutOfWebUI, WEBUI_ACCOUNT_NAME } from '../../../api/webui';
import { useI18n } from '../../../i18n/i18n';

export function SecuritySettingsSection() {
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRevoking, setIsRevoking] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSuccessMessage(null);
    setErrorMessage(null);

    if (newPassword.length < MIN_WEBUI_PASSWORD_LENGTH) {
      setErrorMessage(t('settings.security.passwordTooShort', { min: MIN_WEBUI_PASSWORD_LENGTH }));
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage(t('settings.security.passwordMismatch'));
      return;
    }

    setIsSubmitting(true);
    try {
      await changeWebUIPassword(currentPassword, newPassword);
      setSuccessMessage(t('settings.security.passwordUpdated'));
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t('settings.security.passwordUpdateFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    if (!window.confirm(t('settings.security.revokeConfirm'))) {
      return;
    }

    setIsRevoking(true);
    setSuccessMessage(null);
    setErrorMessage(null);

    try {
      await revokeAllWebUISessions();
      setSuccessMessage(t('settings.security.revokeDone'));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t('settings.security.revokeFailed'));
    } finally {
      setIsRevoking(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutOfWebUI();
    } catch {
      // Continue to reload anyway
    }
    window.location.reload();
  };

  return (
    <div className="settings-section" data-testid="security-settings-section">
      <h2>{t('settings.security.title')}</h2>
      <p className="section-description">
        {t('settings.security.description')}
      </p>

      {successMessage && (
        <div className="test-result success" role="status" style={{ marginBottom: '1rem' }}>
          ✓ {successMessage}
        </div>
      )}

      {errorMessage && (
        <div className="error-message" role="alert" style={{ marginBottom: '1rem' }}>
          {errorMessage}
        </div>
      )}

      {/* Change Password Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="setting-item" style={{ gap: '0.85rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.security.changePasswordTitle')}</h3>
        <span className="setting-description">
          {t('settings.security.changePasswordDescription')}
        </span>

        <input type="text" name="username" autoComplete="username" value={WEBUI_ACCOUNT_NAME} readOnly hidden />

        <div>
          <label htmlFor="current-password" style={{ display: 'block', marginBottom: '0.25rem' }}>
            {t('settings.security.currentPassword')}
          </label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              id="current-password"
              name="current-password"
              type={showCurrent ? 'text' : 'password'}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('settings.security.currentPasswordPlaceholder')}
              autoComplete="current-password"
            />
            <button
              type="button"
              className="btn-reset"
              onClick={() => setShowCurrent(!showCurrent)}
              style={{ whiteSpace: 'nowrap' }}
            >
              {showCurrent ? t('settings.security.hide') : t('settings.security.show')}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="new-password" style={{ display: 'block', marginBottom: '0.25rem' }}>
            {t('settings.security.newPassword')}
          </label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              id="new-password"
              name="new-password"
              type={showNew ? 'text' : 'password'}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('settings.security.newPasswordPlaceholder', { min: MIN_WEBUI_PASSWORD_LENGTH })}
              autoComplete="new-password"
            />
            <button
              type="button"
              className="btn-reset"
              onClick={() => setShowNew(!showNew)}
              style={{ whiteSpace: 'nowrap' }}
            >
              {showNew ? t('settings.security.hide') : t('settings.security.show')}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="confirm-password" style={{ display: 'block', marginBottom: '0.25rem' }}>
            {t('settings.security.confirmPassword')}
          </label>
          <input
            id="confirm-password"
            name="confirm-password"
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t('settings.security.confirmPasswordPlaceholder')}
            autoComplete="new-password"
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
          <button
            type="submit"
            className="btn-save"
            disabled={isSubmitting || !newPassword || !confirmPassword}
          >
            {isSubmitting ? t('settings.security.updating') : t('settings.security.update')}
          </button>
        </div>
      </form>

      {/* Session Management */}
      <div className="setting-item" style={{ gap: '0.85rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.security.sessionTitle')}</h3>
        <span className="setting-description">
          {t('settings.security.sessionDescription')}
        </span>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.security.sessionStatus')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-success)', marginTop: '0.25rem' }}>
              {t('settings.security.authenticated')}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              {t('settings.security.sessionToken')}
            </div>
          </div>

          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.security.cookieSecurity')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-text-primary)', marginTop: '0.25rem' }}>
              SameSite=Strict
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              {t('settings.security.cookieDetail')}
            </div>
          </div>

          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.security.bruteForceGuard')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-text-primary)', marginTop: '0.25rem' }}>
              {t('settings.security.rateLimiterActive')}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              {t('settings.security.rateLimitDetail')}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.5rem' }}>
          <button
            type="button"
            className="btn-reset"
            onClick={() => void handleRevokeOtherSessions()}
            disabled={isRevoking}
          >
            {isRevoking ? t('settings.security.revoking') : t('settings.security.revoke')}
          </button>
          <button
            type="button"
            className="btn-delete"
            onClick={() => void handleSignOut()}
          >
            {t('settings.security.signOut')}
          </button>
        </div>
      </div>
    </div>
  );
}
