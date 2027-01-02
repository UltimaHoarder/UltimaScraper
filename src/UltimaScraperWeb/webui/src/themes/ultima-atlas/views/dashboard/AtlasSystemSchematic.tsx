import { useMemo, useState } from 'react';
import type { DashboardPipelineProps } from '../../../../features/dashboard/SystemPulseDashboard';
import { DatacenterSchematic } from '../../../../features/dashboard/schematic/DatacenterSchematic';
import { SystemInspector } from '../../../../features/dashboard/schematic/SystemInspector';
import { useLiveFleet } from '../../../../features/dashboard/schematic/liveFleet';
import { FLOW_LABELS, type FlowKind } from '../../../../features/dashboard/schematic/systemModel';
import { useI18n } from '../../../../i18n/i18n';

const FLOWS: FlowKind[] = ['task', 'media', 'write', 'telemetry'];

/** Dashboard card: the whole system as an isometric datacenter, from live data, with an inspector. */
export function AtlasSystemSchematic({ itemsPerSec, failureRate }: DashboardPipelineProps) {
  const { t } = useI18n();
  const [motion, setMotion] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rates = useMemo(() => ({ itemsPerSec, failureRate }), [itemsPerSec, failureRate]);
  const { fleet, loading } = useLiveFleet(rates);
  const totals = fleet.totals;
  return (
    <section className="system-pulse__panel atlas-schematic" aria-label={t('dashboard.pipeline.label')}>
      <header className="system-pulse__section-heading">
        <div>
          <span>
            {fleet.clusters.length} {fleet.clusters.length === 1 ? 'cluster' : 'clusters'} · {totals.hostsOnline}/{totals.hosts} hosts · {totals.busy}/{totals.workers} workers busy
          </span>
          <h2>{t('dashboard.pipeline.heading')}</h2>
        </div>
        <button type="button" onClick={() => setMotion(!motion)} aria-pressed={!motion}>
          {motion ? t('dashboard.pipeline.pauseMotion') : t('dashboard.pipeline.resumeMotion')}
        </button>
      </header>
      <div className="atlas-schematic__body">
        <div className="atlas-schematic__stage">
          {loading ? (
            <p className="system-pulse__empty">{t('dashboard.pipeline.sceneFallback')}</p>
          ) : (
            <DatacenterSchematic fleet={fleet} motion={motion} selectedId={selectedId} onSelect={setSelectedId} label={t('dashboard.pipeline.label')} />
          )}
          <div className="scm-legend">
            {FLOWS.map((kind) => <span key={kind}><i className={`is-${kind}`} />{FLOW_LABELS[kind]}</span>)}
            <span><i className="is-warning" />Warning</span>
            <span><i className="is-offline" />Offline</span>
          </div>
        </div>
        <SystemInspector fleet={fleet} selectedId={selectedId} onSelect={setSelectedId} />
      </div>
    </section>
  );
}
