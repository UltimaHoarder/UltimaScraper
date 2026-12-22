import videojs from 'video.js';
import type Player from 'video.js/dist/types/player';
import { getPersistedQuality, setPersistedQuality, type VideoQuality } from './videoPlayerStorage';

interface Rendition {
  id?: string;
  attributes?: { BANDWIDTH?: number; RESOLUTION?: { height?: number } };
  disabled?: boolean;
  excludeUntil?: number;
}

/** video.js's streaming engine: `this` in a selector. */
interface Vhs {
  playlists: { main?: { playlists: Rendition[] } };
  representations?: () => { id: string; enabled: (value: boolean) => void }[];
}

type Selector = (this: Vhs) => Rendition | null | undefined;

const engine = (videojs as unknown as { Vhs: { STANDARD_PLAYLIST_SELECTOR: Selector } }).Vhs;
// Follows the connection and the player's size.
const selectAutomatically = engine.STANDARD_PLAYLIST_SELECTOR;

const heightOf = (item: Rendition) => item.attributes?.RESOLUTION?.height ?? 0;
const bandwidthOf = (item: Rendition) => item.attributes?.BANDWIDTH ?? 0;

/** Best first. */
const ranked = (items: Rendition[]) =>
  [...items].sort((a, b) => heightOf(b) - heightOf(a) || bandwidthOf(b) - bandwidthOf(a));

/** The chosen quality, or the next lower one when the video doesn't have it. */
function pickQuality(items: Rendition[], quality: VideoQuality): Rendition | undefined {
  const best = ranked(items);
  if (typeof quality !== 'number') return best[0];
  return best.find((item) => heightOf(item) <= quality) ?? best.at(-1);
}

const selectQuality: Selector = function selectQuality() {
  const quality = getPersistedQuality();
  if (quality === 'auto') return selectAutomatically.call(this);
  const all = this.playlists.main?.playlists ?? [];
  // One that failed to load is set aside for a while.
  const usable = all.filter((item) => !item.disabled && !((item.excludeUntil ?? 0) > Date.now()));
  return pickQuality(usable.length > 0 ? usable : all, quality);
};

// Replaced here because video.js ignores the per-source option for it.
engine.STANDARD_PLAYLIST_SELECTOR = selectQuality;

function engineOf(player: Player): Vhs | undefined {
  // The argument only stops video.js from warning about using its internals.
  return (player.tech(true) as unknown as { vhs?: Vhs } | undefined)?.vhs;
}

/** Plays on in the chosen quality, from the same position. */
function applyQuality(player: Player): void {
  const vhs = engineOf(player);
  const next = vhs && selectQuality.call(vhs);
  const target = next && vhs.representations?.().find((item) => item.id === next.id);
  // The change can reopen the video, and that would start a paused one again.
  if (target) player.autoplay(false);
  // Turning one back on is what makes video.js change to it.
  target?.enabled(false);
  target?.enabled(true);
}

function qualityLabel(item: Rendition, isBest: boolean): string {
  const name = isBest ? 'Original' : `${heightOf(item)}p`;
  const megabits = bandwidthOf(item) / 1e6;
  return megabits > 0 ? `${name} (${megabits.toFixed(1)} Mbps)` : name;
}

// video.js types its registered components as plain Component classes.
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyComponent = new (...args: any[]) => any;
const MenuButton = videojs.getComponent('MenuButton') as unknown as AnyComponent;
const MenuItem = videojs.getComponent('MenuItem') as unknown as AnyComponent;

class QualityItem extends MenuItem {
  handleClick(): void {
    setPersistedQuality(this.options_.quality);
    applyQuality(this.player_);
    this.options_.onChosen();
  }
}

/** Lists a video's qualities; hidden while there is nothing to choose. */
class QualityButton extends MenuButton {
  constructor(player: Player, options: object) {
    super(player, options);
    this.controlText('Quality');
    this.menuButton_.controlText('Quality');
    this.on(player, ['loadstart', 'loadedmetadata'], () => this.update());
  }

  close(): boolean {
    if (!this.buttonPressed_) return false;
    this.unpressButton();
    this.menuButton_.focus();
    return true;
  }

  buildCSSClass(): string {
    return `vjs-quality-button ${super.buildCSSClass()}`;
  }

  buildWrapperCSSClass(): string {
    return `vjs-quality-button ${super.buildWrapperCSSClass()}`;
  }

  createItems(): unknown[] {
    const found = ranked(engineOf(this.player_)?.playlists?.main?.playlists ?? []);
    const heights = new Set<number>();
    const qualities = found.filter((item) => {
      const isNew = !heights.has(heightOf(item));
      heights.add(heightOf(item));
      return isNew;
    });
    if (qualities.length < 2) return [];

    const quality = getPersistedQuality();
    const current = quality === 'auto' ? undefined : pickQuality(qualities, quality);
    const item = (value: VideoQuality, label: string, selected: boolean) =>
      new QualityItem(this.player_, {
        label, quality: value, selected, selectable: true, onChosen: () => this.update(),
      });
    return [
      ...qualities.map((entry, index) => item(
        index === 0 ? 'best' : heightOf(entry),
        qualityLabel(entry, index === 0),
        entry === current,
      )),
      item('auto', 'Auto', quality === 'auto'),
    ];
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

videojs.registerComponent('QualityButton', QualityButton as never);

/** Closes the menu; false when it wasn't open. */
export function closeQualityMenu(player: Player): boolean {
  const button = player.getDescendant('ControlBar', 'QualityButton');
  return button instanceof QualityButton && button.close();
}

/** Adds the quality menu left of the full-screen button. */
export function addQualityButton(player: Player): void {
  const bar = player.getChild('ControlBar');
  if (!bar) return;
  const names = bar.children().map((child) => (child as { name?: () => string }).name?.());
  const before = names.findIndex((name) => name === 'PictureInPictureToggle' || name === 'FullscreenToggle');
  bar.addChild('QualityButton', {}, before < 0 ? names.length : before);
}
