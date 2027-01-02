import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { SettingsResponse } from '../../src/api/types/settings';
import { SiteFolderAliasesSection } from '../../src/features/system/components/SiteFolderAliasesSection';

function settings(aliases: Record<string, string[]>, findOnly: Record<string, string[]> = {}): SettingsResponse {
  return {
    download_setup: {
      drives: [{ directories: ['/mnt/pool/media'] }],
      directory_format: '{site_name}',
      staging_directories: [],
      site_directory_aliases: aliases,
      find_only_site_directories: findOnly,
    },
  } as unknown as SettingsResponse;
}

describe('SiteFolderAliasesSection', () => {
  it('lists the saved aliases and cannot save until changed', () => {
    render(<SiteFolderAliasesSection settings={settings({ onlyfans: ['OnlyFansImages'] })} onSaveSettings={vi.fn()} />);

    expect(screen.getByLabelText('OnlyFans folder alias 1')).toHaveValue('OnlyFansImages');
    expect(screen.getByRole('button', { name: 'Save site folder aliases' })).toBeDisabled();
  });

  it('adds an alias without touching the rest of the download setup', async () => {
    const current = settings({ onlyfans: ['OnlyFansImages'] }, { onlyfans: ['OnlyFansImages'] });
    const onSave = vi.fn().mockResolvedValue({ storage_propagation: { target_backend_id: 'b1', message: 'applied' } });
    render(<SiteFolderAliasesSection settings={current} onSaveSettings={onSave} />);

    fireEvent.change(screen.getByLabelText('New OnlyFans folder alias'), { target: { value: ' OnlyFans (G) ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add OnlyFans alias' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save site folder aliases' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].download_setup).toEqual({
      ...current.download_setup,
      site_directory_aliases: { onlyfans: ['OnlyFansImages', 'OnlyFans (G)'] },
      find_only_site_directories: { onlyfans: ['OnlyFansImages'] },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Site folder aliases saved on b1; applied');
  });

  it('removing an alias also stops it being find-only', async () => {
    const onSave = vi.fn().mockResolvedValue({});
    render(
      <SiteFolderAliasesSection
        settings={settings({ onlyfans: ['OnlyFansImages', 'OnlyFans (G)'] }, { onlyfans: ['OnlyFansImages'] })}
        onSaveSettings={onSave}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove OnlyFans folder alias OnlyFansImages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save site folder aliases' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0].download_setup;
    expect(saved.site_directory_aliases).toEqual({ onlyfans: ['OnlyFans (G)'] });
    expect(saved.find_only_site_directories).toEqual({ onlyfans: [] });
  });

  it('drops blank and repeated aliases on save', async () => {
    const onSave = vi.fn().mockResolvedValue({});
    render(<SiteFolderAliasesSection settings={settings({ onlyfans: ['OnlyFansImages'] })} onSaveSettings={onSave} />);

    fireEvent.change(screen.getByLabelText('OnlyFans folder alias 1'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save site folder aliases' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].download_setup.site_directory_aliases).toEqual({});
  });
});
