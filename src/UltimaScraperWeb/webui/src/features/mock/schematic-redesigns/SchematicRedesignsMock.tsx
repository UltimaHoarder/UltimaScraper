import { useState, type ComponentType } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ConceptProps } from '../../dashboard/schematic/SchematicStage';
import { SystemInspector } from '../../dashboard/schematic/SystemInspector';
import { FLOW_LABELS, useSystemFleet, type FleetScenario, type FlowKind } from './systemModel';
import { DatacenterConcept } from './concepts/DatacenterConcept';
import { LayerStackConcept } from './concepts/LayerStackConcept';
import { DataCityConcept } from './concepts/DataCityConcept';
import { OrbitalConcept } from './concepts/OrbitalConcept';
import { CircuitBoardConcept } from './concepts/CircuitBoardConcept';
import { ForceGraphConcept } from './concepts/ForceGraphConcept';
import { RefineryConcept } from './concepts/RefineryConcept';
import { RackElevationConcept } from './concepts/RackElevationConcept';
import { TransitMapConcept } from './concepts/TransitMapConcept';
import { SankeyConcept } from './concepts/SankeyConcept';
import './SchematicRedesignsMock.css';

const SCHEMATIC_CONCEPTS: ReadonlyArray<{ id: string; name: string; kind: string; represents: string; component: ComponentType<ConceptProps> }> = [
  { id: 'datacenter', name: 'Isometric Datacenter', kind: '3D', represents: 'The physical picture: each cluster a platform of racks, with its Redis tower, DB writer, PostgreSQL stack and storage shelves. Packets run site → proxy → worker → staging → drive, and receipts run → write stream → writer → database.', component: DatacenterConcept },
  { id: 'layers', name: 'Exploded Layer Stack', kind: '3D', represents: 'How the system is put together: Edge, Control, Coordination, Execution and Persistence as stacked slabs, with traffic as beams between layers.', component: LayerStackConcept },
  { id: 'city', name: 'Data City', kind: '3D', represents: 'Each cluster a district and each host a building (height = load, lit windows = busy workers). Redis is the plaza, databases are vaults, drives are warehouses, and tasks drive the roads.', component: DataCityConcept },
  { id: 'orbital', name: 'Orbital System', kind: '3D', represents: 'The WebUI at the centre, each cluster a planet (its Redis) with hosts as moons and workers as satellites. Database rings circle each planet, and sites send traffic in from the outer beacons.', component: OrbitalConcept },
  { id: 'circuit', name: 'Circuit Board', kind: '3D', represents: 'The system as a board: hosts are chips with worker pins, Redis is RAM, databases are capacitors and drives are storage chips. Pulses run along traces, one colour per kind of traffic.', component: CircuitBoardConcept },
  { id: 'graph', name: 'Force Graph', kind: '3D', represents: 'Every node in the system and every connection between them, with clusters wrapped in hulls. Drag to turn it.', component: ForceGraphConcept },
  { id: 'refinery', name: 'Refinery Floor', kind: '3D', represents: 'A factory: intake from the sites through proxy gates, one conveyor per cluster with workers as stations, Redis as hoppers, the writer as a press, and silos and warehouses at the end. Failures drop into the reject bin.', component: RefineryConcept },
  { id: 'racks', name: 'Rack Elevation', kind: '3D', represents: 'Front view of the hardware: a cabinet per cluster with Redis, writer, database and host units, worker LEDs, disk bays, and lit cables between cabinets.', component: RackElevationConcept },
  { id: 'transit', name: 'Transit Map', kind: '2D', represents: 'A metro map of the flows: Task, Media, Write, Telemetry and Control lines, with Redis as the interchange in every cluster. Trains run at the flow rate.', component: TransitMapConcept },
  { id: 'sankey', name: 'Volume Sankey', kind: '2D', represents: 'Where the volume goes: band width = items/s from sites → proxy regions → clusters → hosts → storage type or failure.', component: SankeyConcept },
];

const SCENARIOS: Array<{ id: FleetScenario; label: string }> = [
  { id: 'nominal', label: 'Nominal' },
  { id: 'surge', label: 'Surge' },
  { id: 'degraded', label: 'Degraded' },
  { id: 'idle', label: 'Idle' },
];
const FLOWS: FlowKind[] = ['task', 'media', 'write', 'telemetry', 'control'];

/** Design lab: ten ways to draw the whole UltimaScraper system. */
export function SchematicRedesignsMock() {
  const [scenario, setScenario] = useState<FleetScenario>('nominal');
  const [motion, setMotion] = useState(true);
  const [live, setLive] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const active = SCHEMATIC_CONCEPTS.find((concept) => concept.id === params.get('concept')) ?? SCHEMATIC_CONCEPTS[0];
  const fleet = useSystemFleet(scenario, live);
  const index = SCHEMATIC_CONCEPTS.indexOf(active);
  const Concept = active.component;

  const selectConcept = (id: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('category', 'schematic');
      next.set('concept', id);
      return next;
    });
  };
  const t = fleet.totals;

  return (
    <div className="scm-lab" data-testid="schematic-redesigns-mock">
      <div className="scm-controls">
        <nav className="scm-concepts" aria-label="Schematic concepts">
          {SCHEMATIC_CONCEPTS.map((concept, i) => (
            <button type="button" key={concept.id} aria-pressed={active.id === concept.id} onClick={() => selectConcept(concept.id)}>
              <span>{String(i + 1).padStart(2, '0')}</span>
              {concept.name}
              <em>{concept.kind}</em>
            </button>
          ))}
        </nav>
        <label className="scm-concept-select">
          <span>Concept</span>
          <select aria-label="Schematic concept" value={active.id} onChange={(event) => selectConcept(event.target.value)}>
            {SCHEMATIC_CONCEPTS.map((concept, i) => (
              <option key={concept.id} value={concept.id}>{String(i + 1).padStart(2, '0')} · {concept.name} ({concept.kind})</option>
            ))}
          </select>
        </label>
      </div>

      <div className="scm-toolbar" role="toolbar" aria-label="Schematic simulation controls">
        <div className="scm-group" role="group" aria-label="Scenario">
          <span className="scm-group-label">Scenario</span>
          {SCENARIOS.map((item) => (
            <button type="button" key={item.id} aria-pressed={scenario === item.id} onClick={() => setScenario(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="scm-group">
          <button type="button" aria-pressed={!motion} onClick={() => setMotion((value) => !value)}>
            {motion ? 'Pause motion' : 'Resume motion'}
          </button>
          <button type="button" aria-pressed={!live} onClick={() => setLive((value) => !value)}>
            {live ? 'Freeze telemetry' : 'Resume telemetry'}
          </button>
        </div>
      </div>

      <article className="scm-card">
        <header className="scm-card-header">
          <div>
            <span>System schematic · concept {String(index + 1).padStart(2, '0')} · {active.kind}</span>
            <h2>{active.name}</h2>
          </div>
          <dl className="scm-readout">
            <div><dt>Hosts</dt><dd>{t.hostsOnline}/{t.hosts}</dd></div>
            <div><dt>Workers</dt><dd>{t.busy}/{t.workers}</dd></div>
            <div><dt>Items/s</dt><dd>{t.itemsPerSec.toFixed(0)}</dd></div>
            <div><dt>Queued</dt><dd>{t.taskDepth.toLocaleString()}</dd></div>
          </dl>
        </header>
        <p className="scm-represents">{active.represents}</p>
        <div className="scm-workspace">
          <section className="scm-concept" aria-label={active.name}>
            <Concept fleet={fleet} motion={motion} selectedId={selectedId} onSelect={setSelectedId} />
            <div className="scm-legend">
              {FLOWS.map((kind) => <span key={kind}><i className={`is-${kind}`} />{FLOW_LABELS[kind]}</span>)}
              <span><i className="is-warning" />Warning</span>
              <span><i className="is-offline" />Offline</span>
            </div>
          </section>
          <SystemInspector fleet={fleet} selectedId={selectedId} onSelect={setSelectedId} />
        </div>
      </article>
    </div>
  );
}
