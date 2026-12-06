import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as authsApi from '../../src/api/auths';
import * as networkApi from '../../src/api/network';
import type { AuthCredential } from '../../src/api/types/auths';
import type { NetworkProxy } from '../../src/api/types/network';
import { useNetworkPageController } from '../../src/features/network/hooks/useNetworkPageController';
import { createTestQueryClient } from './testUtils';

const credential = (overrides: Partial<AuthCredential>): AuthCredential => ({
  id: 1,
  site: 'onlyfans',
  username: 'alice',
  user_id: 11,
  status: 'active',
  active: true,
  last_tested_at: null,
  created_at: null,
  cookie_preview: null,
  has_authorization: false,
  user_agent_preview: null,
  proxy_id: null,
  worker_shard: null,
  is_age_verified: null,
  age_verification_required: null,
  spend: false,
  spender_type: null,
  ...overrides,
});

const PROXY: NetworkProxy = {
  id: 'http://a.example:1',
  url: 'http://a.example:1',
  username: null,
  enabled: true,
  max_connections: 4,
  assigned_auths: [1],
};

function renderController(auths: AuthCredential[]) {
  vi.spyOn(authsApi, 'getAllAuths').mockResolvedValue(auths);
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useNetworkPageController(), { wrapper });
}

const account = (auth: AuthCredential) => ({
  id: auth.id,
  site: auth.site,
  username: auth.username,
  status: auth.status,
  active: auth.active,
});

describe('removing an account from a proxy card', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(networkApi, 'listProxies').mockResolvedValue([PROXY]);
  });

  it('takes just that proxy out of a pooled account through the auth edit API', async () => {
    const pooled = credential({
      site: 'fansly',
      proxy_id: PROXY.url,
      proxy_ids: [PROXY.url, 'http://b.example:1'],
      proxy_groups: ['Residential'],
    });
    const updateAuth = vi
      .spyOn(authsApi, 'updateAuth')
      .mockResolvedValue({ success: true, message: 'ok' });
    const assignProxy = vi.spyOn(networkApi, 'assignProxy').mockResolvedValue({});
    const { result } = renderController([pooled]);

    await waitFor(() => expect(result.current.poolAuths).toHaveLength(1));
    act(() => result.current.handleRemoveAuthFromProxy(PROXY, account(pooled)));

    await waitFor(() => expect(updateAuth).toHaveBeenCalled());
    expect(updateAuth).toHaveBeenCalledWith(1, 'fansly', {
      proxy_id: 'http://b.example:1',
      proxy_ids: ['http://b.example:1'],
      proxy_groups: ['Residential'],
    });
    expect(assignProxy).not.toHaveBeenCalled();
  });

  it("clears the assignment when it is the account's only proxy", async () => {
    const single = credential({ proxy_id: PROXY.url });
    const updateAuth = vi.spyOn(authsApi, 'updateAuth');
    const assignProxy = vi.spyOn(networkApi, 'assignProxy').mockResolvedValue({});
    const { result } = renderController([single]);

    await waitFor(() => expect(result.current.poolAuths).toHaveLength(1));
    act(() => result.current.handleRemoveAuthFromProxy(PROXY, account(single)));

    await waitFor(() => expect(assignProxy).toHaveBeenCalled());
    expect(assignProxy.mock.calls[0][0]).toEqual({ auth_id: 1, proxy_url: null });
    expect(updateAuth).not.toHaveBeenCalled();
  });
});
