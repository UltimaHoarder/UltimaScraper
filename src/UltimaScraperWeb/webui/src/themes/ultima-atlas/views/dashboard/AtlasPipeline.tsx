import { lazy, Suspense, useState } from 'react';
import type { DashboardPipelineProps } from '../../../../features/dashboard/SystemPulseDashboard';
import { useI18n } from '../../../../i18n/i18n';

const InfrastructureScene = lazy(() => import('./InfrastructureScene'));

export function AtlasPipeline(props: DashboardPipelineProps) {
  const [motion, setMotion] = useState(true);
  const { t } = useI18n();
  return (
    <section className="system-pulse__panel atlas-infrastructure" aria-label={t('dashboard.pipeline.label')}>
      <div className="atlas-infrastructure-heading"><span>{t('dashboard.pipeline.heading')}</span><button type="button" onClick={() => setMotion(!motion)} aria-pressed={!motion}>{motion ? t('dashboard.pipeline.pauseMotion') : t('dashboard.pipeline.resumeMotion')}</button></div>
      <Suspense fallback={<div className="atlas-scene-fallback" aria-hidden="true">{t('dashboard.pipeline.sceneFallback')}</div>}>
        <InfrastructureScene motion={motion} active={Boolean(props.activeWorkers)} />
      </Suspense>
      <div className="atlas-pipeline-labels"><span>{t('dashboard.pipeline.workerPool')}<b>{props.workers == null ? '--' : t('dashboard.pipeline.units', { count: props.workers })}</b></span><span>{t('dashboard.pipeline.routeNetwork')}<b>{props.routes == null ? '--' : t('dashboard.pipeline.proxies', { count: props.routes })}</b></span><span>{t('dashboard.pipeline.dataVault')}<b>{t('dashboard.pipeline.storagePipeline')}</b></span></div>
      <div className="atlas-backend-strip">
        <span>{t('dashboard.pipeline.node')} <b>{props.backendId || '--'}</b></span>
        <span>{t('dashboard.pipeline.mode')} <b>{props.distributed == null ? '--' : props.distributed ? t('dashboard.pipeline.distributed') : t('dashboard.pipeline.local')}</b></span>
        <span>{t('dashboard.pipeline.redis')} <b className={props.redisConnected === false && props.distributed ? 'is-warning' : ''}>{props.distributed === false ? t('dashboard.pipeline.notRequired') : props.redisConnected == null ? '--' : props.redisConnected ? t('dashboard.pipeline.connected') : t('dashboard.pipeline.disconnected')}</b></span>
      </div>
    </section>
  );
}
