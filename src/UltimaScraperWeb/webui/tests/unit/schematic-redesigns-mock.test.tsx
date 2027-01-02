import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignLab } from '../../src/features/mock/DesignLab';
import { SchematicRedesignsMock } from '../../src/features/mock/schematic-redesigns/SchematicRedesignsMock';
import { buildFleet, formatBytes, packetRate } from '../../src/features/mock/schematic-redesigns/systemModel';

const CONCEPT_IDS = ['datacenter', 'layers', 'city', 'orbital', 'circuit', 'graph', 'refinery', 'racks', 'transit', 'sankey'];

describe('buildFleet', () => {
  it('models clusters, hosts and workers in the real API shapes', () => {
    const fleet = buildFleet('nominal');
    expect(fleet.hosts).toHaveLength(6);
    expect(fleet.totals.workers).toBe(34);
    expect(fleet.hosts.filter((h) => h.backend.cluster_id === 'cl-atlas-a')).toHaveLength(3);
    expect(fleet.hosts.filter((h) => h.backend.cluster_id === 'cl-atlas-b')).toHaveLength(2);
    // A standalone backend has no cluster id.
    expect(fleet.hosts.find((h) => h.backend.hostname === 'datahoarders')?.backend.cluster_id).toBeNull();
    for (const cluster of fleet.clusters) {
      expect(cluster.databases).toHaveLength(6);
      expect(cluster.redis.streams.map((s) => s.key)).toEqual(['task', 'write', 'telemetry', 'leases']);
      expect(cluster.hostIds).toContain(cluster.writer.leaseHolder);
    }
  });

  it('builds a consistent graph', () => {
    const fleet = buildFleet('nominal', 3);
    const ids = new Set(fleet.nodes.map((n) => n.id));
    expect(ids.size).toBe(fleet.nodes.length);
    for (const edge of fleet.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
      expect(edge.rate).toBeGreaterThanOrEqual(0);
      expect(edge.rate).toBeLessThanOrEqual(1);
    }
    expect(fleet.nodes.filter((n) => n.kind === 'worker')).toHaveLength(34);
    expect(fleet.nodes.filter((n) => n.kind === 'database')).toHaveLength(18);
  });

  it('is deterministic for a scenario and tick', () => {
    expect(buildFleet('surge', 7).totals).toEqual(buildFleet('surge', 7).totals);
  });

  it('degraded: an offline host, a failing-over writer, a bloated DB and a nearly full drive', () => {
    const fleet = buildFleet('degraded');
    const a3 = fleet.hosts.find((h) => h.backend.hostname === 'atlas-a-03');
    expect(a3?.backend.status).toBe('offline');
    expect(a3?.backend.workers.every((w) => w.status === 'offline')).toBe(true);
    const atlasA = fleet.clusters.find((c) => c.name === 'Atlas-A');
    expect(atlasA?.writer.failingOver).toBe(true);
    expect(atlasA?.writer.leaseHolder).toBeNull();
    expect(atlasA?.databases.find((d) => d.site === 'loyalfans')).toMatchObject({ bloat_percent: 38, status: 'warning' });
    expect(fleet.hosts.flatMap((h) => h.drives).find((d) => d.path === '/mnt/b-nfs')?.percent_used).toBe(96);
    expect(fleet.totals.hostsOnline).toBe(5);
  });

  it('surge keeps every online worker busy; idle stops all traffic', () => {
    const surge = buildFleet('surge');
    expect(surge.totals.busy).toBe(surge.totals.workers);
    const idle = buildFleet('idle');
    expect(idle.totals.busy).toBe(0);
    expect(idle.totals.itemsPerSec).toBe(0);
    expect(idle.edges.filter((e) => e.kind !== 'control').every((e) => e.rate === 0)).toBe(true);
    expect(packetRate(0)).toBe(0);
  });

  it('formats sizes', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3 * 1024 ** 4)).toBe('3.0 TB');
  });
});

describe('SchematicRedesignsMock', () => {
  beforeEach(() => {
    // jsdom has no canvas or WebGL, so every concept shows its text fallback.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  it('is a Design lab category with ten concepts', () => {
    render(
      <MemoryRouter initialEntries={['/?category=schematic']}>
        <DesignLab />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: /System Schematic.*10 concepts/i })).toHaveAttribute('aria-pressed', 'true');
    const nav = screen.getByRole('navigation', { name: 'Schematic concepts' });
    expect(within(nav).getAllByRole('button')).toHaveLength(10);
  });

  it.each(CONCEPT_IDS)('renders the %s concept with a fallback', async (id) => {
    render(
      <MemoryRouter initialEntries={[`/?category=schematic&concept=${id}`]}>
        <SchematicRedesignsMock />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('schematic-fallback')).toHaveTextContent(/Atlas-A: 3 hosts/);
  });

  it('switches concepts from the navigation', () => {
    render(
      <MemoryRouter initialEntries={['/?category=schematic']}>
        <SchematicRedesignsMock />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Isometric Datacenter' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /10.*Volume Sankey/ }));
    expect(screen.getByRole('heading', { name: 'Volume Sankey' })).toBeInTheDocument();
  });

  it('inspects a host chosen with the keyboard picker, then follows a connection', () => {
    render(
      <MemoryRouter initialEntries={['/?category=schematic&concept=racks']}>
        <SchematicRedesignsMock />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('inspector-system')).toHaveTextContent('34');
    fireEvent.change(screen.getByRole('combobox', { name: 'Inspect part of the system' }), { target: { value: 'be-a1' } });
    const panel = screen.getByTestId('inspector-node');
    expect(within(panel).getByRole('heading', { name: 'atlas-a-01' })).toBeInTheDocument();
    expect(panel).toHaveTextContent('10.0.1.11');
    fireEvent.click(within(panel).getByRole('button', { name: /Staging · atlas-a-01/ }));
    expect(within(screen.getByTestId('inspector-node')).getByRole('heading', { name: 'Staging · atlas-a-01' })).toBeInTheDocument();
  });

  it('the degraded scenario shows in the readout', () => {
    render(
      <MemoryRouter initialEntries={['/?category=schematic&concept=transit']}>
        <SchematicRedesignsMock />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Degraded' }));
    expect(screen.getByText('Hosts').closest('div')).toHaveTextContent('5/6');
  });
});
