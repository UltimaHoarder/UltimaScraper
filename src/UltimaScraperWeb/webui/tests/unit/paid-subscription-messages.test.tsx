import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAuthList } from '../../src/api/auths';
import { createJob } from '../../src/api/jobs';
import type { AuthCredential } from '../../src/api/types/auths';
import { ManageAuthModal } from '../../src/features/auths/components/ManageAuthModal';
import { useAuthsPageController } from '../../src/features/auths/hooks/useAuthsPageController';
import { canScrapePaidSubscriptionMessages } from '../../src/shared/lib/sites';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/auths', () => ({
  deleteAuth: vi.fn(),
  getAuthList: vi.fn(),
  parseAuthJson: vi.fn(),
  parseCurl: vi.fn(),
  testAuth: vi.fn(),
  toggleAuthStatus: vi.fn(),
  updateAuth: vi.fn(),
}));

vi.mock('../../src/api/jobs', () => ({
  createJob: vi.fn(),
}));

vi.mock('../../src/api/network', () => ({
  listProxies: vi.fn().mockResolvedValue([]),
}));

const mockGetAuthList = vi.mocked(getAuthList);
const mockCreateJob = vi.mocked(createJob);

function authFor(site: string): AuthCredential {
  return {
    id: 42,
    site,
    user_id: 1234,
    username: 'tester',
    active: true,
    status: 'valid',
    proxy_id: null,
    spend: false,
    spender_type: 'all',
    cookie_preview: '',
    user_agent_preview: '',
    has_authorization: false,
    created_at: null,
    updated_at: null,
  } as unknown as AuthCredential;
}

function renderModal(site: string, onScrape = vi.fn(), isScraping = false) {
  renderWithProviders(
    <ManageAuthModal
      auth={authFor(site)}
      onClose={vi.fn()}
      onSave={vi.fn()}
      isSaving={false}
      onTest={vi.fn()}
      onUpdateSubscriptions={vi.fn()}
      onScrapePaidContent={vi.fn()}
      onScrapePaidSubscriptionMessages={onScrape}
      onVerifyAge={vi.fn()}
      onVerifyIdentity={vi.fn()}
      isUpdatingSubscriptions={false}
      isScrapingPaidContent={false}
      isScrapingPaidSubscriptionMessages={isScraping}
    />,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
  return onScrape;
}

describe('Scrape Paid Subscription Messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuthList.mockResolvedValue({ success: true, total: 0, auths: [] } as unknown as Awaited<
      ReturnType<typeof getAuthList>
    >);
  });

  it('is offered only where the site lists expired subscriptions', () => {
    expect(canScrapePaidSubscriptionMessages('onlyfans')).toBe(true);
    expect(canScrapePaidSubscriptionMessages('Fansly')).toBe(true);
    expect(canScrapePaidSubscriptionMessages('darkfans')).toBe(true);
    expect(canScrapePaidSubscriptionMessages('privacy')).toBe(false);
    expect(canScrapePaidSubscriptionMessages('loyalfans')).toBe(false);
    expect(canScrapePaidSubscriptionMessages(undefined)).toBe(false);
  });

  it('shows the action next to Scrape Paid Content and runs it', () => {
    const onScrape = renderModal('onlyfans');
    expect(screen.getByRole('button', { name: /Scrape Paid Content/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Scrape Paid Subscription Messages/ }));
    expect(onScrape).toHaveBeenCalledTimes(1);
  });

  it('disables the action while it is queueing', () => {
    renderModal('fansly', vi.fn(), true);
    const queueing = screen
      .getAllByRole('button', { name: /Queueing/ })
      .map((button) => (button as HTMLButtonElement).disabled);
    expect(queueing).toEqual([true]);
  });

  it('hides the action for Privacy auths', () => {
    renderModal('privacy');
    expect(screen.getByRole('button', { name: /Scrape Paid Content/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Paid Subscription Messages/ })).toBeNull();
  });

  it('queues one paid subscription messages task for the account', async () => {
    mockCreateJob.mockResolvedValue({} as Awaited<ReturnType<typeof createJob>>);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useAuthsPageController(), { wrapper });

    act(() => result.current.handleScrapePaidSubscriptionMessagesForAuth(authFor('OnlyFans')));
    expect(result.current.scrapingPaidSubscriptionMessagesKey).not.toBeNull();

    await waitFor(() => expect(mockCreateJob).toHaveBeenCalledTimes(1));
    expect(mockCreateJob.mock.calls[0][0]).toEqual({
      job_name: 'Scrape Paid Subscription Messages (OnlyFans #1234)',
      tasks: [
        {
          task_type: 'scrape_paid_subscription_messages',
          params: { site: 'OnlyFans', auth_id: 1234, download_media: true },
        },
      ],
      created_by: 'webui',
    });
    await waitFor(() => expect(result.current.scrapingPaidSubscriptionMessagesKey).toBeNull());
    expect(result.current.refreshMessage).toBe(
      'Queued paid subscription messages scrape for OnlyFans auth #1234.',
    );
  });
});
