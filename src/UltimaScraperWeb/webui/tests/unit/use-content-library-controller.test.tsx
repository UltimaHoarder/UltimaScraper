import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContentLibraryItem } from '../../src/api/types/content';
import { ContentLibraryAdvancedFiltersModal } from '../../src/features/content-library/components/ContentLibraryAdvancedFiltersModal';
import { useContentLibraryController } from '../../src/features/content-library/hooks/useContentLibraryController';

const mockBrowseContentLibrary = vi.fn();
const mockGetSearchLoadouts = vi.fn();
const mockSaveSearchLoadout = vi.fn();

vi.mock('../../src/api/content', () => ({
  browseContentLibrary: (...args: unknown[]) => mockBrowseContentLibrary(...args),
}));

vi.mock('../../src/api/loadouts', () => ({
  clearDefaultSearchLoadout: vi.fn(),
  deleteSearchLoadout: vi.fn(),
  getSearchLoadouts: (...args: unknown[]) => mockGetSearchLoadouts(...args),
  saveSearchLoadout: (...args: unknown[]) => mockSaveSearchLoadout(...args),
  setDefaultSearchLoadout: vi.fn(),
}));

let observerCallback: IntersectionObserverCallback | null = null;

class IntersectionObserverStub implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '0px';
  readonly thresholds = [0];

  constructor(callback: IntersectionObserverCallback) {
    observerCallback = callback;
  }

  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] { return []; }
  unobserve() {}
}

function item(id: number): ContentLibraryItem {
  return {
    id,
    user_id: id,
    username: `user-${id}`,
    content_type: 'post',
    text: null,
    price: 0,
    paid: true,
    deleted: false,
    archived: false,
    media_count: 0,
    media: [],
    expires_at: null,
    created_at: '2026-08-15T00:00:00Z',
    site: 'onlyfans',
  };
}

describe('useContentLibraryController pagination', () => {
  beforeEach(() => {
    observerCallback = null;
    mockBrowseContentLibrary.mockReset();
    mockGetSearchLoadouts.mockReset();
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
    mockGetSearchLoadouts.mockResolvedValue({
      success: true,
      loadouts: [],
      default_name: null,
    });
  });

  it('requests the exact count on the first text-search page', async () => {
    mockBrowseContentLibrary.mockResolvedValue({
      success: true,
      content: Array.from({ length: 30 }, (_, index) => item(index + 1)),
      total: 90,
      total_is_exact: true,
      has_more: true,
    });

    function Harness() {
      const { items, total, totalIsExact } = useContentLibraryController();
      return <div>{`${items.length}:${total}:${String(totalIsExact)}`}</div>;
    }

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/?identifier=needle']}>
          <Harness />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(view.getByText('30:90:true')).toBeInTheDocument());
    expect(mockBrowseContentLibrary).toHaveBeenCalledTimes(1);
    expect(mockBrowseContentLibrary.mock.calls[0]?.[0]).toMatchObject({
      search: 'needle',
      includeTotal: true,
    });
  });

  it('deduplicates repeated sentinel notifications while the next page is pending', async () => {
    let resolveSecondPage: ((value: unknown) => void) | null = null;
    mockBrowseContentLibrary
      .mockResolvedValueOnce({
        success: true,
        content: Array.from({ length: 30 }, (_, index) => item(index + 1)),
        total: 60,
      })
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveSecondPage = resolve; }),
      );

    function Harness() {
      const { items, sentinelRef } = useContentLibraryController();
      return <div ref={sentinelRef}>{items.length}</div>;
    }

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(view.getByText('30')).toBeInTheDocument());
    expect(observerCallback).not.toBeNull();

    act(() => {
      const entry = { isIntersecting: true } as IntersectionObserverEntry;
      observerCallback?.([entry], {} as IntersectionObserver);
      observerCallback?.([entry], {} as IntersectionObserver);
    });

    expect(mockBrowseContentLibrary).toHaveBeenCalledTimes(2);
    expect(mockBrowseContentLibrary.mock.calls[1]?.[0]).toMatchObject({
      page: 2,
      includeTotal: false,
    });

    await act(async () => {
      resolveSecondPage?.({
        success: true,
        content: Array.from({ length: 30 }, (_, index) => item(index + 31)),
        total: 60,
      });
    });

    await waitFor(() => expect(view.getByText('60')).toBeInTheDocument());
  });
});

describe('useContentLibraryController video length filter', () => {
  function Harness() {
    const controller = useContentLibraryController();
    return (
      <div>
        <button onClick={controller.openAdvancedFilters}>
          {`Filters ${controller.activeAdvancedFilterCount}`}
        </button>
        <button onClick={() => void controller.saveCurrentLoadout('clips')}>Save</button>
        {controller.advancedModalOpen && (
          <ContentLibraryAdvancedFiltersModal
            draftAdvancedFilters={controller.draftAdvancedFilters}
            draftVideoDuration={controller.draftVideoDuration}
            onApply={controller.applyAdvancedFilters}
            onClear={controller.clearDraftAdvancedFilters}
            onClose={() => controller.setAdvancedModalOpen(false)}
            onFilterStateChange={controller.setDraftFilterState}
            onVideoDurationChange={controller.setDraftVideoDuration}
          />
        )}
      </div>
    );
  }

  function open(entry: string) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[entry]}>
          <Harness />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  const lastRequest = () => mockBrowseContentLibrary.mock.lastCall?.[0];

  beforeEach(() => {
    mockBrowseContentLibrary.mockReset();
    mockGetSearchLoadouts.mockReset();
    mockSaveSearchLoadout.mockReset();
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
    mockBrowseContentLibrary.mockResolvedValue({ success: true, content: [], total: 0 });
    mockGetSearchLoadouts.mockResolvedValue({ success: true, loadouts: [], default_name: null });
  });

  it('sends typed minutes as seconds, saves them in a loadout, and clears them', async () => {
    const view = open('/');
    await waitFor(() => expect(mockBrowseContentLibrary).toHaveBeenCalledTimes(1));
    expect(lastRequest()).toMatchObject({ minDuration: undefined, maxDuration: undefined });

    fireEvent.click(view.getByText('Filters 0'));
    // Typed the wrong way round on purpose.
    fireEvent.change(view.getByLabelText('Minimum video length in minutes'), { target: { value: '10' } });
    fireEvent.change(view.getByLabelText('Maximum video length in minutes'), { target: { value: '1.5' } });
    expect(mockBrowseContentLibrary).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByText('Apply'));
    await waitFor(() => expect(lastRequest()).toMatchObject({ minDuration: 90, maxDuration: 600 }));

    fireEvent.click(view.getByText('Save'));
    await waitFor(() => expect(mockSaveSearchLoadout).toHaveBeenCalled());
    expect(mockSaveSearchLoadout.mock.calls[0]?.[2]).toMatchObject({
      filters: { min_duration: 90, max_duration: 600 },
    });

    fireEvent.click(view.getByText('Filters 1'));
    expect(view.getByLabelText('Minimum video length in minutes')).toHaveValue(1.5);
    fireEvent.click(view.getByText('Clear'));
    fireEvent.click(view.getByText('Apply'));
    await waitFor(() => expect(lastRequest()).toMatchObject({ minDuration: undefined, maxDuration: undefined }));
  });

  it('restores the limits from the address', async () => {
    const view = open('/?min_duration=300');
    await waitFor(() => expect(lastRequest()).toMatchObject({ minDuration: 300, maxDuration: undefined }));
    expect(view.getByText('Filters 1')).toBeInTheDocument();
  });

  it('restores the limits from the default loadout', async () => {
    mockGetSearchLoadouts.mockResolvedValue({
      success: true,
      loadouts: [{ name: 'clips', filters: { max_duration: 60 }, is_default: true }],
      default_name: 'clips',
    });
    open('/');
    await waitFor(() => expect(lastRequest()).toMatchObject({ minDuration: undefined, maxDuration: 60 }));
  });
});
