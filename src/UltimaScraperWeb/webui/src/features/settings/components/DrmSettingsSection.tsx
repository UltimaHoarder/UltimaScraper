import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import { getSettings, updateSettings } from '../../../api/settings';
import type { DRMConfig } from '../../../api/types/setup';
import { PathField } from '../../../components/shared/PathPicker';

const FIELDS = [
  {
    key: 'device_client_blob_filepath',
    title: 'Client ID blob',
    picker: 'Choose the client ID blob',
    placeholder: '/path/to/device_client_id_blob',
    description: 'The client ID file from your Widevine device dump.',
  },
  {
    key: 'device_private_key_filepath',
    title: 'Private key',
    picker: 'Choose the private key',
    placeholder: '/path/to/device_private_key',
    description: 'The private key from the same device dump. The two files only work as a pair.',
  },
] as const satisfies ReadonlyArray<{ key: keyof DRMConfig } & Record<string, string>>;

function saveErrorMessage(error: Error): string {
  if (isAxiosError(error) && error.response?.status === 409) {
    return 'These settings changed since you opened them, so nothing was saved. The latest ones are loaded now: check your files and save again.';
  }
  return error.message || 'Could not save the DRM files.';
}

/** The Widevine device files the connected backend decrypts protected videos with. */
export function DrmSettingsSection() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: getSettings });
  const [draft, setDraft] = useState<DRMConfig>({});

  const saved = settings.data?.drm;
  const value = (key: keyof DRMConfig) => (draft[key] ?? saved?.[key] ?? '').trim();
  const changed = FIELDS.some(({ key }) => value(key) !== (saved?.[key] ?? ''));
  const incomplete = FIELDS.some(({ key }) => value(key)) && !FIELDS.every(({ key }) => value(key));

  const save = useMutation({
    mutationFn: () =>
      updateSettings({
        drm: {
          device_client_blob_filepath: value('device_client_blob_filepath') || null,
          device_private_key_filepath: value('device_private_key_filepath') || null,
        },
        expected_version: settings.data?.config_version ?? undefined,
      }),
    onSuccess: (current) => {
      queryClient.setQueryData(['settings'], current);
      setDraft({});
    },
    // Someone else may have saved meanwhile: load their version for the next try.
    onError: () => void queryClient.invalidateQueries({ queryKey: ['settings'] }),
  });

  return (
    <div className="settings-section" data-testid="drm-settings-section">
      <h2>DRM Devices</h2>
      <p className="section-description">
        The Widevine device{' '}
        {settings.data ? <strong>{settings.data.hostname}</strong> : 'the connected backend'} uses to
        download protected videos. Both files stay on the backend; only their paths are saved.
      </p>

      {save.isSuccess && !changed && (
        <div className="test-result success" role="status" style={{ marginBottom: '1rem' }}>
          ✓ Saved. Restart the backend for its workers to use the new files.
        </div>
      )}
      {save.isError && (
        <div className="error-message" role="alert" style={{ marginBottom: '1rem' }}>
          {saveErrorMessage(save.error)}
        </div>
      )}

      {settings.isPending && <p className="setting-description">Loading…</p>}
      {settings.isError && !settings.data && (
        <div className="error-message" role="alert">
          Could not load the backend's settings: {settings.error.message}
        </div>
      )}

      {settings.data && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (changed && !incomplete) save.mutate();
          }}
        >
          {FIELDS.map(({ key, title, picker, placeholder, description }) => (
            <div key={key} className="setting-item">
              <label>{title}</label>
              <PathField
                mode="file"
                label={picker}
                value={draft[key] ?? saved?.[key] ?? ''}
                onChange={(next) => setDraft((current) => ({ ...current, [key]: next }))}
                placeholder={placeholder}
              />
              <span className="setting-description">{description}</span>
            </div>
          ))}
          <p className="setting-description">
            Backends that use the same settings share these paths. One that doesn't have a file at
            its path looks for the same file name in its own{' '}
            <code>ultima_scraper_verse/drm_device</code> config folder.
          </p>
          {incomplete && (
            <p className="setting-description" role="note">
              Choose both files, or clear both to turn DRM downloads off.
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
            <button
              type="submit"
              className="btn-save"
              disabled={!changed || incomplete || save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
