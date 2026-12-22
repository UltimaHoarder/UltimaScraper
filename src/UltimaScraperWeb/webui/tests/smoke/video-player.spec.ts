import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { installApiMocks, seedConfiguredApp } from './helpers';

test('content-tab video opens and loads in the lightbox', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await page.route('**/api/v1/database/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        total: 1,
        page: 1,
        page_size: 20,
        content: [{
          id: 1,
          user_id: 123,
          username: 'onlyfans',
          content_type: 'post',
          text: 'Video smoke test',
          price: 0,
          paid: true,
          deleted: false,
          archived: false,
          media_count: 1,
          media: [{
            id: 1,
            category: 'video',
            preview: false,
            duration: 1.2,
            thumb_url: null,
            local_url: null,
          }],
          expires_at: null,
          created_at: '2026-08-06T00:00:00Z',
          site: 'onlyfans',
        }],
      }),
    });
  });
  await page.route('**/api/v1/media/stream/onlyfans/1**', async (route) => {
    const fixture = path.join(
      process.cwd(),
      'node_modules/@videojs/vhs-utils/test/fixtures/formats/mp4/avc1.4d401e,aac.mp4',
    );
    await route.fulfill({
      status: 200,
      contentType: 'video/mp4',
      body: fs.readFileSync(fixture),
    });
  });

  await page.goto('/users/123?site=onlyfans&source=content&tab=content');
  await page.locator('.content-card-media-item').click();

  await expect(page.locator('.cc-lightbox-overlay')).toBeVisible();
  await expect(page.locator('.cc-lightbox-media[data-media-category="video"]')).toBeVisible();
  await expect(page.locator('.cc-lightbox-media .video-js')).toBeVisible();
  await expect.poll(
    async () => page.locator('.cc-lightbox-media .vjs-tech').evaluate(
      (video: HTMLVideoElement) => video.currentSrc,
    ),
  ).toContain('/api/v1/media/stream/onlyfans/1');
  await expect(page.locator('.cc-lightbox-media .video-js')).not.toHaveClass(/vjs-error/);
});

const FIXTURE = path.join(
  process.cwd(),
  'node_modules/@videojs/vhs-utils/test/fixtures/formats/mp4/avc1.4d401e,aac.mp4',
);
const readyState = (page: Page) =>
  page.locator('.vjs-tech').evaluate((video: HTMLVideoElement) => video.readyState);

test('a file known to be damaged plays only when the site has nothing', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  const requests: string[] = [];
  await page.route('**/api/v1/media/stream/onlyfans/1?**', async (route) => {
    const local = new URL(route.request().url()).searchParams.has('local_only');
    const source = local ? 'local' : 'remote';
    if (requests.at(-1) !== source) requests.push(source);
    await route.fulfill(local
      ? { status: 200, contentType: 'video/mp4', body: fs.readFileSync(FIXTURE) }
      : { status: 404, json: { detail: 'No playable link' } });
  });
  await page.route('**/api/v1/media/check/onlyfans/1', (route) =>
    route.fulfill({ json: { status: 'damaged', damaged_at_seconds: 257.1, repairing: false } }));
  await page.route('**/api/v1/media/refresh/onlyfans/1', async (route) => {
    requests.push('refresh');
    await route.fulfill({ json: { status: 'locked', playable: false } });
  });

  await page.goto('/media/video/onlyfans/1');
  const notice = page.locator('.video-player-notice');
  await expect(notice).toHaveText('Your saved copy is damaged from 4:17.');
  expect(requests).toEqual(['remote', 'refresh', 'local']);
  await expect.poll(() => readyState(page)).toBeGreaterThan(0);
  await expect(page.locator('.video-js')).not.toHaveClass(/vjs-error/);
  await expect(page.locator('.video-js .video-player-notice')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('notice.png') });
});

test('a damaged saved file is checked while the stream keeps playing', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  const sources = new Set<string>();
  let checks = 0;
  await page.route('**/api/v1/media/stream/onlyfans/1?**', async (route) => {
    sources.add(new URL(route.request().url()).search);
    await route.fulfill({ status: 200, contentType: 'video/mp4', body: fs.readFileSync(FIXTURE) });
  });
  await page.route('**/api/v1/media/check/onlyfans/1', async (route) => {
    checks += 1;
    await route.fulfill({ json: { status: 'damaged', damaged_at_seconds: 257.1, repairing: true } });
  });

  await page.goto('/media/video/onlyfans/1');
  await expect.poll(() => readyState(page)).toBeGreaterThan(0);
  await page.locator('.vjs-tech').evaluate((video: HTMLVideoElement) => {
    video.muted = true;
    return video.play();
  });
  await expect.poll(() => checks).toBe(1);
  expect([...sources]).toEqual(['?remote_only=true']);
  await expect(page.locator('.video-player-notice')).toHaveCount(0);
  await expect(page.locator('.video-js')).not.toHaveClass(/vjs-error/);
});

test('a damaged saved file is replaced by a refreshed stream', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await page.route('**/api/v1/media/check/onlyfans/1', (route) =>
    route.fulfill({ json: { status: 'ok', damaged_at_seconds: null, repairing: false } }));
  const requests: string[] = [];
  let refreshed = false;
  await page.route('**/api/v1/media/stream/onlyfans/1?**', async (route) => {
    const source = new URL(route.request().url()).searchParams.has('local_only')
      ? 'local'
      : 'remote';
    if (requests.at(-1) !== source) requests.push(source);
    if (source === 'local') {
      await route.fulfill({ status: 200, contentType: 'video/mp4', body: 'damaged' });
    } else if (refreshed) {
      await route.fulfill({
        status: 200,
        contentType: 'video/mp4',
        body: fs.readFileSync(path.join(
          process.cwd(),
          'node_modules/@videojs/vhs-utils/test/fixtures/formats/mp4/avc1.4d401e,aac.mp4',
        )),
      });
    } else {
      await route.fulfill({ status: 404, json: { detail: 'No playable link' } });
    }
  });
  await page.route('**/api/v1/media/refresh/onlyfans/1', async (route) => {
    requests.push(route.request().method());
    refreshed = true;
    await route.fulfill({ json: { status: 'refreshed', playable: true } });
  });

  await page.goto('/media/video/onlyfans/1');
  await expect.poll(() => requests).toEqual(['remote', 'local', 'POST', 'remote']);
  await expect.poll(
    async () => page.locator('.vjs-tech').evaluate((video: HTMLVideoElement) => video.readyState),
  ).toBeGreaterThan(0);
  await expect(page.locator('.video-js')).not.toHaveClass(/vjs-error/);
});

test('the play button stays hidden while the player changes source', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await page.route('**/api/v1/media/check/onlyfans/1', (route) =>
    route.fulfill({ json: { status: 'ok', damaged_at_seconds: null, repairing: false } }));
  await page.route('**/api/v1/media/stream/onlyfans/1?**', async (route) => {
    const local = new URL(route.request().url()).searchParams.has('local_only');
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await route.fulfill(local
      ? { status: 200, contentType: 'video/mp4', body: fs.readFileSync(FIXTURE) }
      : { status: 404, json: { detail: 'No playable link' } });
  });
  await page.goto('/media/video/onlyfans/1');
  await expect(page.locator('.video-js')).toHaveClass(/vjs-has-started/);
  const shown = await page.evaluate(async () => {
    const button = document.querySelector('.vjs-big-play-button') as HTMLElement;
    const video = document.querySelector('video') as HTMLVideoElement;
    let frames = 0;
    while (video.readyState < 3) {
      if (getComputedStyle(button).display !== 'none') frames += 1;
      await new Promise(requestAnimationFrame);
    }
    return frames;
  });
  // The switch itself may take a frame or two.
  expect(shown).toBeLessThan(6);
});

test('the media modal and the player cover the page, not the card', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  const media = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, category: 'video', preview: false, duration: 60 + index, thumb_url: null, local_url: null,
  }));
  await page.route('**/api/v1/database/content**', (route) => route.fulfill({ json: {
    success: true, total: 1, page: 1, page_size: 20,
    content: [{
      id: 1, user_id: 123, username: 'onlyfans', content_type: 'post', text: 'Twelve videos', price: 0,
      paid: true, deleted: false, archived: false, media_count: 12, media, expires_at: null,
      created_at: '2026-08-06T00:00:00Z', site: 'onlyfans',
    }],
  } }));
  await page.route('**/api/v1/media/stream/onlyfans/**', (route) =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: fs.readFileSync(FIXTURE) }));
  await page.goto('/users/123?site=onlyfans&source=content&tab=content');
  // What the content grid uses to skip cards that are off screen.
  await page.addStyleTag({ content: '.content-card { content-visibility: auto; }' });

  const viewport = page.viewportSize()!;
  const viewAll = page.getByRole('button', { name: 'View all media (12)' });
  await viewAll.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('card.png') });
  await viewAll.click();
  const modal = page.getByRole('dialog', { name: 'All media (12)' });
  const tiles = modal.locator('.content-card-media-item');
  await expect(tiles).toHaveCount(12);
  await expect(modal.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  const boxes = await tiles.evaluateAll((elements) => elements.map((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom };
  }));
  for (const [index, a] of boxes.entries()) {
    for (const b of boxes.slice(index + 1)) {
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
    }
  }
  await page.screenshot({ path: test.info().outputPath('modal.png') });
  await modal.locator('.content-card-media-item').last().click();
  const player = await page.locator('.cc-lightbox-overlay').boundingBox();
  expect(player).toEqual({ x: 0, y: 0, ...viewport });
  await expect(page.locator('.cc-lightbox-counter')).toHaveText('12 / 12');

  await page.keyboard.press('Escape');
  await expect(page.locator('.cc-lightbox-overlay')).toHaveCount(0);
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

const QUALITIES = fileURLToPath(new URL('./fixtures/protected-qualities/', import.meta.url));

/** Opens a protected video in three qualities; returns the files it asks for. */
async function openProtectedVideo(page: Page, delay = 0): Promise<string[]> {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  const files: string[] = [];
  await page.route('**/api/v1/media/source/onlyfans/1', (route) =>
    route.fulfill({ json: { drm: true, saved: false } }));
  await page.route('**/api/v1/media/stream/onlyfans/1?**', (route) => {
    files.push('stream');
    return route.fulfill({ status: 404, json: { detail: 'No playable link' } });
  });
  await page.route('**/api/v1/media/check/onlyfans/1', (route) =>
    route.fulfill({ json: { status: 'missing', damaged_at_seconds: null, repairing: false, drm: true } }));
  // The fixture isn't encrypted, so no licence is asked for.
  await page.route('**/api/v1/media/drm/onlyfans/1/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (name.endsWith('.mpd')) {
      await route.fulfill({
        contentType: 'application/dash+xml', body: fs.readFileSync(`${QUALITIES}video.mpd`),
      });
      return;
    }
    files.push(name);
    const body = fs.readFileSync(QUALITIES + name);
    const [, start, end] = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '') ?? [];
    await new Promise((resolve) => setTimeout(resolve, delay));
    await route.fulfill(start === undefined ? { contentType: 'video/mp4', body } : {
      status: 206,
      contentType: 'video/mp4',
      headers: { 'Content-Range': `bytes ${start}-${end || body.length - 1}/${body.length}` },
      body: body.subarray(Number(start), end ? Number(end) + 1 : undefined),
    });
  });
  await page.addInitScript(() => {
    navigator.requestMediaKeySystemAccess ??= () => Promise.reject(new Error('unused'));
  });
  await page.goto('/media/video/onlyfans/1');
  return files;
}

const position = (page: Page) =>
  page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);
const width = (page: Page) =>
  page.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth);
const qualityButton = (page: Page) => page.getByRole('button', { name: 'Quality' });
const chosen = (page: Page) => page.locator('.vjs-quality-button .vjs-selected .vjs-menu-item-text');

test('a protected video plays in its best quality on a slow connection', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const files = await openProtectedVideo(page, 300);
  await expect.poll(() => position(page), { timeout: 15_000 }).toBeGreaterThan(2);
  expect(await width(page)).toBe(640);
  // Straight from the protected stream, and nothing but the best of it.
  expect([...new Set(files)]).toEqual(['video-stream2.mp4']);
});

for (const [device, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 375, height: 667 },
})) {
  test(`the quality of a protected video can be changed on ${device}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openProtectedVideo(page);
    await expect.poll(() => width(page), { timeout: 15_000 }).toBe(640);
    const video = page.locator('video');
    await video.evaluate((element: HTMLVideoElement) => {
      element.pause();
      element.currentTime = 1;
    });

    await qualityButton(page).click();
    const items = page.locator('.vjs-quality-button .vjs-menu-item-text');
    await expect(items).toHaveText([/^Original \(\d+\.\d Mbps\)$/, /^\d+p \(/, /^\d+p \(/, 'Auto']);
    await expect(chosen(page)).toHaveText(/^Original/);
    for (const item of await items.all()) await expect(item).toBeInViewport({ ratio: 1 });
    const menu = (await page.locator('.vjs-quality-button .vjs-menu-content').boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(viewport.width);
    await page.screenshot({ path: test.info().outputPath(`quality-${device}.png`) });

    const smallest = page.waitForResponse('**/video-stream0.mp4');
    await items.nth(2).click();
    await smallest;
    await expect(chosen(page)).toHaveText(/^\d+p/);
    await page.waitForTimeout(300);
    // It stays paused where it was, and plays on from there.
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    expect(await position(page)).toBeCloseTo(1, 1);
    await video.evaluate((v: HTMLVideoElement) => v.play());
    await expect.poll(() => width(page), { timeout: 10_000 }).toBe(160);
    expect(await position(page)).toBeGreaterThanOrEqual(1);

    // Later videos start with it.
    await page.reload();
    await expect.poll(() => width(page), { timeout: 15_000 }).toBe(160);
  });
}

test('a quality this video lacks becomes the next lower one', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usr_video_player_quality', '300'));
  await openProtectedVideo(page);
  await expect.poll(() => width(page), { timeout: 15_000 }).toBe(320);
  await expect(chosen(page)).toHaveCount(1);
});

test('the quality menu works with the keyboard', async ({ page }) => {
  await openProtectedVideo(page);
  await expect.poll(() => width(page), { timeout: 15_000 }).toBe(640);
  const volume = await page.locator('video').evaluate((v: HTMLVideoElement) => v.volume);
  await qualityButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(qualityButton(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(qualityButton(page)).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(chosen(page)).not.toHaveText(/^Original/);
  await expect.poll(() => width(page), { timeout: 10_000 }).not.toBe(640);
  // The arrows moved through the menu rather than changing the volume.
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.volume)).toBe(volume);
});

test('an ordinary video has no quality menu', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await page.route('**/api/v1/media/stream/onlyfans/1?**', (route) =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: fs.readFileSync(FIXTURE) }));
  await page.goto('/media/video/onlyfans/1');
  await expect.poll(() => readyState(page)).toBeGreaterThan(0);
  await expect(page.locator('.vjs-quality-button.vjs-control')).toBeHidden();
});
