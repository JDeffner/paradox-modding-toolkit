import type { BankInfo, BinkInfo, FontInfo } from "../../media/formats";

export interface MediaState {
  name: string;
  kind: "bank" | "bink" | "font" | "audio" | "video";
  source?: string;
  info?: BankInfo | BinkInfo | FontInfo;
  decoderAvailable: boolean;
  playerAvailable: boolean;
}
export type HostMessage =
  | { type: "state"; state: MediaState }
  | { type: "error"; message: string }
  | { type: "busy"; message: string }
  | { type: "audio"; source: string; name: string };
export type ViewMessage =
  | { type: "ready" | "refresh" | "cancel" | "openExternal" | "configureDecoder" | "configurePlayer" }
  | { type: "sample"; bank: number; sample: number };
