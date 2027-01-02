import { useEffect, useState, type ReactNode } from 'react';
import axios from 'axios';
import { useQuery } from '@tanstack/react-query';
import { listActiveWebUI } from '../../../api/plugins';
import { useAppBootstrap } from '../../../app/bootstrap/AppBootstrapProvider';
import { initPluginHost, pluginRegistry } from '../lib/pluginHost';
import { pluginTransport } from '../lib/pluginClient';
import { PluginResourceHost } from '../lib/pluginResources';
import { useNativePluginTrust } from '../lib/useNativePluginTrust';
import { useDevMode } from '../../settings/hooks/useWebUIPreferences';
import './plugin-sdk.css';

function isAuthRefusal(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === 401 || status === 403;
}

export function PluginHostProvider({ children }: { children: ReactNode }) {
  const [host] = useState(() => new PluginResourceHost());
  useEffect(() => {
    initPluginHost();
    pluginRegistry.setTransport(pluginTransport);
    return () => host.dispose();
  }, [host]);

  // Plugins only run while Developer mode is on and the backend has bootstrapped.
  const devMode = useDevMode();
  const { bootstrap } = useAppBootstrap();
  const { data: activePlugins, isError } = useQuery({
    queryKey: ['active-plugins-webui'],
    enabled: devMode && Boolean(bootstrap),
    queryFn: listActiveWebUI,
    retry: false,
    staleTime: 10_000,
    refetchInterval: (query) => (isAuthRefusal(query.state.error) ? false : 10_000),
  });

  const { allowed: allowNative, known: trustKnown } = useNativePluginTrust();

  useEffect(() => {
    if (!devMode || isError) host.sync([]);
    // Native code waits until this backend's trust is known.
    else if (activePlugins && trustKnown) host.sync(activePlugins, { allowNative });
  }, [activePlugins, allowNative, devMode, host, isError, trustKnown]);

  return <>{children}</>;
}
