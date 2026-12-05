/** Source shapes verified against installed .particle2, .compound and .editordata files. */
export interface ParticleLink {
  pin: string;
  node: number;
  output: string;
}
export interface ParticleGraphNode {
  id: number;
  kind: string;
  properties: { path: number[]; name: string; value: string }[];
  inputs: string[];
  outputs: string[];
  links: ParticleLink[];
}
export interface ParticleGraph {
  nodes: ParticleGraphNode[];
  compound: boolean;
}
export interface ParticlePosition {
  x: number;
  y: number;
}
export interface ParticleLayout {
  positions: Record<string, ParticlePosition>;
}
export interface ParticleTemplate {
  key: string;
  label: string;
  source: string;
  nodeId: number;
  inputs: string[];
  outputs: string[];
}
export interface SourceEdit {
  start: number;
  end: number;
  text: string;
}
export type ParticleMutation =
  | { type: "property"; id: number; path: number[]; value: string }
  | { type: "link"; id: number; pin: string; node: number; output: string }
  | { type: "unlink"; id: number; pin: string }
  | { type: "delete"; id: number }
  | { type: "duplicate"; id: number }
  | { type: "add"; template: string };
