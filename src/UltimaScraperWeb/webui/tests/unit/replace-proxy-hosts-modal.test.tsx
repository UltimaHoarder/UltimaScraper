import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  BulkProxyReplaceRequest,
  BulkProxyReplaceResponse,
  NetworkProxy,
} from '../../src/api/types/network';
import { ReplaceProxyHostsModal } from '../../src/features/network/components/ReplaceProxyHostsModal';

const proxy = (url: string): NetworkProxy => ({ id: url, url, username: null, max_connections: -1, assigned_auths: [] });

const proxies = [
  proxy('http://user:secret@192.0.2.1:8080'),
  proxy('http://192.0.2.2:8080'),
  proxy('socks5://192.0.2.3:1080'),
];

function replaceResponse(overrides: Partial<BulkProxyReplaceResponse> = {}): BulkProxyReplaceResponse {
  return {
    status: 'success',
    dry_run: true,
    message: '1 proxy would change; 1 skipped',
    scanned_count: 2,
    matched_count: 2,
    changed_count: 1,
    skipped_count: 1,
    moved_auth_count: 0,
    items: [
      {
        before: 'http://192.0.2.1:8080',
        after: 'http://198.51.100.1:8080',
        status: 'changed',
      },
      {
        before: 'http://192.0.2.2:8080',
        after: 'http://198.51.100.1:8080',
        status: 'conflict',
        message: 'Another proxy already uses this address',
      },
    ],
    errors: [],
    ...overrides,
  };
}

function renderModal(runReplace: (request: BulkProxyReplaceRequest) => Promise<BulkProxyReplaceResponse>) {
  const onApplied = vi.fn();
  render(
    <ReplaceProxyHostsModal
      proxies={proxies}
      filteredProxies={proxies}
      selectedProxyUrls={[proxies[0].url, proxies[1].url]}
      runReplace={runReplace}
      onApplied={onApplied}
      onClose={vi.fn()}
    />,
  );
  return { onApplied };
}

describe('ReplaceProxyHostsModal', () => {
  it('previews the selected proxies, then applies the same replace', async () => {
    const runReplace = vi
      .fn<(request: BulkProxyReplaceRequest) => Promise<BulkProxyReplaceResponse>>()
      .mockResolvedValueOnce(replaceResponse())
      .mockResolvedValueOnce(replaceResponse({ dry_run: false, message: 'Changed 1 proxy' }));
    const { onApplied } = renderModal(runReplace);

    const apply = screen.getByRole('button', { name: /^Apply to/ });
    expect(apply).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Find'), { target: { value: '192.0.2.1' } });
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: '198.51.100.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    const list = await screen.findByRole('list', { name: 'Replace preview' });
    expect(runReplace).toHaveBeenLastCalledWith({
      proxy_urls: [proxies[0].url, proxies[1].url],
      find: '192.0.2.1',
      replace: '198.51.100.1',
      target: 'host',
      regex: false,
      dry_run: true,
    });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('CHANGE');
    expect(rows[0]).toHaveTextContent('http://198.51.100.1:8080');
    expect(rows[1]).toHaveTextContent('CONFLICT');
    expect(rows[1]).toHaveTextContent('Another proxy already uses this address');
    // The preview shows credential-free URLs only.
    expect(list).not.toHaveTextContent('secret');

    expect(apply).toHaveTextContent('Apply to 1 Proxy');
    fireEvent.click(apply);

    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(runReplace).toHaveBeenLastCalledWith(expect.objectContaining({ dry_run: false, find: '192.0.2.1' }));
    expect(onApplied.mock.calls[0][0].message).toBe('Changed 1 proxy');
  });

  it('requires a new preview once the inputs change', async () => {
    const runReplace = vi.fn().mockResolvedValue(replaceResponse());
    renderModal(runReplace);

    fireEvent.change(screen.getByLabelText('Find'), { target: { value: '192.0.2.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('list', { name: 'Replace preview' });
    expect(screen.getByRole('button', { name: /^Apply to/ })).toBeEnabled();

    fireEvent.click(screen.getByLabelText(/All proxies/));
    expect(screen.queryByRole('list', { name: 'Replace preview' })).not.toBeInTheDocument();
    expect(screen.getByText('Inputs changed. Preview again before applying.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Apply to/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('list', { name: 'Replace preview' });
    // "All proxies" sends no list, so the backend replaces across every proxy.
    expect(runReplace).toHaveBeenLastCalledWith(expect.objectContaining({ proxy_urls: undefined }));
  });

  it('shows the backend error for a bad regex', async () => {
    const runReplace = vi.fn().mockRejectedValue({ response: { data: { detail: 'Invalid regex: missing )' } } });
    renderModal(runReplace);

    fireEvent.click(screen.getByLabelText('Regular expression'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: '(' } });
    fireEvent.keyDown(screen.getByLabelText('Find'), { key: 'Enter' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid regex: missing )');
    expect(runReplace).toHaveBeenCalledWith(expect.objectContaining({ regex: true, find: '(' }));
    expect(screen.getByRole('button', { name: /^Apply to/ })).toBeDisabled();
  });

  it('fills Find with the host every proxy in scope shares', async () => {
    const shared = [
      proxy('http://user:secret@192.0.2.216:8022'),
      proxy('socks5://192.0.2.216:1080'),
      proxy('http://198.51.100.9:8080'),
    ];
    const runReplace = vi.fn().mockResolvedValue(replaceResponse());
    render(
      <ReplaceProxyHostsModal
        proxies={shared}
        filteredProxies={shared}
        selectedProxyUrls={[shared[0].url, shared[1].url]}
        runReplace={runReplace}
        onApplied={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const find = screen.getByLabelText('Find');
    expect(find).toHaveValue('192.0.2.216');
    expect(screen.getByLabelText('Replace with')).toHaveFocus();

    // Regex mode escapes it; a scope with mixed hosts leaves Find empty.
    fireEvent.click(screen.getByLabelText('Regular expression'));
    expect(find).toHaveValue('192\\.0\\.2\\.216');
    fireEvent.click(screen.getByLabelText('Regular expression'));
    fireEvent.click(screen.getByLabelText(/All proxies/));
    expect(find).toHaveValue('');
    fireEvent.click(screen.getByLabelText(/Selected/));

    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: '203.0.113.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('list', { name: 'Replace preview' });
    expect(runReplace).toHaveBeenLastCalledWith(
      expect.objectContaining({ find: '192.0.2.216', replace: '203.0.113.5', dry_run: true }),
    );

    // Once typed, Find stays what the user wrote.
    fireEvent.change(find, { target: { value: '192.0.2.' } });
    fireEvent.click(screen.getByLabelText(/All proxies/));
    expect(find).toHaveValue('192.0.2.');
  });
});
