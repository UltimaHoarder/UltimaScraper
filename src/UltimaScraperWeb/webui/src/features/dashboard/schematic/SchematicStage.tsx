import { useMemo, useRef } from 'react';
import type { SystemFleet } from './systemModel';
import { useSchematicLoop, type SchematicFactory } from './useSchematicLoop';
import './schematic.css';

/** What every concept's renderer reads each frame. */
export interface SceneInput {
  fleet: SystemFleet;
  selectedId: string | null;
}

export interface ConceptProps {
  fleet: SystemFleet;
  motion: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

/** Host element, render loop, picking and text fallback shared by every concept. */
export function SchematicStage({
  create,
  fleet,
  motion,
  selectedId,
  onSelect,
  label,
}: ConceptProps & { create: SchematicFactory<SceneInput>; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const input = useMemo(() => ({ fleet, selectedId }), [fleet, selectedId]);
  const unavailable = useSchematicLoop(host, create, input, motion, onSelect);
  const t = fleet.totals;
  const summary = `${label}: ${fleet.clusters.length} clusters, ${t.hostsOnline} of ${t.hosts} hosts online, ${t.busy} of ${t.workers} workers busy, ${Math.round(t.itemsPerSec)} items per second, ${t.taskDepth.toLocaleString()} tasks queued.`;
  return (
    <figure className="scm-stage" data-testid="schematic-stage">
      <div className="scm-canvas" ref={host} aria-hidden="true" />
      {unavailable && (
        <div className="scm-fallback" data-testid="schematic-fallback">
          {fleet.clusters.map((c) => `${c.name}: ${c.hostIds.length} hosts`).join(' · ')} · Redis · writer · {fleet.clusters.reduce((n, c) => n + c.databases.length, 0)} databases ·{' '}
          {t.busy}/{t.workers} workers
        </div>
      )}
      <figcaption className="sr-only">{summary}</figcaption>
    </figure>
  );
}
