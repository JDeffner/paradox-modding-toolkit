import type {
  ParticleGraph,
  ParticleLayout,
  ParticleMutation,
  ParticlePosition,
} from "@px-lsp/server/particles/types";

export type ParticleHostMessage =
  | {
      type: "state";
      revision: number;
      name: string;
      graph: ParticleGraph;
      layout: ParticleLayout;
      templates: { key: string; label: string }[];
      readonly: boolean;
      dirty: boolean;
      panel: { width: number; collapsed: boolean };
    }
  | { type: "error"; message: string };
export type ParticleAppMessage =
  | { type: "ready" | "refresh" | "source" | "preview" | "templates" | "save" | "undo" | "redo" }
  | { type: "mutate"; revision: number; mutation: ParticleMutation }
  | { type: "position"; revision: number; id: number; position: ParticlePosition }
  | { type: "panel"; width: number; collapsed: boolean };
