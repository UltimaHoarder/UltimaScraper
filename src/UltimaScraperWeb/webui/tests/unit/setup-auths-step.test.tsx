import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { SetupAuthRequest, SetupProxy } from '../../src/api/types/setup';
import { SetupAuthsStep } from '../../src/features/setup/components/SetupAuthsStep';

const PROXIES: SetupProxy[] = [
  { url: 'http://a.example:8080', max_connections: 8 },
  { url: 'http://b.example:8080', max_connections: 8, group: 'Residential' },
  { url: '  ', max_connections: 8 },
];

function Harness({ initial, onAuths }: { initial: SetupAuthRequest[]; onAuths: (auths: SetupAuthRequest[]) => void }) {
  const [auths, setAuths] = useState(initial);
  return (
    <SetupAuthsStep
      auths={auths}
      setAuths={(next) => {
        setAuths(next);
        onAuths(next);
      }}
      availableProxies={PROXIES}
      onBack={() => undefined}
      onNext={() => undefined}
    />
  );
}

describe('SetupAuthsStep proxies', () => {
  it('gives an account several proxies from the network step, the first being its own', () => {
    const onAuths = vi.fn();
    render(<Harness initial={[{ site: 'onlyfans', curl_command: 'curl x' }]} onAuths={onAuths} />);

    expect(screen.getByText(/Direct connection/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Add proxy' }), {
      target: { value: 'http://b.example:8080' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Add proxy' }), {
      target: { value: 'http://a.example:8080' },
    });

    expect(onAuths).toHaveBeenLastCalledWith([
      {
        site: 'onlyfans',
        curl_command: 'curl x',
        proxy_id: 'http://b.example:8080',
        proxy_ids: ['http://b.example:8080', 'http://a.example:8080'],
        proxy_groups: [],
      },
    ]);
    expect(screen.getByText(/several IPs at once/)).toBeInTheDocument();
  });

  it('offers the groups the network step gave its proxies', () => {
    const onAuths = vi.fn();
    render(<Harness initial={[{ site: 'onlyfans', curl_command: '' }]} onAuths={onAuths} />);

    fireEvent.click(screen.getByRole('checkbox', { name: /Residential/ }));

    expect(onAuths).toHaveBeenLastCalledWith([
      expect.objectContaining({ proxy_id: null, proxy_ids: [], proxy_groups: ['Residential'] }),
    ]);
  });

  it('shows an account saved with a single proxy as its only choice', () => {
    render(
      <Harness
        initial={[{ site: 'onlyfans', curl_command: '', proxy_id: 'http://a.example:8080' }]}
        onAuths={vi.fn()}
      />,
    );

    expect(screen.getByRole('list', { name: 'Chosen proxies' })).toHaveTextContent('http://a.example:8080');
    // The blank proxy row from the network step is not offered.
    const addProxy = screen.getByRole('combobox', { name: 'Add proxy' });
    const offered = within(addProxy).getAllByRole('option').map((option) => option.getAttribute('value'));
    expect(offered).toEqual(['', 'http://b.example:8080']);
  });
});
