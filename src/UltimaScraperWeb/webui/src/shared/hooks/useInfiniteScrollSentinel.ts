import { useCallback, useEffect, useRef, type RefObject } from 'react';

interface UseInfiniteScrollSentinelOptions {
  sentinelRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  hasMore: boolean;
  isFetching: boolean;
  isError?: boolean;
  itemCount: number;
  rootMargin?: string;
  prefetchPx?: number;
  onLoadMore: () => void;
}

function getScrollRoot(): HTMLElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const mainContent = document.querySelector('.main-content');
  if (
    mainContent instanceof HTMLElement &&
    ['auto', 'scroll'].includes(getComputedStyle(mainContent).overflowY)
  ) {
    return mainContent;
  }
  return null;
}

export function useInfiniteScrollSentinel({
  sentinelRef,
  enabled,
  hasMore,
  isFetching,
  isError = false,
  itemCount,
  rootMargin = '0px 0px 600px 0px',
  prefetchPx = 600,
  onLoadMore,
}: UseInfiniteScrollSentinelOptions) {
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!isFetching) {
      inFlightRef.current = false;
    }
  }, [isFetching, itemCount]);

  const triggerLoadMore = useCallback(() => {
    if (inFlightRef.current || isFetching || !hasMore || isError || !enabled) {
      return;
    }
    inFlightRef.current = true;
    onLoadMore();
  }, [enabled, hasMore, isError, isFetching, onLoadMore]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (
      !sentinel ||
      !enabled ||
      !hasMore ||
      isError ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerLoadMore();
        }
      },
      {
        root: getScrollRoot(),
        rootMargin,
        threshold: 0,
      },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, hasMore, isError, rootMargin, sentinelRef, triggerLoadMore]);

  // Handle tall viewports where the sentinel stays intersecting after a page loads.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !enabled || !hasMore || isFetching || isError || itemCount === 0) {
      return;
    }

    const rect = sentinel.getBoundingClientRect();
    if (rect.top === 0 && rect.bottom === 0 && rect.height === 0) {
      return;
    }

    const scrollRoot = getScrollRoot();
    const bottomEdge = scrollRoot
      ? scrollRoot.getBoundingClientRect().bottom
      : window.innerHeight;
    if (rect.top <= bottomEdge + prefetchPx) {
      triggerLoadMore();
    }
  }, [enabled, hasMore, isError, isFetching, itemCount, prefetchPx, sentinelRef, triggerLoadMore]);
}
