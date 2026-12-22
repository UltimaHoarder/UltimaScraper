import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import type { MediaItemInfo } from '../../src/api/types/chats';
import { MediaCarousel } from '../../src/components/MediaCarousel';

const video: MediaItemInfo = {
  id: 7, media_type: 'video', url: null, preview_url: null, width: null, height: null, duration: 8,
  thumb_url: '/api/v1/media/thumbnail/onlyfans/7', local_url: '/api/v1/media/stream/onlyfans/7',
  can_view: true, has_drm: true, is_ready: true, already_owned: false,
};

it('opens a protected video that is not downloaded, with or without a thumbnail', () => {
  const onMediaClick = vi.fn();
  render(<MediaCarousel media={[video]} onMediaClick={onMediaClick} />);
  const thumbnail = screen.getByAltText('Video thumbnail');
  expect(thumbnail.getAttribute('src')).toBe(video.thumb_url);

  fireEvent.error(thumbnail);
  expect(thumbnail.style.visibility).toBe('hidden');
  fireEvent.click(screen.getByText('▶'));
  expect(onMediaClick).toHaveBeenCalledWith(video);
});
