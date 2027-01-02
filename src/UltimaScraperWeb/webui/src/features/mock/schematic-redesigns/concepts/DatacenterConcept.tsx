import type { ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { DatacenterSchematic } from '../../../dashboard/schematic/DatacenterSchematic';

/** Concept 1: the dashboard's datacenter schematic, driven by the sample fleet. */
export function DatacenterConcept(props: ConceptProps) {
  return <DatacenterSchematic {...props} />;
}
