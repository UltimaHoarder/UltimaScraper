export type NavIconName =
  | 'dashboard'
  | 'statistics'
  | 'logs'
  | 'jobs'
  | 'orders'
  | 'tools'
  | 'content'
  | 'media'
  | 'favourites'
  | 'users'
  | 'subscriptions'
  | 'chats'
  | 'auths'
  | 'system'
  | 'network'
  | 'webhooks'
  | 'settings'
  | 'search'
  | 'scraper'
  | 'database'
  | 'bolt';

import type { en } from '../../i18n/catalogs/en';
import { t } from '../../i18n/i18n';

type NavMatchMode = 'default' | 'root' | 'subscriptions' | 'users';

export type NavSectionId = 'monitor' | 'jobs' | 'content' | 'people' | 'platform' | 'settings';
type NavItemId = keyof typeof en.nav.items;
type PageId = Exclude<keyof typeof en.pages, 'fallback'>;

export interface NavItem {
  path: string;
  label: string;
  icon: NavIconName;
  exact?: boolean;
  matchMode?: NavMatchMode;
}

export interface NavSection {
  id: NavSectionId;
  title: string;
  description: string;
  items: readonly NavItem[];
}

export interface PageMeta {
  title: string;
  section: string;
  description: string;
}

export const APP_TITLE = 'UltimaScraper';

interface NavItemDefinition extends Omit<NavItem, 'label'> {
  id: NavItemId;
}

// Labels are catalogue keys, translated each time the sections are read.
const navigationSections: ReadonlyArray<{ id: NavSectionId; items: readonly NavItemDefinition[] }> = [
  {
    id: 'monitor',
    items: [
      { id: 'dashboard', path: '/', icon: 'dashboard', exact: true, matchMode: 'root' },
      { id: 'statistics', path: '/statistics', icon: 'statistics', exact: true },
      { id: 'logs', path: '/logs', icon: 'logs', exact: true },
    ],
  },
  {
    id: 'jobs',
    items: [
      { id: 'jobs', path: '/jobs', icon: 'jobs' },
      { id: 'orders', path: '/orders', icon: 'orders', exact: true },
    ],
  },
  {
    id: 'content',
    items: [
      { id: 'content', path: '/content', icon: 'content', exact: true },
      { id: 'favourites', path: '/favourites', icon: 'favourites', exact: true },
    ],
  },
  {
    id: 'people',
    items: [
      { id: 'users', path: '/users', icon: 'users', matchMode: 'users' },
      { id: 'subscriptions', path: '/subscriptions', icon: 'subscriptions', exact: true, matchMode: 'subscriptions' },
      { id: 'chats', path: '/chats', icon: 'chats', exact: true },
      { id: 'auths', path: '/auths', icon: 'auths', exact: true },
    ],
  },
  {
    id: 'platform',
    items: [
      { id: 'system', path: '/system', icon: 'system', exact: true },
      { id: 'network', path: '/network', icon: 'network', exact: true },
      { id: 'webhooks', path: '/webhooks', icon: 'webhooks', exact: true },
      { id: 'tools', path: '/tools', icon: 'tools', exact: true },
      { id: 'plugins', path: '/plugins', icon: 'bolt', exact: true },
      { id: 'mock', path: '/mock', icon: 'scraper', exact: true },
    ],
  },
  {
    id: 'settings',
    items: [{ id: 'settings', path: '/settings', icon: 'settings', exact: true }],
  },
];

const pageMetaMatchers: Array<{
  matches: (pathname: string) => boolean;
  page: PageId;
  section: NavSectionId;
}> = [
  { matches: (pathname) => pathname === '/', page: 'dashboard', section: 'monitor' },
  { matches: (pathname) => pathname === '/statistics', page: 'statistics', section: 'monitor' },
  { matches: (pathname) => pathname === '/logs', page: 'logs', section: 'monitor' },
  { matches: (pathname) => pathname.startsWith('/jobs'), page: 'jobs', section: 'jobs' },
  { matches: (pathname) => pathname === '/orders', page: 'orders', section: 'jobs' },
  { matches: (pathname) => pathname === '/content', page: 'content', section: 'content' },
  { matches: (pathname) => pathname === '/media', page: 'media', section: 'content' },
  { matches: (pathname) => pathname === '/favourites', page: 'favourites', section: 'content' },
  { matches: (pathname) => pathname === '/users', page: 'users', section: 'people' },
  { matches: (pathname) => pathname.startsWith('/users/'), page: 'userProfile', section: 'people' },
  { matches: (pathname) => pathname === '/subscriptions', page: 'subscriptions', section: 'people' },
  { matches: (pathname) => pathname === '/chats', page: 'chats', section: 'people' },
  { matches: (pathname) => pathname === '/auths', page: 'auths', section: 'people' },
  { matches: (pathname) => pathname === '/system', page: 'system', section: 'platform' },
  { matches: (pathname) => pathname === '/network', page: 'network', section: 'platform' },
  { matches: (pathname) => pathname === '/webhooks', page: 'webhooks', section: 'platform' },
  { matches: (pathname) => pathname === '/tools', page: 'tools', section: 'platform' },
  { matches: (pathname) => pathname === '/plugins', page: 'plugins', section: 'platform' },
  { matches: (pathname) => pathname === '/mock', page: 'mock', section: 'platform' },
  { matches: (pathname) => pathname === '/settings', page: 'settings', section: 'settings' },
  { matches: (pathname) => pathname === '/setup', page: 'setup', section: 'settings' },
];

// Pages that only exist while Developer mode is on.
const DEV_MODE_PATHS = new Set(['/plugins', '/mock']);

/** The sidebar's sections, in the current language. */
export function getNavigationSections(devMode = false): readonly NavSection[] {
  return navigationSections.map((section) => ({
    id: section.id,
    title: t(`nav.sections.${section.id}.title`),
    description: t(`nav.sections.${section.id}.description`),
    items: section.items
      .filter((item) => devMode || !DEV_MODE_PATHS.has(item.path))
      .map(({ id, ...item }) => ({ ...item, label: t(`nav.items.${id}`) })),
  }));
}

export function isNavItemActive(
  item: NavItem,
  pathname: string,
  search: string,
  routerActive: boolean
): boolean {
  const source = new URLSearchParams(search).get('source');
  const isSubscriptionsContext =
    pathname.startsWith('/users/') && source === 'subscriptions';

  switch (item.matchMode) {
    case 'root':
      return pathname === '/';
    case 'subscriptions':
      return routerActive || isSubscriptionsContext;
    case 'users':
      if (isSubscriptionsContext) return false;
      return routerActive;
    default:
      return routerActive;
  }
}

export function getPageMeta(pathname: string): PageMeta {
  const matched = pageMetaMatchers.find((entry) => entry.matches(pathname));
  if (matched) {
    return {
      title: t(`pages.${matched.page}.title`),
      section: t(`nav.sections.${matched.section}.title`),
      description: t(`pages.${matched.page}.description`),
    };
  }

  return {
    title: APP_TITLE,
    section: t('pages.fallback.section'),
    description: t('pages.fallback.description'),
  };
}

export function formatDocumentTitle(title: string): string {
  return title === APP_TITLE ? APP_TITLE : `${title} | ${APP_TITLE}`;
}

export function getDocumentTitle(pathname: string): string {
  const { title } = getPageMeta(pathname);
  return formatDocumentTitle(title);
}

export function getUserProfileDocumentTitle(username: string | null | undefined): string {
  const normalizedUsername = username?.trim().replace(/^@+/, '') ?? '';
  return formatDocumentTitle(normalizedUsername || t('pages.userProfile.title'));
}
