import { FLOW_LABELS, formatBytes, formatRate, nodeById, type NodeKind, type SystemFleet } from './systemModel';
import './schematic.css';

const KIND_LABELS: Record<NodeKind, string> = {
  client: 'Client', webui: 'WebUI server', api: 'Backend API', site: 'Site', proxy: 'Proxy region', cluster: 'Cluster',
  host: 'Host / backend', worker: 'Worker', redis: 'Redis', stream: 'Redis stream', writer: 'Leased DB writer',
  database: 'PostgreSQL database', staging: 'Staging', drive: 'Drive',
};
const KIND_ORDER: NodeKind[] = ['cluster', 'host', 'worker', 'api', 'redis', 'stream', 'writer', 'database', 'staging', 'drive', 'webui', 'client', 'proxy', 'site'];

/** Side panel: details of whatever part of the system is selected, plus a keyboard way to select. */
export function SystemInspector({ fleet, selectedId, onSelect }: { fleet: SystemFleet; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const node = nodeById(fleet, selectedId);
  const t = fleet.totals;
  const related = node
    ? fleet.edges.filter((e) => e.kind !== 'control' || e.label).filter((e) => e.from === node.id || e.to === node.id)
    : [];
  return (
    <aside className="scm-inspector" aria-label="System inspector">
      <label className="scm-jump">
        <span>Inspect</span>
        <select aria-label="Inspect part of the system" value={selectedId ?? ''} onChange={(event) => onSelect(event.target.value || null)}>
          <option value="">Whole system</option>
          {KIND_ORDER.map((kind) => {
            const items = fleet.nodes.filter((n) => n.kind === kind);
            return items.length ? (
              <optgroup key={kind} label={KIND_LABELS[kind]}>
                {items.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>

      {node ? (
        <div className="scm-inspector-body" data-testid="inspector-node">
          <span className={`scm-health is-${node.health}`}>{KIND_LABELS[node.kind]} · {node.health}</span>
          <h3>{node.label}</h3>
          <dl>
            {node.facts.map(([key, value]) => (
              <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
            ))}
          </dl>
          {related.length > 0 && (
            <>
              <h4>Connections</h4>
              <ul className="scm-links">
                {related.slice(0, 12).map((edge) => {
                  const otherId = edge.from === node.id ? edge.to : edge.from;
                  const other = nodeById(fleet, otherId);
                  return (
                    <li key={edge.id}>
                      <button type="button" onClick={() => onSelect(otherId)}>
                        <i className={`is-${edge.kind}`} />
                        {edge.from === node.id ? '→' : '←'} {other?.label ?? otherId}
                      </button>
                      <small>{FLOW_LABELS[edge.kind]}{edge.label ? ` · ${edge.label}` : ''}</small>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <button type="button" className="scm-clear" onClick={() => onSelect(null)}>Back to whole system</button>
        </div>
      ) : (
        <div className="scm-inspector-body" data-testid="inspector-system">
          <span className="scm-health is-active">Whole system</span>
          <h3>UltimaScraper fleet</h3>
          <dl>
            <div><dt>Clusters</dt><dd>{fleet.clusters.length}</dd></div>
            <div><dt>Hosts online</dt><dd>{t.hostsOnline}/{t.hosts}</dd></div>
            <div><dt>Workers busy</dt><dd>{t.busy}/{t.workers}</dd></div>
            <div><dt>Items</dt><dd>{formatRate(t.itemsPerSec, 'item')}</dd></div>
            <div><dt>Media in</dt><dd>{formatBytes(t.mediaBytesPerSec)}/s</dd></div>
            <div><dt>Task streams</dt><dd>{t.taskDepth.toLocaleString()} queued</dd></div>
            <div><dt>Write streams</dt><dd>{t.writeDepth.toLocaleString()} pending</dd></div>
            <div><dt>DB writes</dt><dd>{formatRate(t.rowsPerSec, 'row')}</dd></div>
            <div><dt>Databases</dt><dd>{formatBytes(t.dbBytes)}</dd></div>
            <div><dt>Storage free</dt><dd>{formatBytes(t.storageFreeBytes)} of {formatBytes(t.storageTotalBytes)}</dd></div>
            <div><dt>Failures</dt><dd>{(t.failureRate * 100).toFixed(1)}%</dd></div>
          </dl>
          <p className="scm-hint">Click any part of the schematic, or pick one above, to inspect it.</p>
        </div>
      )}
    </aside>
  );
}
