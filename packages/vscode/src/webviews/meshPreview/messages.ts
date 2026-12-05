import type {
  MeshPreviewResult,
  MeshPreviewScene,
  MeshSource,
  MeshUsagesResult,
} from "@px-lsp/protocol/meshPreview";

export type MeshSide = "current" | "vanilla";
export type AppToHost =
  | { type: "ready" | "refresh" }
  | { type: "openFile"; side: MeshSide; partId?: string; slot?: string }
  | { type: "compare"; enabled: boolean }
  | { type: "choose"; name: string; kind?: string; meshUri?: string; animation?: string }
  | { type: "animation"; id: string | undefined }
  | { type: "chooseMesh" }
  | { type: "openSource"; source: MeshSource }
  | { type: "openTexture"; partId?: string; particle?: true; slot: string; side: MeshSide }
  | { type: "usages"; side: MeshSide }
  | { type: "savePng"; dataUrl: string };

export type HostToApp =
  | { type: "scene"; scene: MeshPreviewScene; side: MeshSide }
  | { type: "choices"; choices: NonNullable<MeshPreviewResult["choices"]> }
  | { type: "loading"; side: MeshSide }
  | { type: "error"; message: string; side: MeshSide; meshRequired?: boolean }
  | { type: "usages"; result: MeshUsagesResult };
