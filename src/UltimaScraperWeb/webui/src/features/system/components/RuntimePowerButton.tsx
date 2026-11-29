import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { controlRuntimePower, getBackendStatus } from '../../../api/system';
import type { RuntimePowerAction, RuntimeServiceTarget } from '../../../api/types/system';
import { ToastPortal, type ToastPortalState } from '../../../shared/ui/ToastPortal';
import { RestartRuntimeModal } from '../RestartRuntimeModal';
import { setRuntimeRestarting } from '../lib/runtimeRestart';
import './RuntimePowerButton.css';

/** One header control to restart some or all services, or shut UltimaScraper down. */
export function RuntimePowerButton() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [restartStartedAt, setRestartStartedAt] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastPortalState | null>(null);

  const power = useMutation({
    mutationFn: ({ action, targets }: { action: RuntimePowerAction; targets?: RuntimeServiceTarget[] }) =>
      controlRuntimePower(action, targets),
    onSuccess: (result) => {
      setOpen(false);
      if (result.action === 'shutdown') {
        setToast({
          id: 'runtime-power',
          title: 'UltimaScraper is shutting down',
          message: 'Every service, including this web UI, is stopping. Start it again on the machine that runs it.',
          type: 'warning',
        });
        return;
      }
      setRestartStartedAt(Date.now());
      setRuntimeRestarting(true);
      setToast({
        id: 'runtime-power',
        title: 'Restarting UltimaScraper',
        message: 'The selected services are stopping and will start again. This page reconnects when they are back.',
        type: 'info',
      });
    },
    onError: (error) => {
      setToast({
        id: 'runtime-power',
        title: 'UltimaScraper could not be restarted or stopped',
        message: error instanceof Error ? error.message : 'The launcher did not accept the request.',
        type: 'error',
      });
    },
  });

  // Polled only while a restart is under way, to notice the API answering again.
  const status = useQuery({
    queryKey: ['system', 'backend'],
    queryFn: getBackendStatus,
    enabled: restartStartedAt !== null,
    refetchInterval: 2000,
    retry: false,
  });
  const reconnected =
    restartStartedAt !== null && !!status.data && !status.isError && status.dataUpdatedAt > restartStartedAt;

  useEffect(() => {
    if (!reconnected) return;
    void queryClient.invalidateQueries();
    // Adjusting state from an external signal: the query answering again.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRestartStartedAt(null);
    setRuntimeRestarting(false);
    setToast({ id: 'runtime-power', title: 'UltimaScraper reconnected', message: 'The runtime is online and responding.', type: 'success' });
  }, [reconnected, queryClient]);

  const restarting = power.isPending || restartStartedAt !== null;
  const stopped = power.isSuccess && power.data?.action === 'shutdown';

  return (
    <>
      <button
        type="button"
        className="runtime-power-btn"
        onClick={() => setOpen(true)}
        disabled={restarting || stopped}
        aria-haspopup="dialog"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={restarting ? 'is-spinning' : undefined}
        >
          {restarting ? (
            <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
          ) : (
            <>
              <path d="M12 2v10" />
              <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
            </>
          )}
        </svg>
        <span>{stopped ? 'Stopped' : restarting ? 'Restarting…' : 'Restart / Shut down'}</span>
      </button>

      <RestartRuntimeModal
        isOpen={open}
        isPending={power.isPending}
        onClose={() => setOpen(false)}
        onConfirm={(targets) => power.mutate({ action: 'restart', targets })}
        onShutdown={() => power.mutate({ action: 'shutdown' })}
      />

      <ToastPortal toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
