import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { WorkerInfo } from '../../../../api/types/system';
import { formatNumber, useI18n } from '../../../../i18n/i18n';
import { workerStatusLabel } from '../../../../i18n/statusLabels';

export function WorkerArray({ workers }: { workers: WorkerInfo[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { t } = useI18n();
  const selected = workers.find((worker) => worker.worker_id === selectedId);
  return (
    <div className="atlas-worker-array">
      <div className="atlas-worker-legend"><span className="is-busy">{t('workerStatus.busy')}</span><span className="is-idle">{t('workerStatus.idle')}</span><span className="is-offline">{t('workerStatus.offline')}</span><Link to="/system">{t('dashboard.workerArray.allWorkers')}</Link></div>
      <div className="atlas-worker-units" aria-label={t('dashboard.workerArray.unitsLabel')}>
        {workers.map((worker, index) => <button type="button" key={worker.worker_id} className={`is-${worker.status}`} title={`${worker.worker_id}: ${workerStatusLabel(t, worker.status)}`} aria-label={`${worker.worker_id}: ${workerStatusLabel(t, worker.status)}`} aria-pressed={worker.worker_id === selectedId} onClick={() => setSelectedId(worker.worker_id)}><i aria-hidden="true" /><span>{String(index + 1).padStart(3, '0')}</span></button>)}
      </div>
      {selected && <section className="atlas-worker-dossier" aria-label={t('dashboard.workerArray.detailsLabel')} aria-live="polite">
        <header><span>{t('dashboard.workerArray.unit')}</span><button type="button" onClick={() => setSelectedId(null)} aria-label={t('dashboard.workerArray.close')}>X</button></header>
        <strong>{selected.worker_id}</strong>
        <dl><div><dt>{t('dashboard.workerArray.state')}</dt><dd>{workerStatusLabel(t, selected.status)}</dd></div><div><dt>{t('dashboard.workerArray.completedJobs')}</dt><dd>{formatNumber(selected.jobs_completed)}</dd></div><div><dt>{t('dashboard.workerArray.assigned')}</dt><dd>{selected.current_job || t('dashboard.workerArray.none')}</dd></div></dl>
      </section>}
    </div>
  );
}
