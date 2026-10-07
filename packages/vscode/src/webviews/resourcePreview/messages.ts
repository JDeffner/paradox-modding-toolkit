export interface ResourceRow {
  id: string;
  value: string;
  line: number;
  status: string;
  preview: "texture" | "media" | "mesh" | "source" | "missing";
  thumbnail?: string;
}
export type HostToApp =
  | {
      type: "inspection";
      revision: number;
      title: string;
      dirty: boolean;
      properties: { name: string; value: string; line: number }[];
      resources: ResourceRow[];
      warnings: string[];
      page: number;
      more: boolean;
    }
  | { type: "thumbnail"; revision: number; id: string; uri?: string; error?: string }
  | { type: "error"; message: string };
export type AppToHost =
  | { type: "ready" | "refresh" | "source" }
  | { type: "page"; page: number }
  | { type: "open" | "thumbnail"; revision: number; id: string };
