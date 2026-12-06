import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { NetworkProxy } from '../../src/api/types/network';
import { ProxyPoolPicker } from '../../src/features/auths/components/ProxyPoolPicker';
import {
  authProxyIds,
  proxyUseOf,
  removeProxyFromPool,
  type ProxyPool,
} from '../../src/features/auths/lib/proxyPool';

const proxy = (url: string, overrides: Partial<NetworkProxy> = {}): NetworkProxy => ({
  id: url,
  url,
  username: null,
  enabled: true,
  max_connections: 8,
  group: null,
  assigned_auths: [],
  ...overrides,
});

const PROXIES = [
  proxy('http://a.example:8080'),
  proxy('http://b.example:8080', { group: 'Residential' }),
  proxy('http://c.example:8080', { group: 'Residential' }),
  proxy('http://off.example:8080', { enabled: false, group: 'Residential' }),
  proxy('http://d.example:8080', { group: 'Datacenter' }),
];

function Harness({ initial, onChange }: { initial: ProxyPool; onChange?: (pool: ProxyPool) => void }) {
  const [pool, setPool] = useState(initial);
  return (
    <ProxyPoolPicker
      proxies={PROXIES}
      value={pool}
      onChange={(next) => {
        setPool(next);
        onChange?.(next);
      }}
    />
  );
}

const chosenUrls = () =>
  within(screen.getByRole('list', { name: 'Chosen proxies' }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('code')?.textContent);

describe('ProxyPoolPicker', () => {
  it('says Direct connection when nothing is chosen', () => {
    render(<Harness initial={{ proxyIds: [], proxyGroups: [] }} />);

    expect(screen.getByText('🌐 Direct connection')).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Chosen proxies' })).not.toBeInTheDocument();
    expect(screen.queryByText(/several IPs/)).not.toBeInTheDocument();
  });

  it('adds only enabled proxies that are not chosen yet and marks the first primary', () => {
    const onChange = vi.fn();
    render(<Harness initial={{ proxyIds: ['http://a.example:8080'], proxyGroups: [] }} onChange={onChange} />);

    const add = screen.getByRole('combobox', { name: 'Add proxy' });
    const offered = within(add)
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value)
      .filter(Boolean);
    expect(offered).toEqual(['http://b.example:8080', 'http://c.example:8080', 'http://d.example:8080']);
    expect(screen.getByText('All requests will use this proxy.')).toBeVisible();

    fireEvent.change(add, { target: { value: 'http://c.example:8080' } });

    expect(onChange).toHaveBeenLastCalledWith({
      proxyIds: ['http://a.example:8080', 'http://c.example:8080'],
      proxyGroups: [],
    });
    expect(chosenUrls()).toEqual(['http://a.example:8080', 'http://c.example:8080']);
    const [first, second] = within(screen.getByRole('list', { name: 'Chosen proxies' })).getAllByRole('listitem');
    expect(within(first).getByText('Primary')).toBeVisible();
    expect(within(second).queryByText('Primary')).not.toBeInTheDocument();
    expect(
      screen.getByText('Tasks spread across these proxies; the site sees this account from several IPs at once.'),
    ).toBeVisible();
  });

  it('reorders and removes chosen proxies', () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          proxyIds: ['http://a.example:8080', 'http://b.example:8080', 'http://c.example:8080'],
          proxyGroups: [],
        }}
        onChange={onChange}
      />,
    );

    expect(screen.getByRole('button', { name: 'Move http://a.example:8080 up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move http://c.example:8080 down' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Move http://c.example:8080 up' }));
    expect(chosenUrls()).toEqual(['http://a.example:8080', 'http://c.example:8080', 'http://b.example:8080']);

    fireEvent.click(screen.getByRole('button', { name: 'Move http://a.example:8080 down' }));
    expect(chosenUrls()).toEqual(['http://c.example:8080', 'http://a.example:8080', 'http://b.example:8080']);
    const first = within(screen.getByRole('list', { name: 'Chosen proxies' })).getAllByRole('listitem')[0];
    expect(within(first).getByText('Primary')).toBeVisible();
    expect(first).toHaveTextContent('http://c.example:8080');

    fireEvent.click(screen.getByRole('button', { name: 'Remove http://c.example:8080' }));
    expect(onChange).toHaveBeenLastCalledWith({
      proxyIds: ['http://a.example:8080', 'http://b.example:8080'],
      proxyGroups: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove http://a.example:8080' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove http://b.example:8080' }));
    expect(screen.getByText('🌐 Direct connection')).toBeVisible();
  });

  it('chooses proxy groups by name and counts their enabled members', () => {
    const onChange = vi.fn();
    render(<Harness initial={{ proxyIds: [], proxyGroups: [] }} onChange={onChange} />);

    const groups = screen.getByRole('group', { name: 'Proxy groups' });
    expect(within(groups).getAllByRole('checkbox')).toHaveLength(2);
    expect(within(groups).getByText('2 enabled proxies')).toBeVisible();

    fireEvent.click(within(groups).getByRole('checkbox', { name: /Residential/ }));
    expect(onChange).toHaveBeenLastCalledWith({ proxyIds: [], proxyGroups: ['Residential'] });
    expect(screen.queryByText('🌐 Direct connection')).not.toBeInTheDocument();
    expect(screen.getByText(/first enabled proxy of group/)).toHaveTextContent('Residential');
    expect(screen.getByText(/several IPs at once/)).toBeVisible();

    fireEvent.click(within(groups).getByRole('checkbox', { name: /Residential/ }));
    expect(onChange).toHaveBeenLastCalledWith({ proxyIds: [], proxyGroups: [] });
    expect(screen.getByText('🌐 Direct connection')).toBeVisible();
  });

  it('keeps a chosen proxy that is disabled or gone, and flags it', () => {
    render(
      <Harness
        initial={{ proxyIds: ['http://off.example:8080', 'http://gone.example:1'], proxyGroups: [] }}
      />,
    );

    expect(chosenUrls()).toEqual(['http://off.example:8080', 'http://gone.example:1']);
    expect(screen.getByText('disabled')).toBeVisible();
    expect(screen.getByText('not configured')).toBeVisible();
  });
});

describe('proxy pool helpers', () => {
  it('treats a lone proxy_id from an older backend as the whole list', () => {
    expect(authProxyIds({ proxy_id: 'http://a', proxy_ids: undefined, proxy_groups: undefined })).toEqual([
      'http://a',
    ]);
    expect(authProxyIds({ proxy_id: null })).toEqual([]);
  });

  it('finds an account through its primary proxy, its pool or its groups', () => {
    const target = { url: 'http://b', group: 'Residential' };
    expect(proxyUseOf({ proxy_id: 'http://b' }, target)).toEqual({ kind: 'direct' });
    expect(proxyUseOf({ proxy_id: 'http://a', proxy_ids: ['http://a', 'http://b'] }, target)).toEqual({
      kind: 'direct',
    });
    expect(proxyUseOf({ proxy_id: null, proxy_groups: ['Residential'] }, target)).toEqual({
      kind: 'group',
      group: 'Residential',
    });
    expect(proxyUseOf({ proxy_id: 'http://a' }, target)).toBeNull();
  });

  it('takes out just one proxy, or nothing when it is the only one', () => {
    expect(
      removeProxyFromPool({ proxy_id: 'http://a', proxy_ids: ['http://a', 'http://b'] }, 'http://a'),
    ).toEqual({ proxy_id: 'http://b', proxy_ids: ['http://b'], proxy_groups: [] });
    expect(
      removeProxyFromPool({ proxy_id: 'http://a', proxy_ids: ['http://a'], proxy_groups: ['Res'] }, 'http://a'),
    ).toEqual({ proxy_id: null, proxy_ids: [], proxy_groups: ['Res'] });
    expect(removeProxyFromPool({ proxy_id: 'http://a' }, 'http://a')).toBeNull();
  });
});
