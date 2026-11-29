import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { controlRuntimePower, getBackendStatus } from '../../src/api/system';
import { RuntimePowerButton } from '../../src/features/system/components/RuntimePowerButton';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/system', () => ({
  controlRuntimePower: vi.fn(),
  getBackendStatus: vi.fn(),
}));

function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Restart / Shut down' }));
  return screen.getByRole('dialog');
}

describe('RuntimePowerButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBackendStatus).mockResolvedValue({
      backend_id: 'local',
      distributed_mode: false,
      redis_connected: true,
      worker_count: 0,
      active_workers: 0,
      pending_jobs: 0,
      workers: [],
    });
  });

  it('restarts every service only after confirmation', async () => {
    vi.mocked(controlRuntimePower).mockResolvedValue({ action: 'restart', status: 'accepted', supervisor_pid: 42 });
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    expect(controlRuntimePower).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('radio', { name: 'Restart' })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart runtime' }));

    await waitFor(() =>
      expect(controlRuntimePower).toHaveBeenCalledWith(
        'restart',
        expect.arrayContaining(['api', 'database_writer', 'worker_pool', 'plugins', 'webui']),
      ),
    );
    expect(await screen.findByText('Restarting UltimaScraper')).toBeInTheDocument();
  });

  it('restarts only the services chosen', async () => {
    vi.mocked(controlRuntimePower).mockResolvedValue({ action: 'restart', status: 'accepted', supervisor_pid: 42 });
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Workers & Plugins' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart selected (2)' }));

    await waitFor(() => expect(controlRuntimePower).toHaveBeenCalledWith('restart', ['worker_pool', 'plugins']));
  });

  it('cannot restart with no service selected', () => {
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }));
    expect(within(dialog).getByRole('button', { name: 'Select services' })).toBeDisabled();
  });

  it('shuts down from the same dialog', async () => {
    vi.mocked(controlRuntimePower).mockResolvedValue({ action: 'shutdown', status: 'accepted', supervisor_pid: 42 });
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Shut down' }));
    expect(within(dialog).getByRole('heading', { name: 'Shut down UltimaScraper?' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Services to restart' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Shut down' }));

    await waitFor(() => expect(controlRuntimePower).toHaveBeenCalledWith('shutdown', undefined));
    expect(await screen.findByText('UltimaScraper is shutting down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stopped' })).toBeDisabled();
  });

  it('cancelling sends nothing', () => {
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(controlRuntimePower).not.toHaveBeenCalled();
  });

  it('shows why the launcher refused the request', async () => {
    vi.mocked(controlRuntimePower).mockRejectedValue(new Error('This backend was not started by the UltimaScraper launcher'));
    renderWithProviders(<RuntimePowerButton />);

    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Shut down' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Shut down' }));

    expect(await screen.findByText(/not started by the UltimaScraper launcher/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart / Shut down' })).toBeEnabled();
  });

  it('says so once the restarted runtime answers again', async () => {
    vi.mocked(controlRuntimePower).mockResolvedValue({ action: 'restart', status: 'accepted', supervisor_pid: 42 });
    renderWithProviders(<RuntimePowerButton />);

    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Restart runtime' }));

    expect(await screen.findByText('UltimaScraper reconnected', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart / Shut down' })).toBeEnabled();
  });
});
