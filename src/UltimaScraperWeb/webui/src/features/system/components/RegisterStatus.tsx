import { stateLabel } from '../lib/systemOverview';
import type { RegisterHealth, RegisterWorkerState } from '../systemFleetRegisterData';

export function StateBadge({ state, label }: { state: RegisterHealth | RegisterWorkerState; label?: string }) {
  return <span className={`fleet-register-state fleet-register-state--${state}`}><i aria-hidden="true" />{label ?? stateLabel(state)}</span>;
}

export function LoadMeter({ value, label }: { value: number; label: string }) {
  const boundedValue = Math.min(100, Math.max(0, value));
  return <div className="fleet-register-meter" role="meter" aria-label={label} aria-valuenow={Number(boundedValue.toFixed(1))} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${boundedValue}%` }} /></div>;
}
