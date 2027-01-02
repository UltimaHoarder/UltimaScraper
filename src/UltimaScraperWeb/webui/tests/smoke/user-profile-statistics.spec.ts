import { expect, test } from '@playwright/test';
import { installApiMocks, installStatisticsActivityMocks, seedConfiguredApp } from './helpers';

test('the user profile statistics tab charts posts and saved snapshots', async ({ page }) => {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await installStatisticsActivityMocks(page);
  const activityRequest = page.waitForRequest('**/api/v1/statistics/activity?*');
  await page.route('**/api/v1/database/users/123/history?*', (route) => route.fulfill({
    json: {
      success: true,
      total: 2,
      snapshots: [2, 1].map((id) => ({
        id, user_id: 123, name: null, username: 'alice', about: null, header: null, avatar: null,
        post_count: id * 10, media_count: id * 20, image_count: id * 12, video_count: id * 8, audio_count: 0, price: 5,
        fans_count: 0, following_count: 0, subscriber_count: id * 3, archived_post_count: 0,
        private_archived_post_count: 0, created_at: `2024-0${id}-01T00:00:00Z`, site: 'onlyfans',
      })),
    },
  }));

  await page.goto('/users/123?site=onlyfans');
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();

  await expect(page).toHaveURL(/tab=statistics/);
  const activity = new URL((await activityRequest).url()).searchParams;
  expect([activity.get('metric'), activity.get('user_id'), activity.get('site')]).toEqual(['posts', '123', 'onlyfans']);
  await expect(page.getByRole('heading', { name: 'Posts over time' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Profile history' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Media mix' })).toBeVisible();
  await expect(page.getByText('2 snapshots', { exact: false })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Profile history' })).toBeVisible();
});
