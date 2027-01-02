import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import videojs from 'video.js';
import type Player from 'video.js/dist/types/player';
// @ts-expect-error - videojs-contrib-eme has no bundled types
import eme from 'videojs-contrib-eme';
import 'video.js/dist/video-js.css';
import './VideoPlayer.css';
import {
  browserSupportsWidevine,
  checkMediaFile,
  getDrmLicenseUrl,
  getDrmManifestUrl,
  getMediaSource,
  parseMediaStreamUrl,
  refreshMedia,
  streamUrlFrom,
} from '../api/media';
import type { MediaFileCheckResponse, MediaRefreshStatus } from '../api/types/media';
import {
  getPersistedMuted,
  getPersistedVolume,
  setPersistedMuted,
  setPersistedVolume,
} from './videoPlayerStorage';
import { addQualityButton, closeQualityMenu } from './videoQuality';

export interface VideoPlayerProps {
  /**
   * Video source URL. A backend stream URL plays from the site first, then
   * from the file on disk, then from the site again once the backend has
   * refreshed the media's post or message. A file known to be damaged is only
   * played when all of that fails. The site's copy of a protected video can't
   * be streamed as a file: it plays from disk first when it was downloaded,
   * and straight from the protected stream when it wasn't.
   */
  src?: string;
  /** MIME type, when it is known by the caller. */
  type?: string;
  /** Show player controls. */
  controls?: boolean;
  /** Autoplay on mount. */
  autoplay?: boolean;
  /** Start muted. */
  muted?: boolean;
  /** Poster / thumbnail image URL. */
  poster?: string;
  /** Fluid layout (scales with parent). */
  fluid?: boolean;
  /** Responsive layout. */
  responsive?: boolean;
  /** Preload strategy. */
  preload?: 'auto' | 'metadata' | 'none';
  /** Additional CSS class on the wrapper div. */
  className?: string;
  /** Callback when player is ready. */
  onReady?: (player: Player) => void;
  /** Callback on playback error, once every source has failed. */
  onError?: (error: unknown) => void;
  /** Enable player-surface arrow fallback and Ctrl+Arrow navigation callbacks. */
  /** Enable player-surface arrow fallback, number scrubbing, and Ctrl+Arrow navigation callbacks. Defaults to true. */
  keyboardShortcuts?: boolean;
  /** Move to the previous video from the surrounding media collection. */
  onPrevious?: () => void;
  /** Move to the next video from the surrounding media collection. */
  onNext?: () => void;
}

// Register the EME plugin once on module load. videojs.registerPlugin tolerates
// repeat registration with the same function reference.
let emeRegistered = false;
function registerEmePlugin(): void {
  if (emeRegistered) return;
  try {
    (videojs as unknown as { registerPlugin: (name: string, plugin: unknown) => void })
      .registerPlugin?.('eme', eme);
  } catch {
    // Already registered — ignore.
  }
  emeRegistered = true;
}

const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

const NOTICE_MS = 10_000;

// Enough for a saved check to arrive; a new one takes as long as the file is big.
const SAVED_CHECK_MS = 1_000;

// What is on record is a quick question; without an answer the usual order works too.
const SOURCE_MS = 1_000;

/** The end of a sentence that starts with describeFile(). */
const REFRESH_FAILURES: Record<MediaRefreshStatus, string> = {
  refreshed: 'and it did not play from the site either.',
  locked: 'and none of your accounts has access to it on the site. '
    + 'If it was reposted for free, scrape the creator and try again.',
  deleted: 'and the site no longer has the post or message it was in. It was probably deleted.',
  signed_out: 'and the site refused your account\'s login. '
    + 'Sign in to the account again, then try again in a few minutes.',
  unclear: 'and the site didn\'t say why it can\'t be opened.',
  no_account: 'and none of your accounts can fetch it from the site.',
  unsupported: 'and this site can\'t be asked for it again.',
  failed: 'and asking the site for it again failed. Try again in a few minutes.',
};

function describeFile(file: MediaFileCheckResponse | null): string {
  if (file?.status === 'missing') return 'You have no saved copy of this video';
  if (file?.status !== 'damaged') return "Your saved copy didn't play";
  const at = Math.floor(file.damaged_at_seconds ?? 0);
  if (at === 0) return 'Your saved copy is damaged';
  const parts = at >= 3600 ? [Math.floor(at / 3600), Math.floor(at / 60) % 60] : [Math.floor(at / 60)];
  const time = [...parts, at % 60]
    .map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, '0')))
    .join(':');
  return `Your saved copy is damaged from ${time}`;
}

/** Shows an error, or clears it with null; video.js's own types allow neither form. */
function setPlayerError(player: Player, error: { code: number; message: string } | null): void {
  (player as unknown as { error: (value: typeof error) => void }).error(error);
}

export function VideoPlayer({
  src,
  type = 'video/mp4',
  controls = true,
  autoplay = false,
  muted = false,
  poster,
  fluid = true,
  responsive = true,
  preload = 'metadata',
  className,
  onReady,
  onError,
  keyboardShortcuts = true,
  onPrevious,
  onNext,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  // Moves to the next source after an error; false when there is none left.
  const nextSourceRef = useRef<(() => boolean) | null>(null);
  const [notice, setNotice] = useState<{ text: string; element: Element } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const wrapperClassName = [
    'video-player-shell',
    fluid ? 'is-fluid' : '',
    responsive ? 'is-responsive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // Create the video.js instance once per mount inside a dedicated container element.
  useEffect(() => {
    const containerEl = containerRef.current;
    if (!containerEl) return;

    registerEmePlugin();

    // Create a video element dynamically so React virtual DOM doesn't conflict
    // with Video.js DOM transformations.
    const videoEl = document.createElement('video-js');
    videoEl.className = 'video-js vjs-big-play-button-centered';
    if (poster) {
      videoEl.setAttribute('poster', poster);
    }
    videoEl.setAttribute('playsinline', '');

    containerEl.appendChild(videoEl);

    const savedVolume = getPersistedVolume();
    const savedMuted = getPersistedMuted();
    const initialMuted = savedMuted !== null ? savedMuted : muted;

    const player = videojs(videoEl, {
      controls,
      autoplay,
      muted: initialMuted,
      preload,
      fluid,
      responsive,
      poster,
      userActions: { hotkeys: true },
    });
    playerRef.current = player;
    addQualityButton(player);

    if (savedVolume !== null) {
      try {
        player.volume(savedVolume);
      } catch {
        // Ignored
      }
    }

    player.on('volumechange', () => {
      if (player.isDisposed()) return;
      const currentVol = player.volume();
      const currentMuted = player.muted();
      if (typeof currentVol === 'number' && !isNaN(currentVol)) {
        setPersistedVolume(currentVol);
      }
      if (typeof currentMuted === 'boolean') {
        setPersistedMuted(currentMuted);
      }
    });

    const playerElement = player.el() as HTMLElement;
    const focusPlayerFromVideo = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest('.vjs-tech') ||
          target.closest('.video-js') ||
          target.closest('.vjs-poster') ||
          target.closest('.vjs-big-play-button'))
      ) {
        playerElement.focus({ preventScroll: true });
      }
    };
    if (playerElement) {
      playerElement.style.width = '100%';
      playerElement.style.height = '100%';
      playerElement.style.minHeight = '240px';
      playerElement.tabIndex = 0;
      playerElement.addEventListener('click', focusPlayerFromVideo, true);
    }

    try {
      (player as unknown as { eme?: () => void }).eme?.();
    } catch (err) {
      console.warn('[VideoPlayer] Protected video is unavailable', err);
    }

    player.on('error', () => {
      // Clearing an error reports a change too.
      if (!player.error() || nextSourceRef.current?.()) return;
      onErrorRef.current?.(player.error());
    });
    player.ready(() => {
      if (player.isDisposed()) return;

      if (savedVolume !== null) {
        try {
          player.volume(savedVolume);
        } catch {
          // Ignored
        }
      }
      if (savedMuted !== null) {
        try {
          player.muted(savedMuted);
        } catch {
          // Ignored
        }
      }

      const readyElement = player.el() as HTMLElement;
      if (readyElement) {
        readyElement.style.width = '100%';
        readyElement.style.height = '100%';
        readyElement.style.minHeight = '240px';
        readyElement.tabIndex = 0;
        if (keyboardShortcuts) {
          readyElement.focus({ preventScroll: true });
        }
      }
      onReady?.(player);
    });

    return () => {
      if (playerRef.current && !playerRef.current.isDisposed()) {
        try {
          playerRef.current.dispose();
        } catch {
          // Ignored
        }
        playerRef.current = null;
      }
      if (containerEl) {
        containerEl.innerHTML = '';
      }
      playerElement.removeEventListener('click', focusPlayerFromVideo, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply / refresh the source whenever inputs change.
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    let cancelled = false;
    const isStale = () => cancelled || player.isDisposed();
    const stream = parseMediaStreamUrl(src);
    let stopWatching = () => {};
    nextSourceRef.current = null;
    let startStream: (() => Promise<void>) | null = null;

    if (src && stream) {
      // Streaming hides a damaged file until the site no longer has the video,
      // so it is checked while the site still might.
      let file: MediaFileCheckResponse | null = null;
      let isProtected = false;
      let check: Promise<void> | null = null;
      const checkFile = () => {
        check ??= checkMediaFile(stream.site, stream.mediaId).then(
          (result) => {
            file = result;
            isProtected = Boolean(result.drm);
          },
          (err) => console.warn('[VideoPlayer] Checking the saved file failed', err),
        );
        return check;
      };
      player.one('playing', () => {
        if (!isStale()) void checkFile();
      });

      // video.js has already paused by the time it reports an error, so
      // player.paused() can't tell whether the video should carry on.
      let wantsPlay = autoplay;
      let switching = false;
      const onPlay = () => { wantsPlay = true; };
      const onPause = () => {
        if (!switching && !player.error()) wantsPlay = false;
      };
      player.on('play', onPlay);
      player.on('pause', onPause);
      stopWatching = () => {
        player.off('play', onPlay);
        player.off('pause', onPause);
      };

      let triedFile = false;
      let triedProtected = false;
      const protectedSource = () => ({
        src: getDrmManifestUrl(stream.site, stream.mediaId),
        type: 'application/dash+xml',
        keySystems: {
          'com.widevine.alpha': {
            url: getDrmLicenseUrl(stream.site, stream.mediaId),
            videoRobustness: 'SW_SECURE_CRYPTO',
            audioRobustness: 'SW_SECURE_CRYPTO',
            persistentState: 'optional',
          },
        },
      });
      const load = (source: 'remote' | 'local', resumeAt: number) => {
        setPlayerError(player, null);
        player.src(source === 'remote' && isProtected
          ? protectedSource()
          : { src: streamUrlFrom(src, source), type });
        player.one('loadedmetadata', () => {
          if (isStale()) return;
          if (resumeAt > 0) player.currentTime(resumeAt);
        });
        // Straight away: until then the player shows its play button.
        if (wantsPlay) void player.play()?.catch(() => {});
      };
      const refresh = async (resumeAt: number) => {
        let status: MediaRefreshStatus = 'failed';
        let playable = false;
        try {
          ({ status, playable } = await refreshMedia(stream.site, stream.mediaId));
        } catch (err) {
          console.warn('[VideoPlayer] Refreshing the media failed', err);
        }
        if (isStale()) return;
        switching = false;
        player.removeClass('vjs-waiting');
        const fail = () => {
          nextSourceRef.current = null;
          setPlayerError(player, {
            code: MEDIA_ERR_SRC_NOT_SUPPORTED,
            message: `${describeFile(file)}, ${REFRESH_FAILURES[status] ?? REFRESH_FAILURES.unclear}`,
          });
        };
        const playDamagedFile = () => {
          if (triedFile || file?.status !== 'damaged') {
            fail();
            return;
          }
          triedFile = true;
          nextSourceRef.current = () => {
            fail();
            return true;
          };
          setNotice({ text: `${describeFile(file)}.`, element: player.el() });
          const damagedAt = file.damaged_at_seconds ?? 0;
          load('local', resumeAt < damagedAt ? resumeAt : 0);
        };
        if (!playable) {
          playDamagedFile();
          return;
        }
        nextSourceRef.current = () => {
          playDamagedFile();
          return true;
        };
        load('remote', resumeAt);
      };

      let resumeAt = 0;
      nextSourceRef.current = () => {
        // Later errors come from the source that is being replaced.
        if (switching) return true;
        switching = true;
        // A source that never started has no position; keep the last one.
        resumeAt = player.currentTime() || resumeAt;
        setPlayerError(player, null);
        player.addClass('vjs-waiting');
        const known = new Promise((resolve) => window.setTimeout(resolve, SAVED_CHECK_MS));
        void Promise.race([checkFile(), known]).then(() => {
          if (isStale()) return;
          const play = (source: 'remote' | 'local') => {
            switching = false;
            player.removeClass('vjs-waiting');
            load(source, resumeAt);
          };
          if (!triedFile && file?.status !== 'damaged' && file?.status !== 'missing') {
            triedFile = true;
            play('local');
            return;
          }
          if (isProtected && !browserSupportsWidevine()) {
            nextSourceRef.current = null;
            setPlayerError(player, {
              code: MEDIA_ERR_SRC_NOT_SUPPORTED,
              message: `${describeFile(file)}, and this browser can't play the site's protected one. `
                + 'Try Chrome, Edge or Firefox on a computer, over HTTPS or on localhost.',
            });
            return;
          }
          if (isProtected && !triedProtected) {
            triedProtected = true;
            play('remote');
            return;
          }
          void refresh(resumeAt);
        });
        return true;
      };

      startStream = async () => {
        const known = await Promise.race([
          getMediaSource(stream.site, stream.mediaId).catch(() => null),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), SOURCE_MS)),
        ]);
        if (isStale()) return;
        if (known?.drm && !known.saved && browserSupportsWidevine()) {
          isProtected = true;
          triedProtected = true;
        }
        load('remote', 0);
      };
    }

    player.ready(() => {
      if (isStale()) return;

      if (poster !== undefined) {
        player.poster(poster);
      }

      if (startStream) {
        void startStream();
        return;
      }

      if (src) {
        // Content stream URLs end in an ID rather than a file extension.
        // Video.js selects a playback tech before it fetches that URL, so it
        // needs an explicit MIME type instead of relying on the response
        // Content-Type. Callers can override the MP4 default when known.
        player.src({ src, type });
      }

      if (autoplay) {
        const playAttempt = player.play();
        if (playAttempt && typeof (playAttempt as Promise<void>).catch === 'function') {
          (playAttempt as Promise<void>).catch(() => {
            // Autoplay may be blocked by browser policy — this is expected.
          });
        }
      }
    });

    return () => {
      cancelled = true;
      if (!player.isDisposed()) stopWatching();
      nextSourceRef.current = null;
      setNotice(null);
    };
  }, [src, type, poster, autoplay]);

  useEffect(() => {
    if (!keyboardShortcuts) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.matches('input, select, textarea, [contenteditable="true"]')
      ) {
        return;
      }

      const player = playerRef.current;
      if (!player || player.isDisposed()) return;

      if (event.ctrlKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onPrevious?.();
        return;
      }
      if (event.ctrlKey && event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onNext?.();
        return;
      }

      // Check if target is player element, inside player element, or player currently has active focus.
      const eventTarget = event.target as Node | null;
      const playerElement = player.el();
      if (!playerElement || !eventTarget) {
        return;
      }

      const isPlayerTarget =
        eventTarget === playerElement ||
        playerElement.contains(eventTarget) ||
        (eventTarget instanceof Element && Boolean(eventTarget.closest('.vjs-tech, .video-js'))) ||
        Boolean(document.activeElement && playerElement.contains(document.activeElement));

      if (!isPlayerTarget) {
        return;
      }

      const menuButton = eventTarget instanceof Element
        ? eventTarget.closest('.vjs-menu-button')
        : null;
      if (event.key === 'Escape') {
        if (closeQualityMenu(player)) {
          // Only the menu closes, not also the window the player is in.
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (menuButton && ['ArrowUp', 'ArrowDown', 'Enter', ' '].includes(event.key)) return;

      // Number keys 0-9 for percentage scrubbing (0% to 90% of duration)
      if (!event.ctrlKey && !event.altKey && !event.metaKey && /^[0-9]$/.test(event.key)) {
        const duration = player.duration();
        if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
          const num = Number(event.key);
          const targetTime = (num / 10) * duration;
          event.preventDefault();
          event.stopImmediatePropagation();
          player.currentTime(targetTime);
          return;
        }
      }

      if (!event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          const currentTime = player.currentTime() ?? 0;
          const duration = player.duration();
          const delta = event.key === 'ArrowLeft' ? -5 : 5;
          const maxTime =
            typeof duration === 'number' && Number.isFinite(duration)
              ? duration
              : Number.POSITIVE_INFINITY;
          event.preventDefault();
          event.stopImmediatePropagation();
          player.currentTime(Math.max(0, Math.min(maxTime, currentTime + delta)));
        } else if (
          event.key === 'j' ||
          event.key === 'J' ||
          event.key === 'l' ||
          event.key === 'L'
        ) {
          const currentTime = player.currentTime() ?? 0;
          const duration = player.duration();
          const delta = event.key === 'j' || event.key === 'J' ? -10 : 10;
          const maxTime =
            typeof duration === 'number' && Number.isFinite(duration)
              ? duration
              : Number.POSITIVE_INFINITY;
          event.preventDefault();
          event.stopImmediatePropagation();
          player.currentTime(Math.max(0, Math.min(maxTime, currentTime + delta)));
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const currentVolume = player.volume() ?? 1;
          const delta = event.key === 'ArrowUp' ? 0.1 : -0.1;
          event.preventDefault();
          event.stopImmediatePropagation();
          player.volume(Math.max(0, Math.min(1, currentVolume + delta)));
        } else if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (player.paused()) {
            void player.play();
          } else {
            player.pause();
          }
        } else if (event.key === 'm' || event.key === 'M') {
          event.preventDefault();
          event.stopImmediatePropagation();
          player.muted(!player.muted());
        } else if (event.key === 'f' || event.key === 'F') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (player.isFullscreen()) {
            void player.exitFullscreen();
          } else {
            void player.requestFullscreen();
          }
        } else if (event.key === 'Home') {
          event.preventDefault();
          event.stopImmediatePropagation();
          player.currentTime(0);
        } else if (event.key === 'End') {
          const duration = player.duration();
          if (typeof duration === 'number' && Number.isFinite(duration)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            player.currentTime(duration);
          }
        }
      }
    };

    // Capture before Video.js stops propagation on player key events.
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [keyboardShortcuts, onNext, onPrevious]);

  return (
    <div data-vjs-player className={className}>
      <div ref={containerRef} className={wrapperClassName} />
      {/* Inside the player's own element, so it shows in full screen too. */}
      {notice && createPortal(
        <p className="video-player-notice" role="status">
          {notice.text}
        </p>,
        notice.element,
      )}
    </div>
  );
}
