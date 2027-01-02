import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type Player from 'video.js/dist/types/player';

import * as mediaApi from '../../src/api/media';
import type { MediaRefreshStatus } from '../../src/api/types/media';
import { VideoPlayer } from '../../src/components/VideoPlayer';
import { renderWithProviders } from './testUtils';

const STREAM = 'http://localhost:3000/b/nas/api/v1/media/stream/onlyfans/7';
const REMOTE = `${STREAM}?remote_only=true`;
const LOCAL = `${STREAM}?local_only=true`;

function sourceUrl(player: Player): string {
  return (player.currentSource() as unknown as { src: string }).src;
}

async function renderPlayer(src = STREAM, isProtected = false) {
  let player: Player | null = null;
  let sources: MockInstance | null = null;
  const onError = vi.fn();
  renderWithProviders(
    <VideoPlayer
      src={src}
      onReady={(ready) => {
        player = ready;
        sources = vi.spyOn(ready, 'src');
        // jsdom can't open a manifest.
        if (isProtected) sources.mockImplementation(() => undefined);
      }}
      onError={onError}
    />,
  );
  await waitFor(() => expect(sources).toHaveBeenCalledOnce(), { timeout: 3000 });
  const ready = player as unknown as Player;
  const breakPlayback = () => act(() => { ready.error(3); });
  const first = sources as unknown as MockInstance;
  const firstSource = first.mock.calls[0][0] as unknown;
  first.mockClear();
  return { player: ready, onError, sources: first, firstSource, breakPlayback };
}

const expectSource = (sources: MockInstance, src: string) =>
  waitFor(() => expect(sources).toHaveBeenLastCalledWith({ src, type: 'video/mp4' }));

describe('VideoPlayer sources', () => {
  let refreshMedia: MockInstance<typeof mediaApi.refreshMedia>;
  let checkMediaFile: MockInstance<typeof mediaApi.checkMediaFile>;
  let getMediaSource: MockInstance<typeof mediaApi.getMediaSource>;

  beforeEach(() => {
    refreshMedia = vi
      .spyOn(mediaApi, 'refreshMedia')
      .mockRejectedValue(new Error('unexpected refresh'));
    checkMediaFile = vi
      .spyOn(mediaApi, 'checkMediaFile')
      .mockResolvedValue({ status: 'ok', damaged_at_seconds: null, repairing: false });
    getMediaSource = vi
      .spyOn(mediaApi, 'getMediaSource')
      .mockResolvedValue({ drm: false, saved: true });
    // jsdom plays nothing, and video.js reports that as an error of its own.
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
  });

  it('streams first, then plays the saved file from the same position', async () => {
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    expect(sourceUrl(player)).toBe(REMOTE);

    const currentTime = vi.spyOn(player, 'currentTime').mockReturnValue(42);
    breakPlayback();
    await expectSource(sources, LOCAL);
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
    await expectSource(sources, LOCAL);
    breakPlayback();
    await expectSource(sources, REMOTE);
    expect(refreshMedia).toHaveBeenCalledExactlyOnceWith('onlyfans', 7);
    expect(onError).not.toHaveBeenCalled();

    breakPlayback();
    expect(onError).toHaveBeenCalledOnce();
    expect(refreshMedia).toHaveBeenCalledOnce();
  });

  it.each([
    ['locked', /none of your accounts has access to it/],
    ['deleted', /no longer has the post or message it was in\. It was probably deleted/],
    ['signed_out', /refused your account's login/],
    ['unclear', /didn't say why/],
    ['failed', /asking the site for it again failed\. Try again/],
    ['a status from a newer backend' as MediaRefreshStatus, /didn't say why/],
    ['no_account', /none of your accounts can fetch it/],
  ] satisfies [MediaRefreshStatus, RegExp][])('says why when the refresh answers %s', async (status, message) => {
    refreshMedia.mockResolvedValue({ status, playable: false });
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    await expectSource(sources, LOCAL);
    breakPlayback();

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(player.error()?.message).toMatch(message);
  });

  it('reports the error when the refresh request itself fails', async () => {
    refreshMedia.mockRejectedValue(new Error('offline'));
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    await expectSource(sources, LOCAL);
    breakPlayback();

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(player.error()?.message).toMatch(/asking the site for it again failed/);
  });

  it('checks the saved file once while the stream plays', async () => {
    const { player, sources } = await renderPlayer();
    expect(checkMediaFile).not.toHaveBeenCalled();
    act(() => { player.trigger('playing'); });
    act(() => { player.trigger('playing'); });
    expect(checkMediaFile).toHaveBeenCalledExactlyOnceWith('onlyfans', 7);
    expect(sources).not.toHaveBeenCalled();
  });

  it('plays a file it knows is damaged only when nothing else works', async () => {
    checkMediaFile.mockResolvedValue({ status: 'damaged', damaged_at_seconds: 257.1, repairing: false });
    refreshMedia.mockResolvedValue({ status: 'refreshed', playable: true });
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    await expectSource(sources, REMOTE);
    expect(refreshMedia).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();

    breakPlayback();
    await expectSource(sources, LOCAL);
    expect(sources).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toBe('Your saved copy is damaged from 4:17.');
    expect(onError).not.toHaveBeenCalled();

    breakPlayback();
    expect(onError).toHaveBeenCalledOnce();
    expect(player.error()?.message).toBe(
      'Your saved copy is damaged from 4:17, and it did not play from the site either.',
    );
  });

  it('asks the site straight away when there is no saved file', async () => {
    checkMediaFile.mockResolvedValue({ status: 'missing', damaged_at_seconds: null, repairing: false });
    refreshMedia.mockResolvedValue({ status: 'locked', playable: false });
    const { player, onError, sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(sources).not.toHaveBeenCalled();
    expect(player.error()?.message).toMatch(/^You have no saved copy of this video, and none/);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('offline'))],
    ['hangs', () => new Promise<never>(() => {})],
  ])('streams as usual when asking what is on record %s', async (_how, answer) => {
    getMediaSource.mockImplementation(answer);
    const { firstSource } = await renderPlayer();
    expect(firstSource).toEqual({ src: REMOTE, type: 'video/mp4' });
  });

  it('does not wait for a slow check before playing the file', async () => {
    checkMediaFile.mockReturnValue(new Promise(() => {}));
    const { sources, breakPlayback } = await renderPlayer();
    breakPlayback();
    await waitFor(
      () => expect(sources).toHaveBeenLastCalledWith({ src: LOCAL, type: 'video/mp4' }),
      { timeout: 3000 },
    );
  });

  describe('with a protected video that was not downloaded', () => {
    const MANIFEST = 'http://localhost:3000/api/v1/media/drm/onlyfans/7/manifest.mpd';

    beforeEach(() => {
      checkMediaFile.mockResolvedValue({
        status: 'missing', damaged_at_seconds: null, repairing: false, drm: true,
      });
      getMediaSource.mockResolvedValue({ drm: true, saved: false });
      vi.spyOn(mediaApi, 'getDrmManifestUrl').mockReturnValue(MANIFEST);
      vi.spyOn(mediaApi, 'getDrmLicenseUrl').mockReturnValue('/license');
    });

    it('plays it through the protected routes, and refreshes when that fails', async () => {
      vi.spyOn(mediaApi, 'browserSupportsWidevine').mockReturnValue(true);
      refreshMedia.mockResolvedValue({ status: 'refreshed', playable: true });
      const { onError, sources, firstSource, breakPlayback } = await renderPlayer(STREAM, true);
      const protectedSource = expect.objectContaining({
        src: MANIFEST,
        type: 'application/dash+xml',
        keySystems: { 'com.widevine.alpha': expect.objectContaining({ url: '/license' }) },
      });
      // Neither the stream nor the disk is tried: neither can have it.
      expect(firstSource).toEqual(protectedSource);
      expect(refreshMedia).not.toHaveBeenCalled();

      breakPlayback();
      await waitFor(() => expect(sources).toHaveBeenCalledOnce());
      expect(refreshMedia).toHaveBeenCalledOnce();
      expect(sources).toHaveBeenLastCalledWith(protectedSource);
      expect(onError).not.toHaveBeenCalled();
    });

    it('still plays the saved file first when there is one', async () => {
      vi.spyOn(mediaApi, 'browserSupportsWidevine').mockReturnValue(true);
      getMediaSource.mockResolvedValue({ drm: true, saved: true });
      checkMediaFile.mockResolvedValue({
        status: 'ok', damaged_at_seconds: null, repairing: false, drm: true,
      });
      const { firstSource, sources, breakPlayback } = await renderPlayer(STREAM, true);
      expect(firstSource).toEqual({ src: REMOTE, type: 'video/mp4' });
      breakPlayback();
      await expectSource(sources, LOCAL);
    });

    it('says so when the browser cannot play it', async () => {
      vi.spyOn(mediaApi, 'browserSupportsWidevine').mockReturnValue(false);
      const { player, onError, breakPlayback } = await renderPlayer();
      breakPlayback();
      await waitFor(() => expect(onError).toHaveBeenCalledOnce());
      expect(player.error()?.message).toMatch(/this browser can't play the site's protected one/);
      expect(refreshMedia).not.toHaveBeenCalled();
    });
  });

  it('leaves other URLs alone', async () => {
    const { player, onError, breakPlayback } = await renderPlayer('https://cdn.example.test/a.mp4');
    expect(sourceUrl(player)).toBe('https://cdn.example.test/a.mp4');
    breakPlayback();
    expect(onError).toHaveBeenCalledOnce();
    expect(refreshMedia).not.toHaveBeenCalled();
  });
});
