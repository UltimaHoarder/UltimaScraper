import { act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type Player from 'video.js/dist/types/player';

import * as mediaApi from '../../src/api/media';
import { VideoPlayer } from '../../src/components/VideoPlayer';
import { renderWithProviders } from './testUtils';

const STREAM = 'http://localhost:3000/b/nas/api/v1/media/stream/onlyfans/7';
const REMOTE = `${STREAM}?remote_only=true`;
const LOCAL = `${STREAM}?local_only=true`;

function sourceUrl(player: Player): string {
  return (player.currentSource() as unknown as { src: string }).src;
}

async function renderPlayer(src = STREAM) {
  let player: Player | null = null;
  const onError = vi.fn();
  renderWithProviders(
    <VideoPlayer src={src} onReady={(ready) => { player = ready; }} onError={onError} />,
  );
  await waitFor(() => expect(player).not.toBeNull());
  const ready = player as unknown as Player;
  const sources = vi.spyOn(ready, 'src');
  const breakPlayback = () => act(() => { ready.error(3); });
  return { player: ready, onError, sources, breakPlayback };
}

describe('VideoPlayer sources', () => {
  let refreshMedia: MockInstance<typeof mediaApi.refreshMedia>;

  beforeEach(() => {
    refreshMedia = vi
      .spyOn(mediaApi, 'refreshMedia')
      .mockRejectedValue(new Error('unexpected refresh'));
    // jsdom plays nothing, and video.js reports that as an error of its own.
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
  });

  it('streams first, then plays the saved file from the same position', async () => {
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    expect(sourceUrl(player)).toBe(REMOTE);

    const currentTime = vi.spyOn(player, 'currentTime').mockReturnValue(42);
    breakPlayback();
    expect(sources).toHaveBeenLastCalledWith({ src: LOCAL, type: 'video/mp4' });
    expect(player.error()).toBeNull();

    act(() => { player.trigger('loadedmetadata'); });
    expect(currentTime).toHaveBeenLastCalledWith(42);
    expect(refreshMedia).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('refreshes the content once the saved file fails, then streams again', async () => {
    refreshMedia.mockResolvedValue({ status: 'refreshed', playable: true });
    const { onError, sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    breakPlayback();

    await waitFor(() =>
      expect(sources).toHaveBeenLastCalledWith({ src: REMOTE, type: 'video/mp4' }),
    );
    expect(refreshMedia).toHaveBeenCalledExactlyOnceWith('onlyfans', 7);
    expect(onError).not.toHaveBeenCalled();

    breakPlayback();
    expect(onError).toHaveBeenCalledOnce();
    expect(refreshMedia).toHaveBeenCalledOnce();
  });

  it.each([
    ['locked', /none of your accounts can open it/],
    ['no_account', /none of your accounts can fetch it/],
  ] as const)('says why when the refresh answers %s', async (status, message) => {
    refreshMedia.mockResolvedValue({ status, playable: false });
    const { player, onError, breakPlayback } = await renderPlayer();
    breakPlayback();
    breakPlayback();

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(player.error()?.message).toMatch(message);
  });

  it('reports the error when the refresh request itself fails', async () => {
    refreshMedia.mockRejectedValue(new Error('offline'));
    const { player, onError, breakPlayback } = await renderPlayer();
    breakPlayback();
    breakPlayback();

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(player.error()?.message).toMatch(/asking the site for it again failed/);
  });

  it('leaves other URLs alone', async () => {
    const { player, onError, breakPlayback } = await renderPlayer('https://cdn.example.test/a.mp4');
    expect(sourceUrl(player)).toBe('https://cdn.example.test/a.mp4');
    breakPlayback();
    expect(onError).toHaveBeenCalledOnce();
    expect(refreshMedia).not.toHaveBeenCalled();
  });
});
