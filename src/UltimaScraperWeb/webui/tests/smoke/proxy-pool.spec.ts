import { expect, test, type Page } from '@playwright/test';
import { backendPath, installApiMocks, seedConfiguredApp } from './helpers';

const LONG = 'http://residential-gateway-with-a-very-long-hostname.proxy-provider.example:31280';

const proxies = [
  { id: LONG, url: LONG, username: 'pool-user', enabled: true, max_connections: 32, group: 'Residential', assigned_auths: [1] },
  { id: 'http://proxy2.example:8080', url: 'http://proxy2.example:8080', username: null, enabled: true, max_connections: 16, group: 'Residential', assigned_auths: [] },
  { id: 'http://proxy3.example:8080', url: 'http://proxy3.example:8080', username: null, enabled: true, max_connections: 16, group: 'Datacenter with a long group name', assigned_auths: [] },
  { id: 'http://proxy4.example:8080', url: 'http://proxy4.example:8080', username: null, enabled: true, max_connections: 16, group: null, assigned_auths: [] },
];

const pooledAuth = {
  id: 1, site: 'onlyfans', username: 'pooled-account', user_id: 1001, status: 'ok', active: true,
  last_tested_at: null, created_at: null, cookie_preview: null, has_authorization: false, user_agent_preview: null,
  proxy_id: LONG, proxy_ids: [LONG, 'http://proxy2.example:8080', 'http://proxy4.example:8080'],
  proxy_groups: ['Residential', 'Datacenter with a long group name'],
  worker_shard: 0, is_age_verified: true, age_verification_required: false, spend: false, spender_type: null,
};

async function setup(page: Page) {
  await seedConfiguredApp(page, { theme: 'ultima-atlas' });
  await installApiMocks(page);
  await page.route((url) => ['/api/v1/proxies/', '/api/v1/proxies'].includes(backendPath(url)), (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: proxies }) : route.fallback());
  await page.route((url) => ['/api/v1/auths/', '/api/v1/auths'].includes(backendPath(url)), (route) =>
    route.fulfill({ json: { success: true, total: 1, error: null, auths: [pooledAuth] } }));
  await page.routeWebSocket(/\/ws\//, () => {});
}

async function expectNoSidewaysScroll(page: Page, selector: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const overflow = await page.locator(selector).first().evaluate((node) => {
    const offenders: string[] = [];
    for (const element of [node, ...node.querySelectorAll('*')]) {
      // Clipped text (an ellipsis) is fine; a box that scrolls sideways is not.
      const scrolls = ['auto', 'scroll'].includes(getComputedStyle(element).overflowX);
      if (scrolls && element.scrollWidth > element.clientWidth + 1) {
        offenders.push(`${element.tagName}.${element.className}`);
      }
    }
    const rect = node.getBoundingClientRect();
    return { offenders, right: rect.right, viewport: innerWidth };
  });
  expect(overflow.offenders).toEqual([]);
  expect(overflow.right).toBeLessThanOrEqual(overflow.viewport + 1);
}

for (const width of [600, 800, 1200]) {
  test(`the proxy pool fits without sideways scrolling at ${width}px`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'Widths are set by the test itself.');
    await page.setViewportSize({ width, height: 1000 });
    await setup(page);
    await page.goto('/auths');

    const row = page.getByRole('row', { name: /@pooled-account/ });
    // The Proxy column folds away at some widths; the cell is still rendered.
    await expect(row.getByText('+4')).toBeAttached();
    await expectNoSidewaysScroll(page, '.atlas-main');

    await page.getByRole('button', { name: 'Manage', exact: true }).first().click();
    const picker = page.locator('.manage-auth-modal .proxy-pool');
    await expect(picker.getByText('Primary')).toBeVisible();
    await expect(picker.getByRole('listitem')).toHaveCount(3);
    await expect(picker.getByText(/several IPs at once/)).toBeVisible();
    await picker.scrollIntoViewIfNeeded();
    await expectNoSidewaysScroll(page, '.manage-auth-modal');
    await page.screenshot({ path: info.outputPath(`proxy-pool-manage-${width}.png`), fullPage: false });
    await page.locator('.manage-auth-modal .modal-close').click();

    await page.getByRole('button', { name: /Add Account/ }).first().click();
    const addPicker = page.locator('.curl-modal .proxy-pool');
    await expect(addPicker.getByText('🌐 Direct connection')).toBeVisible();
    await addPicker.getByRole('combobox', { name: 'Add proxy' }).selectOption(LONG);
    await expect(addPicker.getByText('Primary')).toBeVisible();
    await expectNoSidewaysScroll(page, '.curl-modal');
    await page.screenshot({ path: info.outputPath(`proxy-pool-add-${width}.png`), fullPage: false });
  });
}
