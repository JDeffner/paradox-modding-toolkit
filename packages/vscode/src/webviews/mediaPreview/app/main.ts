import type { HostMessage, MediaState, ViewMessage } from "../messages";
import { el } from "../../shared/dom";
import { installTips } from "../../shared/tips";

declare function acquireVsCodeApi(): { postMessage(message: ViewMessage): void };
const vscode = acquireVsCodeApi();
const send = (message: ViewMessage) => vscode.postMessage(message);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const content = $("content");
let font: FontFace | undefined;
let generation = 0;
let audio: HTMLAudioElement | undefined;
const status = (message: string, busy = false) => {
  $("status").textContent = message;
  $("cancel").hidden = !busy;
};
const button = (label: string, action: () => void) => {
  const control = document.createElement("button");
  control.className = "px-btn";
  control.dataset.variant = "outline";
  control.textContent = label;
  control.onclick = action;
  return control;
};
const detail = (label: string, value: string | number) => {
  const item = el("div");
  item.append(el("dt", "", label), el("dd", "", String(value)));
  $("details").append(item);
};
function stopMedia(): void {
  for (const media of document.querySelectorAll("audio,video")) {
    const element = media as HTMLMediaElement;
    element.pause();
    element.removeAttribute("src");
    element.load();
  }
  if (font) {
    document.fonts.delete(font);
    font = undefined;
  }
  audio = undefined;
}
function player(kind: "audio" | "video", source?: string): HTMLMediaElement {
  const element = document.createElement(kind);
  element.controls = true;
  element.preload = "metadata";
  if (source) element.src = source;
  element.onerror = () =>
    status("The browser could not play this media format. The source file was not changed.");
  content.append(element);
  return element;
}
async function render(next: MediaState): Promise<void> {
  const revision = ++generation;
  stopMedia();
  content.replaceChildren();
  $("details").replaceChildren();
  $("title").textContent = next.name;
  status("");
  if (next.kind === "audio" || next.kind === "video") {
    player(next.kind, next.source);
    return;
  }
  const info = next.info;
  if (!info) {
    status("Media metadata is unavailable.");
    return;
  }
  if (info.kind === "bink2") {
    detail("Size", `${info.width} × ${info.height}`);
    detail("Frames", info.frameCount);
    detail("Frame rate", (info.fpsNumerator / info.fpsDenominator).toFixed(2));
    detail("Duration", `${info.durationSeconds.toFixed(2)} s`);
    content.append(
      el(
        "p",
        "notice",
        "Bink 2 playback uses your installed RAD player. This preview inspects the video header; it does not decode the video."
      )
    );
    content.append(
      button(next.playerAvailable ? "Play in RAD player" : "Set Bink player", () =>
        send({ type: next.playerAvailable ? "openExternal" : "configurePlayer" })
      )
    );
    return;
  }
  if (info.kind === "truetype" || info.kind === "opentype") {
    detail("Family", info.family ?? "Unnamed");
    detail("Style", info.style ?? "Unknown");
    detail("Format", info.kind);
    detail("Tables", info.tables.length);
    const controls = el("div", "controls");
    const label = document.createElement("label");
    label.textContent = "Size";
    const size = document.createElement("input");
    size.type = "range";
    size.min = "12";
    size.max = "120";
    size.value = "36";
    size.setAttribute("aria-label", "Specimen size");
    const pixels = el("span", "", "36 px");
    label.append(size, pixels);
    controls.append(label);
    const sample = document.createElement("textarea");
    sample.id = "specimen";
    sample.className = "px-input";
    sample.setAttribute("aria-label", "Font specimen text");
    sample.value =
      "The quick brown fox jumps over the lazy dog.\nABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 !?.,:;()[]\nÀÉÖÜß æ œ 한국어 日本語 中文";
    sample.style.fontSize = "36px";
    size.oninput = () => {
      sample.style.fontSize = `${size.value}px`;
      pixels.textContent = `${size.value} px`;
    };
    content.append(controls, sample);
    status("Loading font…");
    try {
      const face = new FontFace(`PxSpecimen${revision}`, `url(${JSON.stringify(next.source)})`);
      await face.load();
      if (revision !== generation) return;
      font = face;
      document.fonts.add(face);
      sample.style.fontFamily = `"${face.family}"`;
      status("");
    } catch (error) {
      if (revision === generation)
        status(`Font could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }
  if (info.kind !== "fmod-bank" && info.kind !== "fsb5") return;
  const samples = info.banks.flatMap((bank, bankIndex) =>
    bank.samples.map((sample) => ({ ...sample, bank: bankIndex, codec: bank.codecName }))
  );
  detail("Banks", info.banks.length);
  detail("Samples", samples.length);
  detail("Size", `${(info.byteLength / 1024 / 1024).toFixed(1)} MiB`);
  content.append(
    el(
      "p",
      "notice muted",
      "Sample playback does not reproduce FMOD events, parameters, transitions or mixing."
    )
  );
  if (!next.decoderAvailable)
    content.append(button("Set bank sample decoder", () => send({ type: "configureDecoder" })));
  audio = player("audio") as HTMLAudioElement;
  const controls = el("div", "controls");
  const filter = document.createElement("input");
  filter.id = "filter";
  filter.className = "px-input";
  filter.placeholder = "Find a sample";
  filter.setAttribute("aria-label", "Find a sample");
  const pageLabel = el("span");
  pageLabel.id = "page";
  let page = 0;
  const previous = button("Previous", () => {
    page--;
    rows();
  });
  const following = button("Next", () => {
    page++;
    rows();
  });
  controls.append(filter, pageLabel, previous, following);
  content.append(controls);
  const table = document.createElement("table"),
    head = document.createElement("thead"),
    header = document.createElement("tr"),
    body = document.createElement("tbody");
  for (const label of ["Sample", "Codec", "Duration", "Channels", ""]) header.append(el("th", "", label));
  head.append(header);
  table.append(head, body);
  content.append(table);
  function rows(): void {
    const selected = samples.filter((sample) =>
      (sample.name ?? `Sample ${sample.index + 1}`).toLowerCase().includes(filter.value.toLowerCase())
    );
    const pages = Math.max(1, Math.ceil(selected.length / 60));
    page = Math.max(0, Math.min(page, pages - 1));
    previous.disabled = page === 0;
    following.disabled = page + 1 >= pages;
    pageLabel.textContent = `${selected.length} samples · ${page + 1} / ${pages}`;
    body.replaceChildren();
    for (const sample of selected.slice(page * 60, page * 60 + 60)) {
      const row = document.createElement("tr");
      for (const value of [
        sample.name ?? `Sample ${sample.index + 1}`,
        sample.codec,
        `${sample.durationSeconds.toFixed(2)} s`,
        String(sample.channels),
      ])
        row.append(el("td", "", value));
      const cell = el("td");
      const load = button("Load sample", () => {
        audio?.pause();
        status("Decoding sample…", true);
        send({ type: "sample", bank: sample.bank, sample: sample.index });
      });
      load.disabled = !next.decoderAvailable;
      cell.append(load);
      row.append(cell);
      body.append(row);
    }
  }
  filter.oninput = () => {
    page = 0;
    rows();
  };
  rows();
}
window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  if (message.type === "state") void render(message.state);
  else if (message.type === "error" || message.type === "busy")
    status(message.message, message.type === "busy");
  else if (message.type === "audio" && audio) {
    audio.src = message.source;
    audio.load();
    status(`${message.name} is ready. Press Play.`);
  }
});
$("refresh").onclick = () => {
  stopMedia();
  status("Refreshing…", true);
  send({ type: "refresh" });
};
$("cancel").onclick = () => send({ type: "cancel" });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    for (const node of document.querySelectorAll("audio,video")) (node as HTMLMediaElement).pause();
  }
});
window.addEventListener("pagehide", stopMedia);
installTips();
send({ type: "ready" });
