export type Label =
  | "AircraftType"
  | "Aircraft"
  | "System"
  | "MelItem"
  | "Procedure"
  | "Capability"
  | "RepairCategory"
  | "AtaChapter"
  | "Source"
  | "Deferral"
  | "Relief"
  | "Flight"
  | "TechLogEntry"
  | "Asset"
  | "Airport";

export type Props = Record<string, string | number | boolean | null | string[]>;

export interface GraphNode {
  label: Label;
  id: string;
  props: Props;
}

export interface GraphEdge {
  type: string;
  from: { label: Label; id: string };
  to: { label: Label; id: string };
  props: Props;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Collect graph records before loading them into Relate. */
export function graphBuilder() {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const node = (label: Label, id: string, props: Props) => nodes.push({ label, id, props });
  const edge = (type: string, from: [Label, string], to: [Label, string], props: Props = {}) =>
    edges.push({ type, from: { label: from[0], id: from[1] }, to: { label: to[0], id: to[1] }, props });
  return { nodes, edges, node, edge };
}
