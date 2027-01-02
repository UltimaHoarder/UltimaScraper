import {
  SystemPulseDashboard,
  type AtlasDashboardParts,
} from '../../../../features/dashboard/SystemPulseDashboard';
import { AtlasOverview } from './AtlasOverview';
import { AtlasSystemSchematic } from './AtlasSystemSchematic';
import { WorkerArray } from './WorkerArray';
import './dashboard.css';

const atlasParts: AtlasDashboardParts = {
  Overview: AtlasOverview,
  Pipeline: AtlasSystemSchematic,
  WorkerArray,
};

export function Dashboard() {
  return <SystemPulseDashboard atlasParts={atlasParts} />;
}
