import type { AuthCredential, AuthEditRequest } from '../../../api/types/auths';
import type { NetworkProxy } from '../../../api/types/network';

/** The proxies and proxy groups an account's tasks spread across. */
export interface ProxyPool {
  proxyIds: string[];
  proxyGroups: string[];
}

type PooledAuth = Pick<AuthCredential, 'proxy_id' | 'proxy_ids' | 'proxy_groups'>;

/**
 * The account's chosen proxies, primary first. A backend that predates proxy
 * pools sends only `proxy_id`, which is then the whole list.
 */
export function authProxyIds(auth: PooledAuth): string[] {
  if (auth.proxy_ids && auth.proxy_ids.length > 0) {
    return [...auth.proxy_ids];
  }
  return auth.proxy_id ? [auth.proxy_id] : [];
}

export function authProxyGroups(auth: PooledAuth): string[] {
  return [...(auth.proxy_groups ?? [])];
}

export function authProxyPool(auth: PooledAuth): ProxyPool {
  return { proxyIds: authProxyIds(auth), proxyGroups: authProxyGroups(auth) };
}

/**
 * The edit-request fields for a pool. `proxy_id` is the first chosen proxy,
 * or null; the backend picks a group member when only groups are chosen.
 */
export function proxyPoolRequest(pool: ProxyPool): Pick<
  AuthEditRequest,
  'proxy_id' | 'proxy_ids' | 'proxy_groups'
> {
  return {
    proxy_id: pool.proxyIds[0] ?? null,
    proxy_ids: [...pool.proxyIds],
    proxy_groups: [...pool.proxyGroups],
  };
}

export function sameProxyPool(a: ProxyPool, b: ProxyPool): boolean {
  const sameList = (x: string[], y: string[]) =>
    x.length === y.length && x.every((value, index) => value === y[index]);
  return (
    sameList(a.proxyIds, b.proxyIds) &&
    sameList([...a.proxyGroups].sort(), [...b.proxyGroups].sort())
  );
}

/** How an account reaches a proxy: picked directly, through a group, or not at all. */
export type ProxyUse = { kind: 'direct' } | { kind: 'group'; group: string } | null;

export function proxyUseOf(auth: PooledAuth, proxy: Pick<NetworkProxy, 'url' | 'group'>): ProxyUse {
  if (auth.proxy_id === proxy.url || authProxyIds(auth).includes(proxy.url)) {
    return { kind: 'direct' };
  }
  const group = proxy.group?.trim();
  if (group && authProxyGroups(auth).includes(group)) {
    return { kind: 'group', group };
  }
  return null;
}

/**
 * The edit that takes one proxy out of an account's pool, or null when it is
 * the account's only proxy (then the caller clears the assignment instead).
 */
export function removeProxyFromPool(
  auth: PooledAuth,
  proxyUrl: string,
): Pick<AuthEditRequest, 'proxy_id' | 'proxy_ids' | 'proxy_groups'> | null {
  const proxyIds = authProxyIds(auth);
  const proxyGroups = authProxyGroups(auth);
  const remaining = proxyIds.filter((url) => url !== proxyUrl);
  if (remaining.length === 0 && proxyGroups.length === 0) {
    return null;
  }
  return proxyPoolRequest({ proxyIds: remaining, proxyGroups });
}

/** Distinct, sorted group names of the given proxies. */
export function proxyGroupNames(proxies: Pick<NetworkProxy, 'group'>[]): string[] {
  const names = new Set<string>();
  for (const proxy of proxies) {
    const name = proxy.group?.trim();
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}
