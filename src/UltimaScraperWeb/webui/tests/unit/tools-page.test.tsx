import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ToolsPage } from '../../src/themes/ultima-atlas/views/tools/ToolsPage';

vi.mock('../../src/features/tools/components/MPSTool', () => ({ MPSTool: () => <p>mps body</p> }));
vi.mock('../../src/features/tools/components/APIRequestsTool', () => ({ APIRequestsTool: () => <p>api body</p> }));
vi.mock('../../src/features/tools/components/SplitPerformersTool', () => ({ SplitPerformersTool: () => <p>split body</p> }));
vi.mock('../../src/features/tools/components/DuplicateMediaTool', () => ({ DuplicateMediaTool: () => <p>dedupe body</p> }));
vi.mock('../../src/features/tools/components/UploadTool', () => ({ UploadTool: () => <p>upload body</p> }));

const seen = { location: '' };
function LocationProbe() {
  const current = useLocation();
  useEffect(() => {
    seen.location = `${current.pathname}${current.search}`;
  }, [current]);
  return null;
}

function renderPage(path = '/tools') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToolsPage />
      <LocationProbe />
    </MemoryRouter>,
  );
}

const cards = () => Array.from(document.querySelectorAll('.tools-card')) as HTMLElement[];

describe('Tools page', () => {
  beforeEach(() => {
    seen.location = '';
  });

  it('lists every tool as a card, with nothing open', () => {
    renderPage();

    expect(cards().map((card) => card.getAttribute('aria-label'))).toEqual([
      'Mass Profile Scraper', 'API Requests', 'Merge Performers', 'Duplicate Media', 'Upload',
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('searches names and descriptions', () => {
    renderPage();
    const search = screen.getByLabelText('Search tools');

    fireEvent.change(search, { target: { value: 'drive' } });
    expect(cards().map((card) => card.getAttribute('aria-label'))).toEqual(['Merge Performers']);

    fireEvent.change(search, { target: { value: 'nothing like this' } });
    expect(cards()).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('No tools match “nothing like this”.');
  });

  it('opens a tool in a dialog kept in the URL, and Escape closes it', () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'API Requests' }));

    expect(screen.getByRole('dialog', { name: 'API Requests' })).toHaveTextContent('api body');
    expect(seen.location).toBe('/tools?tool=api');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.location).toBe('/tools');
  });

  it('leaves the tool open while a dialog of its own is on top', () => {
    renderPage('/tools?tool=mps');
    const inner = document.createElement('div');
    inner.setAttribute('role', 'dialog');
    inner.setAttribute('aria-modal', 'true');
    document.body.appendChild(inner);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Mass Profile Scraper' })).toBeInTheDocument();
    inner.remove();
  });

  it('leaves the tool open while a native dialog of its own is open', () => {
    renderPage('/tools?tool=mps');
    const inner = document.createElement('dialog');
    inner.setAttribute('open', '');
    document.body.appendChild(inner);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Mass Profile Scraper' })).toBeInTheDocument();
    inner.remove();
  });

  it('opens straight from a link and closes with ×', () => {
    renderPage('/tools?tool=split');

    expect(screen.getByRole('dialog', { name: 'Merge Performers' })).toHaveTextContent('split body');
    expect(screen.getByRole('dialog', { name: 'Merge Performers' })).toHaveTextContent(
      'Ticked ones merge in order, each onto its best drive with room.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close Merge Performers' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.location).toBe('/tools');
  });

  it('ignores an unknown tool in the URL', () => {
    renderPage('/tools?tool=nope');

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(cards()).toHaveLength(5);
  });
});
