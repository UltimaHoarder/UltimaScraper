import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';

import { browseContentLibrary } from '../../../api/content';
import { useInfiniteScrollSentinel } from '../../../shared/hooks/useInfiniteScrollSentinel';
import {
  clearDefaultSearchLoadout,
  deleteSearchLoadout,
  getSearchLoadouts,
  saveSearchLoadout,
  setDefaultSearchLoadout,
} from '../../../api/loadouts';
import type { ContentLibraryItem } from '../../../api/types/content';
import type { SearchLoadoutItem, SearchLoadoutsResponse } from '../../../api/types/loadouts';
import {
  applyContentLoadoutState,
  DEFAULT_ADVANCED_FILTERS,
  EMPTY_VIDEO_DURATION_DRAFT,
  PAGE_SIZE,
  parseDurationSeconds,
  videoDurationFromDraft,
  videoDurationToDraft,
  type AdvancedFilterKey,
  type AdvancedFilterMap,
  type AdvancedFilterState,
  type VideoDurationDraft,
  type VideoDurationRange,
} from '../lib/contentLibraryUtils';

export function useContentLibraryController() {
  const [searchParams, setSearchParams] = useSearchParams();

  const hasUrlState = searchParams.toString().length > 0;
  const [site, setSite] = useState(() => searchParams.get('site') || '');
  const [contentType, setContentType] = useState(() => searchParams.get('content_type') || '');
  const [search, setSearch] = useState(() => searchParams.get('identifier') || '');
  const [searchInput, setSearchInput] = useState(() => searchParams.get('identifier') || '');
  const [sortBy, setSortBy] = useState(() => searchParams.get('sort_by') || 'created_at');
  const [order, setOrder] = useState<'asc' | 'desc'>(() =>
    searchParams.get('order') === 'asc' ? 'asc' : 'desc',
  );
  const [advancedFilters, setAdvancedFilters] = useState<AdvancedFilterMap>(() => {
    const next = { ...DEFAULT_ADVANCED_FILTERS };
    const initialMediaType = searchParams.get('media_type');
    if (initialMediaType === 'video') next.has_video = 'include';
    if (initialMediaType === 'photo') next.has_photo = 'include';
    if (initialMediaType === 'audio') next.has_audio = 'include';
    for (const key of Object.keys(DEFAULT_ADVANCED_FILTERS) as AdvancedFilterKey[]) {
      const raw = searchParams.get(`filter_${key}`);
      if (raw === 'include' || raw === 'exclude' || raw === 'none') {
        next[key] = raw;
      }
    }
    return next;
  });
  const [videoDuration, setVideoDuration] = useState<VideoDurationRange>(() => ({
    min: parseDurationSeconds(searchParams.get('min_duration')),
    max: parseDurationSeconds(searchParams.get('max_duration')),
  }));

  const mediaType = useMemo(() => {
    if (advancedFilters.has_video === 'include') return 'video';
    if (advancedFilters.has_photo === 'include') return 'photo';
    if (advancedFilters.has_audio === 'include') return 'audio';
    return '';
  }, [advancedFilters]);

  const setMediaType = useCallback((value: string) => {
    setAdvancedFilters((current) => ({
      ...current,
      has_video: value === 'video' ? 'include' : 'none',
      has_photo: value === 'photo' ? 'include' : 'none',
      has_audio: value === 'audio' ? 'include' : 'none',
    }));
  }, []);
  const [draftAdvancedFilters, setDraftAdvancedFilters] = useState<AdvancedFilterMap>(
    DEFAULT_ADVANCED_FILTERS,
  );
  const [draftVideoDuration, setDraftVideoDuration] = useState<VideoDurationDraft>(
    EMPTY_VIDEO_DURATION_DRAFT,
  );
  const [advancedModalOpen, setAdvancedModalOpen] = useState(false);
  const [loadoutModalOpen, setLoadoutModalOpen] = useState(false);
  const [loadouts, setLoadouts] = useState<SearchLoadoutItem[]>([]);
  const [loadoutNameInput, setLoadoutNameInput] = useState('');
  const [selectedLoadoutName, setSelectedLoadoutName] = useState(
    () => searchParams.get('loadout') || '',
  );
  const [defaultLoadoutApplied, setDefaultLoadoutApplied] = useState(false);
  const [excludedUserIds, setExcludedUserIds] = useState<number[]>(() => {
    const raw = searchParams.get('exclude_user_ids');
    if (!raw) return [];
    return raw
      .split(',')
      .map(Number)
      .filter((id) => !isNaN(id) && id > 0);
  });
  const [excludedUsernames, setExcludedUsernames] = useState<Record<number, string>>({});

  const sentinelRef = useRef<HTMLDivElement>(null);
  const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advancedFilterSignature = JSON.stringify(advancedFilters);
  const excludedUserIdsSignature = excludedUserIds.join(',');

  const includeFlags = useMemo(
    () =>
      Object.entries(advancedFilters)
        .filter(([, state]) => state === 'include')
        .map(([key]) => key as AdvancedFilterKey),
    [advancedFilters],
  );
  const excludeFlags = useMemo(
    () =>
      Object.entries(advancedFilters)
        .filter(([, state]) => state === 'exclude')
        .map(([key]) => key as AdvancedFilterKey),
    [advancedFilters],
  );
  const hasVideoDuration = videoDuration.min !== null || videoDuration.max !== null;
  const activeAdvancedFilterCount =
    includeFlags.length + excludeFlags.length + (hasVideoDuration ? 1 : 0);
  const selectedLoadout = loadouts.find((loadout) => loadout.name === selectedLoadoutName);
  const selectedLoadoutIsDefault = Boolean(selectedLoadout?.is_default);

  const applyContentLoadout = useCallback((loadout: SearchLoadoutItem) => {
    const next = applyContentLoadoutState(loadout);
    setSite(next.site);
    setSearchInput(next.identifier);
    setSearch(next.identifier);
    setContentType(next.contentType);
    setSortBy(next.sortBy);
    setOrder(next.order);
    setAdvancedFilters(next.advancedFilters);
    setDraftAdvancedFilters(next.advancedFilters);
    setVideoDuration(next.videoDuration);
    setExcludedUserIds(next.excludedUserIds || []);
  }, []);

  const applyLoadouts = useCallback((response: SearchLoadoutsResponse) => {
    if (!response.success) {
      return;
    }

    setLoadouts(response.loadouts);
    if (!defaultLoadoutApplied && hasUrlState) {
      setDefaultLoadoutApplied(true);
      return;
    }

    if (!defaultLoadoutApplied && response.default_name) {
      const defaultLoadout = response.loadouts.find((loadout) => loadout.name === response.default_name);
      if (defaultLoadout) {
        applyContentLoadout(defaultLoadout);
        setSelectedLoadoutName(defaultLoadout.name);
      }
      setDefaultLoadoutApplied(true);
      return;
    }

    if (!defaultLoadoutApplied) {
      setDefaultLoadoutApplied(true);
    }
  }, [applyContentLoadout, defaultLoadoutApplied, hasUrlState]);

  const refreshLoadouts = useCallback(async () => {
    applyLoadouts(await getSearchLoadouts('content'));
  }, [applyLoadouts]);

  useEffect(() => {
    void getSearchLoadouts('content').then(applyLoadouts);
  }, [applyLoadouts]);

  useEffect(() => {
    if (!defaultLoadoutApplied) {
      return;
    }

    const nextParams = new URLSearchParams();
    nextParams.set('sort_by', sortBy);
    nextParams.set('order', order);
    if (site) nextParams.set('site', site);
    if (contentType) nextParams.set('content_type', contentType);
    if (selectedLoadoutName) nextParams.set('loadout', selectedLoadoutName);
    if (search) nextParams.set('identifier', search);
    if (excludedUserIds.length > 0) {
      nextParams.set('exclude_user_ids', excludedUserIds.join(','));
    }
    if (videoDuration.min !== null) nextParams.set('min_duration', String(videoDuration.min));
    if (videoDuration.max !== null) nextParams.set('max_duration', String(videoDuration.max));
    for (const key of Object.keys(advancedFilters) as AdvancedFilterKey[]) {
      const value = advancedFilters[key];
      if (value !== 'none') {
        nextParams.set(`filter_${key}`, value);
      }
    }

    if (nextParams.toString() !== searchParams.toString()) {
      setSearchParams(nextParams, { replace: true });
    }
  }, [
    advancedFilters,
    contentType,
    defaultLoadoutApplied,
    excludedUserIds,
    order,
    search,
    searchParams,
    selectedLoadoutName,
    setSearchParams,
    site,
    sortBy,
    videoDuration,
  ]);

  const {
    data: contentPages,
    isLoading: isInitialLoading,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    error: queryError,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery({
    queryKey: [
      'content-library',
      site,
      contentType,
      search,
      sortBy,
      order,
      advancedFilterSignature,
      excludedUserIdsSignature,
      videoDuration.min,
      videoDuration.max,
    ],
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const pageNum = typeof pageParam === 'number' ? pageParam : 1;
      const response = await browseContentLibrary({
        site: site || undefined,
        contentType: contentType || undefined,
        search: search || undefined,
        sortBy,
        order,
        includeFlags: includeFlags.length ? includeFlags : undefined,
        excludeFlags: excludeFlags.length ? excludeFlags : undefined,
        excludeUserIds: excludedUserIds.length ? excludedUserIds : undefined,
        minDuration: videoDuration.min ?? undefined,
        maxDuration: videoDuration.max ?? undefined,
        page: pageNum,
        pageSize: PAGE_SIZE,
        includeTotal: pageNum === 1,
        signal,
      });
      if (!response.success) {
        throw new Error(response.error ?? 'Failed to load content');
      }
      return response;
    },
    getNextPageParam: (lastPage, allPages) => {
      const pageNum = allPages.length;
      const loadedCount = (pageNum - 1) * PAGE_SIZE + lastPage.content.length;
      const moreAvailable =
        lastPage.has_more ??
        (lastPage.content.length === PAGE_SIZE && loadedCount < lastPage.total);
      return moreAvailable ? pageNum + 1 : undefined;
    },
    enabled: defaultLoadoutApplied,
    retry: false,
  });

  const items = useMemo<ContentLibraryItem[]>(() => {
    if (!contentPages?.pages.length) {
      return [];
    }
    const excludedSet = new Set(excludedUserIds);
    const seen = new Set<string>();
    const merged: ContentLibraryItem[] = [];
    for (const pageData of contentPages.pages) {
      for (const entry of pageData.content) {
        if (excludedSet.has(entry.user_id)) {
          continue;
        }
        const key = `${entry.site}:${entry.content_type}:${entry.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(entry);
        }
      }
    }
    return merged;
  }, [contentPages, excludedUserIds]);

  const hasMore = Boolean(hasNextPage);
  const { total, totalIsExact } = useMemo(() => {
    const pages = contentPages?.pages;
    if (!pages || pages.length === 0) {
      return { total: 0, totalIsExact: true };
    }
    const firstPage = pages[0];
    const lastPage = pages[pages.length - 1];
    const loadedCount = (pages.length - 1) * PAGE_SIZE + lastPage.content.length;
    if (!hasMore) {
      return { total: loadedCount, totalIsExact: true };
    }
    const firstExact = firstPage.total_is_exact ?? true;
    return {
      total: firstExact ? firstPage.total : Math.max(firstPage.total ?? 0, loadedCount),
      totalIsExact: firstExact,
    };
  }, [contentPages, hasMore]);

  const loading = isInitialLoading || isFetchingNextPage;
  const error = queryError
    ? queryError instanceof Error
      ? queryError.message
      : 'Network error'
    : null;

  const handleLoadMore = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage || isInitialLoading) {
      return;
    }
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isInitialLoading]);

  useInfiniteScrollSentinel({
    sentinelRef,
    enabled: defaultLoadoutApplied && items.length > 0,
    hasMore,
    isFetching: isFetchingNextPage,
    isError: isFetchNextPageError,
    itemCount: items.length,
    onLoadMore: handleLoadMore,
  });

  useEffect(
    () => () => {
      if (searchTimeout.current) {
        clearTimeout(searchTimeout.current);
      }
    },
    [],
  );

  const handleSearchInput = useCallback((value: string) => {
    setSearchInput(value);
    if (searchTimeout.current) {
      clearTimeout(searchTimeout.current);
    }
    searchTimeout.current = setTimeout(() => {
      setSearch(value);
    }, 400);
  }, []);

  const toggleOrder = useCallback(() => {
    setOrder((current) => (current === 'desc' ? 'asc' : 'desc'));
  }, []);

  const openAdvancedFilters = useCallback(() => {
    setDraftAdvancedFilters(advancedFilters);
    setDraftVideoDuration(videoDurationToDraft(videoDuration));
    setAdvancedModalOpen(true);
  }, [advancedFilters, videoDuration]);

  const openLoadoutModal = useCallback((placeholderName: string) => {
    setLoadoutNameInput(selectedLoadoutName || placeholderName);
    setLoadoutModalOpen(true);
  }, [selectedLoadoutName]);

  const setDraftFilterState = useCallback((key: AdvancedFilterKey, state: AdvancedFilterState) => {
    setDraftAdvancedFilters((current) => ({
      ...current,
      [key]: state,
    }));
  }, []);

  const applyAdvancedFilters = useCallback(() => {
    setAdvancedFilters(draftAdvancedFilters);
    setVideoDuration(videoDurationFromDraft(draftVideoDuration));
    setAdvancedModalOpen(false);
  }, [draftAdvancedFilters, draftVideoDuration]);

  const clearDraftAdvancedFilters = useCallback(() => {
    setDraftAdvancedFilters(DEFAULT_ADVANCED_FILTERS);
    setDraftVideoDuration(EMPTY_VIDEO_DURATION_DRAFT);
  }, []);

  const hideUser = useCallback((userId: number, username?: string | null) => {
    if (!userId) return;
    if (username) {
      setExcludedUsernames((prev) => ({ ...prev, [userId]: username }));
    }
    setExcludedUserIds((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
  }, []);

  const unhideUser = useCallback((userId: number) => {
    setExcludedUserIds((prev) => prev.filter((id) => id !== userId));
  }, []);

  const clearHiddenUsers = useCallback(() => {
    setExcludedUserIds([]);
  }, []);

  const saveCurrentLoadout = useCallback(
    async (name: string) => {
      await saveSearchLoadout('content', name, {
        identifier: search || searchInput,
        description: '',
        site,
        filters: {
          content_type: contentType,
          sort_by: sortBy,
          order,
          advanced_filters: advancedFilters,
          min_duration: videoDuration.min,
          max_duration: videoDuration.max,
          exclude_user_ids: excludedUserIds,
        },
      });
      setSelectedLoadoutName(name);
      setLoadoutNameInput(name);
      await refreshLoadouts();
    },
    [advancedFilters, contentType, excludedUserIds, order, refreshLoadouts, search, searchInput, site, sortBy, videoDuration],
  );

  const setSelectedAsDefaultLoadout = useCallback(async () => {
    if (!selectedLoadoutName) {
      return;
    }
    await setDefaultSearchLoadout('content', selectedLoadoutName);
    await refreshLoadouts();
  }, [refreshLoadouts, selectedLoadoutName]);

  const clearDefaultLoadout = useCallback(async () => {
    await clearDefaultSearchLoadout('content');
    await refreshLoadouts();
  }, [refreshLoadouts]);

  const deleteSelectedLoadout = useCallback(async () => {
    if (!selectedLoadoutName) {
      return;
    }
    await deleteSearchLoadout('content', selectedLoadoutName);
    setSelectedLoadoutName('');
    setLoadoutNameInput('');
    await refreshLoadouts();
  }, [refreshLoadouts, selectedLoadoutName]);

  const retryInitialPage = useCallback(() => {
    if (isFetchNextPageError) {
      void fetchNextPage();
      return;
    }
    void refetch();
  }, [fetchNextPage, isFetchNextPageError, refetch]);

  return {
    activeAdvancedFilterCount,
    advancedModalOpen,
    applyAdvancedFilters,
    applyContentLoadout,
    clearDefaultLoadout,
    clearDraftAdvancedFilters,
    clearHiddenUsers,
    contentType,
    mediaType,
    defaultLoadoutApplied,
    deleteSelectedLoadout,
    draftAdvancedFilters,
    draftVideoDuration,
    error,
    excludedUserIds,
    excludedUsernames,
    handleSearchInput,
    hasMore,
    hideUser,
    items,
    loading,
    loadoutModalOpen,
    loadoutNameInput,
    loadouts,
    openAdvancedFilters,
    openLoadoutModal,
    order,
    retryInitialPage,
    saveCurrentLoadout,
    search,
    searchInput,
    selectedLoadoutName,
    selectedLoadoutIsDefault,
    sentinelRef,
    setAdvancedModalOpen,
    setContentType,
    setMediaType,
    setDraftFilterState,
    setDraftVideoDuration,
    setLoadoutModalOpen,
    setLoadoutNameInput,
    setOrder,
    setSearch,
    setSearchInput,
    setSelectedAsDefaultLoadout,
    setSelectedLoadoutName,
    setSite,
    setSortBy,
    site,
    sortBy,
    toggleOrder,
    total,
    totalIsExact,
    unhideUser,
  };
}
