import { fireEvent, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as settingsApi from '../../src/api/settings';
import * as setupApi from '../../src/api/setup';
import type { SettingsResponse } from '../../src/api/types/settings';
import { DrmSettingsSection } from '../../src/features/settings/components/DrmSettingsSection';
import { SettingsPage } from '../../src/themes/ultima-atlas/views/settings/SettingsPage';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/settings');
vi.mock('../../src/api/setup');
vi.mock('../../src/app/bootstrap/AppBootstrapProvider', () => ({
  useAppBootstrap: () => ({ statusText: 'Ready' }),
}));

const BLOB = '/config/drm_device/device_client_id_blob';
const KEY = '/config/drm_device/device_private_key';

function settings(blob: string | null, key: string | null, version = 7) {
  return {
    hostname: 'alpha',
    config_version: version,
    drm: { device_client_blob_filepath: blob, device_private_key_filepath: key },
  } as SettingsResponse;
}

const blobInput = () => screen.findByLabelText('Choose the client ID blob');
const keyInput = () => screen.getByLabelText('Choose the private key');
const saveButton = () => screen.getByRole('button', { name: 'Save' });

describe('DrmSettingsSection', () => {
  beforeEach(() => {
    vi.mocked(settingsApi.getSettings).mockResolvedValue(settings(BLOB, KEY));
    vi.mocked(settingsApi.updateSettings).mockReset();
  });

  it('opens from its settings tab and shows the files in use', async () => {
    renderWithProviders(<SettingsPage />);
    fireEvent.click(screen.getByRole('button', { name: /DRM Devices/i }));

    expect(await blobInput()).toHaveValue(BLOB);
    expect(keyInput()).toHaveValue(KEY);
    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('saves only the DRM paths, with the version they were loaded at', async () => {
    vi.mocked(settingsApi.updateSettings).mockResolvedValue(settings('/new/client_id.bin', KEY, 8));
    renderWithProviders(<DrmSettingsSection />);

    fireEvent.change(await blobInput(), { target: { value: ' /new/client_id.bin ' } });
    fireEvent.click(saveButton());

    expect(await screen.findByRole('status')).toHaveTextContent('Restart the backend');
    expect(settingsApi.updateSettings).toHaveBeenCalledExactlyOnceWith({
      drm: { device_client_blob_filepath: '/new/client_id.bin', device_private_key_filepath: KEY },
      expected_version: 7,
    });
    expect(await blobInput()).toHaveValue('/new/client_id.bin');
    expect(saveButton()).toBeDisabled();
  });

  it('needs both files, or neither', async () => {
    vi.mocked(settingsApi.updateSettings).mockResolvedValue(settings(null, null, 8));
    renderWithProviders(<DrmSettingsSection />);

    fireEvent.change(await blobInput(), { target: { value: '' } });
    expect(screen.getByRole('note')).toHaveTextContent('Choose both files');
    expect(saveButton()).toBeDisabled();

    fireEvent.change(keyInput(), { target: { value: '' } });
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(settingsApi.updateSettings).toHaveBeenCalledWith({
        drm: { device_client_blob_filepath: null, device_private_key_filepath: null },
        expected_version: 7,
      }),
    );
  });

  it('picks a file from the backend', async () => {
    vi.mocked(setupApi.browseFilesystem).mockResolvedValue({
      path: '/config/drm_device',
      parent: '/config',
      writable: true,
      truncated: false,
      entries: [{ name: 'client_id.bin', path: '/config/drm_device/client_id.bin', is_dir: false }],
    });
    renderWithProviders(<DrmSettingsSection />);

    await blobInput();
    fireEvent.click(screen.getAllByRole('button', { name: 'Browse…' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: /client_id\.bin/ }));

    expect(setupApi.browseFilesystem).toHaveBeenCalledWith('/config/drm_device', true);
    expect(await blobInput()).toHaveValue('/config/drm_device/client_id.bin');
    expect(saveButton()).toBeEnabled();
  });

  it('keeps the edit and loads the latest version when someone else saved first', async () => {
    const conflict = new AxiosError('Request failed', undefined, undefined, undefined, {
      status: 409,
    } as AxiosResponse);
    vi.mocked(settingsApi.updateSettings).mockRejectedValueOnce(conflict);
    renderWithProviders(<DrmSettingsSection />);

    fireEvent.change(await blobInput(), { target: { value: '/new/client_id.bin' } });
    vi.mocked(settingsApi.getSettings).mockResolvedValue(settings(BLOB, KEY, 9));
    fireEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('nothing was saved');
    await waitFor(() => expect(settingsApi.getSettings).toHaveBeenCalledTimes(2));
    expect(await blobInput()).toHaveValue('/new/client_id.bin');

    vi.mocked(settingsApi.updateSettings).mockResolvedValue(settings('/new/client_id.bin', KEY, 10));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(settingsApi.updateSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ expected_version: 9 }),
      ),
    );
  });

  it('says so when the settings cannot be loaded', async () => {
    vi.mocked(settingsApi.getSettings).mockRejectedValue(new Error('Backend is offline'));
    renderWithProviders(<DrmSettingsSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Backend is offline');
  });
});
