import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { browseMedia } from '../../src/api/database';
import { MediaPage } from '../../src/themes/ultima-atlas/views/media/MediaPage';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/database', () => ({ browseMedia: vi.fn() }));
vi.mock('../../src/components/LazyVideoPlayer', () => ({
  LazyVideoPlayer: ({ src }: { src: string }) => <div data-testid="player" data-src={src} />,
}));

const video = {
  id: 7, post_id: 1, user_id: 1, media_type: 'video', filename: '7.mp4', size: 10,
  downloaded: true, created_at: null, site: 'onlyfans',
};

describe('video tiles on the Media page', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.mocked(browseMedia).mockResolvedValue({ success: true, media: [video], total: 1 } as Awaited<ReturnType<typeof browseMedia>>);
  });

  it('shows a still of the saved file and opens the video only when clicked', async () => {
    const { container } = renderWithProviders(<MediaPage />);

    const badge = await screen.findByText('▶');
    const still = container.querySelector<HTMLImageElement>('.masonry-item img');
    expect(still?.src).toMatch(/\/api\/v1\/media\/thumbnail\/onlyfans\/7\?local_only=true$/);
    expect(container.querySelector('video')).toBeNull();
    expect(screen.queryByTestId('player')).not.toBeInTheDocument();

    fireEvent.click(badge);
    expect(screen.getByTestId('player').dataset.src).toMatch(/\/api\/v1\/media\/stream\/onlyfans\/7$/);
  });

  it('keeps the play badge, and no player, when there is no still', async () => {
    const { container } = renderWithProviders(<MediaPage />);

    await screen.findByText('▶');
    fireEvent.error(container.querySelector('.masonry-item img')!);
    await waitFor(() => expect(container.querySelector('.masonry-item img')).toBeNull());
    expect(screen.getByText('▶')).toBeInTheDocument();
    expect(container.querySelector('video')).toBeNull();
  });
});
