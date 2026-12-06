import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ManageAuthModal } from '../../src/features/auths/components/ManageAuthModal';
import type { AuthCredential } from '../../src/api/types/auths';
import { renderWithProviders } from './testUtils';

const mockParseCurl = vi.fn();
const mockParseAuthJson = vi.fn();
const mockListProxies = vi.fn();

vi.mock('../../src/api/auths', () => ({
  parseCurl: (...args: unknown[]) => mockParseCurl(...args),
  parseAuthJson: (...args: unknown[]) => mockParseAuthJson(...args),
}));

vi.mock('../../src/api/network', () => ({
  listProxies: (...args: unknown[]) => mockListProxies(...args),
}));

const sampleAuth: AuthCredential = {
  id: 42,
  site: 'privacy',
  user_id: 900000017,
  username: 'tester',
  active: true,
  status: 'invalid',
  proxy_id: null,
  spend: false,
  spender_type: 'all',
  cookie_preview: 'old_cookie',
  user_agent_preview: 'OldUA/1.0',
  has_authorization: false,
  created_at: null,
  updated_at: null,
} as unknown as AuthCredential;

describe('ManageAuthModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListProxies.mockResolvedValue([]);
  });

  it('parses and auto-applies cURL credentials on paste without an Apply Parsed Values button', async () => {
    const onSave = vi.fn();
    mockParseCurl.mockResolvedValue({
      success: true,
      site: 'privacy',
      cookie: 'sess=fresh_cookie_123',
      x_bc: null,
      authorization: null,
      user_agent: 'Mozilla/5.0 FreshUA',
      user_id: 900000017,
      app_token: null,
      sess: 'fresh_cookie_123',
      auth_id: '900000017',
      error: null,
      raw_headers: {},
    });

    renderWithProviders(
      <ManageAuthModal
        auth={sampleAuth}
        onClose={vi.fn()}
        onSave={onSave}
        isSaving={false}
        onTest={vi.fn()}
        onUpdateSubscriptions={vi.fn()}
        onScrapePaidContent={vi.fn()}
        onVerifyAge={vi.fn()}
        onVerifyIdentity={vi.fn()}
        isUpdatingSubscriptions={false}
        isScrapingPaidContent={false}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Refresh' }));
    const textarea = screen.getByLabelText('Paste cURL');

    const curlText = "curl 'https://privacy.com.br/api' -H 'cookie: sess=fresh_cookie_123' -H 'user-agent: Mozilla/5.0 FreshUA'";
    fireEvent.paste(textarea, {
      clipboardData: {
        getData: () => curlText,
      },
    });

    await waitFor(() => {
      expect(mockParseCurl).toHaveBeenCalledWith(curlText, 'privacy');
    });

    await waitFor(() => {
      expect(screen.getByText(/Parsed cookie, user agent/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /Apply Parsed Values/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(onSave).toHaveBeenCalledWith({
      cookie: 'sess=fresh_cookie_123',
      user_agent: 'Mozilla/5.0 FreshUA',
    });
  });

  it('parses and auto-applies Auth JSON on paste and shows error on parse failure', async () => {
    const onSave = vi.fn();
    mockParseAuthJson.mockResolvedValue({
      success: false,
      site: 'privacy',
      cookie: null,
      x_bc: null,
      authorization: null,
      user_agent: null,
      user_id: null,
      app_token: null,
      sess: null,
      auth_id: null,
      error: 'Missing required cookie fields',
      raw_headers: {},
    });

    renderWithProviders(
      <ManageAuthModal
        auth={sampleAuth}
        onClose={vi.fn()}
        onSave={onSave}
        isSaving={false}
        onTest={vi.fn()}
        onUpdateSubscriptions={vi.fn()}
        onScrapePaidContent={vi.fn()}
        onVerifyAge={vi.fn()}
        onVerifyIdentity={vi.fn()}
        isUpdatingSubscriptions={false}
        isScrapingPaidContent={false}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Refresh' }));
    const textarea = screen.getByLabelText('Paste cURL');

    fireEvent.paste(textarea, {
      clipboardData: {
        getData: () => '{"sess": ""}',
      },
    });

    await waitFor(() => {
      expect(mockParseAuthJson).toHaveBeenCalled();
      expect(screen.getByText('Missing required cookie fields')).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /Apply Parsed Values/i })).not.toBeInTheDocument();
  });

  describe('proxies', () => {
    const renderModal = (auth: AuthCredential, onSave = vi.fn()) => {
      renderWithProviders(
        <ManageAuthModal
          auth={auth}
          onClose={vi.fn()}
          onSave={onSave}
          isSaving={false}
          onTest={vi.fn()}
          onUpdateSubscriptions={vi.fn()}
          onScrapePaidContent={vi.fn()}
          onVerifyAge={vi.fn()}
          onVerifyIdentity={vi.fn()}
          isUpdatingSubscriptions={false}
          isScrapingPaidContent={false}
        />,
      );
      return onSave;
    };

    beforeEach(() => {
      mockListProxies.mockResolvedValue([
        { id: 'a', url: 'http://a.example:1', username: null, enabled: true, max_connections: 4, group: null, assigned_auths: [] },
        { id: 'b', url: 'http://b.example:1', username: null, enabled: true, max_connections: 4, group: 'Residential', assigned_auths: [] },
      ]);
    });

    it('shows a proxy_id-only auth as its single primary proxy and leaves it alone on save', async () => {
      const onSave = renderModal({ ...sampleAuth, proxy_id: 'http://a.example:1' });

      const chosen = screen.getByRole('list', { name: 'Chosen proxies' });
      expect(chosen).toHaveTextContent('Primary');
      expect(chosen).toHaveTextContent('http://a.example:1');
      await screen.findByRole('checkbox', { name: /Residential/ });

      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(onSave).toHaveBeenCalledWith({});
    });

    it('sends the reordered proxies, the chosen groups and the new primary', async () => {
      const onSave = renderModal({
        ...sampleAuth,
        proxy_id: 'http://a.example:1',
        proxy_ids: ['http://a.example:1', 'http://b.example:1'],
        proxy_groups: [],
      });

      fireEvent.click(screen.getByRole('button', { name: 'Move http://b.example:1 up' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: /Residential/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

      expect(onSave).toHaveBeenCalledWith({
        proxy_id: 'http://b.example:1',
        proxy_ids: ['http://b.example:1', 'http://a.example:1'],
        proxy_groups: ['Residential'],
      });
    });

    it('goes back to a direct connection when every proxy is removed', () => {
      const onSave = renderModal({ ...sampleAuth, proxy_id: 'http://a.example:1' });

      fireEvent.click(screen.getByRole('button', { name: 'Remove http://a.example:1' }));
      expect(screen.getByText('🌐 Direct connection')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

      expect(onSave).toHaveBeenCalledWith({ proxy_id: null, proxy_ids: [], proxy_groups: [] });
    });
  });
});
