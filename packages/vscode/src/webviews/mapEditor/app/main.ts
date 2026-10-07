import { dropdown } from "../../shared/dropdown";
import { confirmAction } from "../../shared/overlay";
import { mapPixel, provinceColorKey } from "@px-lsp/server/map/csv";
import type { MapCsvEdit, MapCsvRow } from "@px-lsp/server/map/csv";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const vscode = acquireVsCodeApi();
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const button = (id: string): HTMLButtonElement => el<HTMLButtonElement>(id);
const send = (message: unknown): void => vscode.postMessage(message);
const status = (text: string): void => {
  el("status").textContent = text;
};
interface Layer {
  label: string;
  uri: string;
  width: number;
  height: number;
  provinces: boolean;
}
interface Table {
  type: "table";
  kind: string;
  version: number;
  name: string;
  source: string;
  columns: string[];
  writable: boolean;
  dirty: boolean;
  rows: MapCsvRow[];
  page: number;
  total: number;
  types: string[];
  defaults: string[];
}
let table: Table | undefined;
let layers: Layer[] = [];
let bitmap: ImageBitmap | undefined;
let provinceBitmap: ImageBitmap | undefined;
let generation = 0;
let selectionGeneration = 0;
let abort: AbortController | undefined;
let scale = 1,
  ox = 0,
  oy = 0;
let selectedId: string | undefined;
let marker: { x: number; y: number } | undefined;
const colors = new Map<number, { id: string; name: string }>();
const provinceColors = new Map<string, number>();
const canvas = el<HTMLCanvasElement>("map");
const ctx = canvas.getContext("2d")!;
const sample = document.createElement("canvas");
sample.width = 1;
sample.height = 1;
const sampleContext = sample.getContext("2d", { willReadFrequently: true })!;
const layerControl = dropdown(button("layer"), []);
const tableControl = dropdown(button("tableKind"), []);

function draw(): void {
  const width = canvas.clientWidth,
    height = canvas.clientHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.clearRect(0, 0, width, height);
  if (!bitmap) return;
  ctx.imageSmoothingEnabled = !layers[Number(button("layer").value)]?.provinces;
  ctx.drawImage(bitmap, ox, oy, bitmap.width * scale, bitmap.height * scale);
  if (marker && provinceBitmap) {
    const x = ox + (marker.x / provinceBitmap.width) * bitmap.width * scale;
    const y = oy + (marker.y / provinceBitmap.height) * bitmap.height * scale;
    ctx.strokeStyle =
      getComputedStyle(document.body).getPropertyValue("--px-primary").trim() ||
      getComputedStyle(document.body).color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.stroke();
  }
}
function fit(): void {
  if (!bitmap) return;
  scale = Math.min(canvas.clientWidth / bitmap.width, canvas.clientHeight / bitmap.height);
  ox = (canvas.clientWidth - bitmap.width * scale) / 2;
  oy = (canvas.clientHeight - bitmap.height * scale) / 2;
  draw();
}
function zoom(factor: number, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2): void {
  const next = Math.max(0.005, Math.min(32, scale * factor));
  ox = x - ((x - ox) * next) / scale;
  oy = y - ((y - oy) * next) / scale;
  scale = next;
  draw();
}
async function loadLayer(): Promise<void> {
  const layer = layers[Number(button("layer").value)];
  if (!layer) return;
  const token = ++generation;
  abort?.abort();
  abort = new AbortController();
  el("mapStatus").textContent = `Loading ${layer.label}…`;
  try {
    let next: ImageBitmap;
    if (layer.provinces && provinceBitmap) next = provinceBitmap;
    else {
      const response = await fetch(layer.uri, { signal: abort.signal });
      if (!response.ok) throw new Error(`Image could not be read (${response.status}).`);
      const blob = await response.blob();
      if (blob.size > 160 * 1024 * 1024) throw new Error("Image exceeds the 160 MiB limit.");
      const header = new DataView(await blob.slice(0, 24).arrayBuffer());
      if (
        header.byteLength < 24 ||
        header.getUint32(0) !== 0x89504e47 ||
        header.getUint32(16) !== layer.width ||
        header.getUint32(20) !== layer.height
      )
        throw new Error("Image changed on disk. Reopen Map Tools.");
      // Full province pixels retain exact colors; large source heightmaps are display-only.
      next = await createImageBitmap(
        blob,
        layer.provinces
          ? { colorSpaceConversion: "none" }
          : { resizeWidth: Math.min(layer.width, 4096), resizeQuality: "high" }
      );
    }
    if (token !== generation) {
      if (next !== provinceBitmap) next.close();
      return;
    }
    if (bitmap && bitmap !== provinceBitmap) bitmap.close();
    bitmap = next;
    if (layer.provinces) provinceBitmap = next;
    fit();
    el("mapStatus").textContent = `${layer.label} · ${layer.width} × ${layer.height}`;
  } catch (error) {
    if (token === generation) {
      el("mapStatus").textContent = "Image unavailable";
      status(String(error));
    }
  }
}
button("layer").addEventListener("change", () => {
  void loadLayer();
});
button("fit").onclick = fit;
button("zoomIn").onclick = () => zoom(1.5);
button("zoomOut").onclick = () => zoom(1 / 1.5);
new ResizeObserver(draw).observe(canvas);
canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    zoom(Math.exp(-event.deltaY * 0.0015), event.offsetX, event.offsetY);
  },
  { passive: false }
);
let drag: { x: number; y: number; startX: number; startY: number } | undefined;
canvas.onpointerdown = (event) => {
  drag = { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY };
  canvas.setPointerCapture(event.pointerId);
};
canvas.onpointermove = (event) => {
  if (!drag) return;
  ox += event.clientX - drag.x;
  oy += event.clientY - drag.y;
  drag.x = event.clientX;
  drag.y = event.clientY;
  draw();
};
canvas.onpointerup = (event) => {
  if (!drag) return;
  const click = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4;
  drag = undefined;
  if (!click || !bitmap) return;
  if (!provinceBitmap) {
    status("Load the Provinces layer once to pick province IDs.");
    return;
  }
  const point = mapPixel(event.offsetX, event.offsetY, ox, oy, scale, bitmap.width, bitmap.height);
  if (!point) return;
  const x = Math.floor((point.x / bitmap.width) * provinceBitmap.width),
    y = Math.floor((point.y / bitmap.height) * provinceBitmap.height);
  sampleContext.clearRect(0, 0, 1, 1);
  sampleContext.drawImage(provinceBitmap, x, y, 1, 1, 0, 0, 1, 1);
  const rgb = sampleContext.getImageData(0, 0, 1, 1).data;
  const province = colors.get(provinceColorKey(rgb[0], rgb[1], rgb[2]));
  marker = { x, y };
  draw();
  if (!province) {
    status(`No definition for color ${rgb[0]}, ${rgb[1]}, ${rgb[2]}.`);
    return;
  }
  selectedId = province.id;
  status(`Province ${province.id}: ${province.name}.`);
  el<HTMLInputElement>("search").value = province.id;
  send({ type: "province", id: province.id });
};
canvas.onpointercancel = () => {
  drag = undefined;
};
canvas.onkeydown = (event) => {
  if (event.key === "+" || event.key === "=") zoom(1.5);
  else if (event.key === "-") zoom(1 / 1.5);
  else if (event.key === "0") fit();
  else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
    event.preventDefault();
    ox += event.key === "ArrowLeft" ? 40 : event.key === "ArrowRight" ? -40 : 0;
    oy += event.key === "ArrowUp" ? 40 : event.key === "ArrowDown" ? -40 : 0;
    draw();
  }
};

async function locate(id: string): Promise<void> {
  selectedId = id;
  const color = provinceColors.get(id);
  if (!provinceBitmap || color === undefined) {
    status("Load the Provinces layer to locate this province.");
    return;
  }
  const token = ++selectionGeneration;
  const scan = document.createElement("canvas");
  scan.width = provinceBitmap.width;
  scan.height = 64;
  const scanContext = scan.getContext("2d", { willReadFrequently: true })!;
  status(`Finding province ${id}…`);
  for (let y = 0; y < provinceBitmap.height; y += 64) {
    if (token !== selectionGeneration) return;
    scanContext.clearRect(0, 0, scan.width, 64);
    scanContext.drawImage(provinceBitmap, 0, y, scan.width, 64, 0, 0, scan.width, 64);
    const pixels = scanContext.getImageData(0, 0, scan.width, Math.min(64, provinceBitmap.height - y)).data;
    for (let index = 0; index < pixels.length; index += 4) {
      if (provinceColorKey(pixels[index], pixels[index + 1], pixels[index + 2]) !== color) continue;
      marker = { x: (index / 4) % scan.width, y: y + Math.floor(index / 4 / scan.width) };
      if (bitmap) {
        ox = canvas.clientWidth / 2 - (marker.x / provinceBitmap.width) * bitmap.width * scale;
        oy = canvas.clientHeight / 2 - (marker.y / provinceBitmap.height) * bitmap.height * scale;
      }
      draw();
      status(`Province ${id} selected.`);
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  status(`Province ${id} has no pixels in this map.`);
}
function edit(change: MapCsvEdit, snapshot = table): void {
  if (snapshot) send({ type: "edit", kind: snapshot.kind, version: snapshot.version, edit: change });
}
button("raw").onclick = () => send({ type: "source" });
button("save").onclick = () => {
  if (table) send({ type: "save", kind: table.kind, version: table.version });
};
button("tableKind").addEventListener("change", () => {
  el<HTMLInputElement>("search").value = "";
  el("addForm").hidden = true;
  send({ type: "table", kind: button("tableKind").value });
});
button("previous").onclick = () => {
  if (table) send({ type: "page", page: table.page - 1 });
};
button("next").onclick = () => {
  if (table) send({ type: "page", page: table.page + 1 });
};
let searchTimer: ReturnType<typeof setTimeout>;
el<HTMLInputElement>("search").oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => send({ type: "filter", value: el<HTMLInputElement>("search").value }), 150);
};
button("add").onclick = () => {
  if (!table) return;
  const snapshot = table;
  const form = el<HTMLFormElement>("addForm");
  form.replaceChildren();
  form.hidden = !form.hidden;
  const inputs = Array.from({ length: Math.max(table.columns.length, table.defaults.length) }, (_, index) => {
    const name = table!.columns[index] ?? `Column ${index + 1}`;
    const label = document.createElement("label");
    label.textContent = name;
    if (table!.kind === "adjacency" && index === 2) {
      const choice = document.createElement("button");
      choice.setAttribute("aria-label", "New adjacency type");
      dropdown(
        choice,
        table!.types.map((value) => ({ value, label: value })),
        table!.defaults[index]
      );
      label.append(choice);
      form.append(label);
      return choice;
    }
    const input = document.createElement("input");
    input.className = "px-input";
    input.setAttribute("aria-label", `New ${name}`);
    input.value = table!.defaults[index] ?? "";
    label.append(input);
    form.append(label);
    return input;
  });
  const submit = document.createElement("button");
  submit.className = "px-btn";
  submit.textContent = "Insert row";
  submit.type = "submit";
  form.append(submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    edit({ type: "add", cells: inputs.map((input) => input.value) }, snapshot);
  };
};
function renderTable(next: Table): void {
  table = next;
  tableControl.setValue(next.kind);
  el("source").textContent = `${next.source}${next.writable ? "" : " (read-only)"}${next.dirty ? " •" : ""}`;
  button("save").disabled = !next.writable || !next.dirty;
  button("add").disabled = !next.writable;
  el("count").textContent = `${next.total} rows`;
  el("page").textContent = `Page ${next.page + 1} of ${Math.max(1, Math.ceil(next.total / 80))}`;
  button("previous").disabled = next.page === 0;
  button("next").disabled = (next.page + 1) * 80 >= next.total;
  const width = Math.min(100, Math.max(next.columns.length, ...next.rows.map((row) => row.cells.length)));
  const heading = document.createElement("tr");
  for (const label of [
    "Row",
    ...Array.from({ length: width }, (_, index) => next.columns[index] ?? `Column ${index + 1}`),
    "Actions",
  ]) {
    const th = document.createElement("th");
    th.textContent = label;
    heading.append(th);
  }
  el("head").replaceChildren(heading);
  const fragment = document.createDocumentFragment();
  for (const row of next.rows) {
    const tr = document.createElement("tr");
    tr.setAttribute("aria-selected", String(row.cells[0] === selectedId));
    const number = document.createElement("td");
    const pick = document.createElement("button");
    pick.className = "px-btn";
    pick.dataset.variant = "ghost";
    pick.textContent = String(row.line + 1);
    pick.title = "Locate this province on the map";
    pick.onclick = () => {
      void locate(row.cells[0]);
    };
    number.append(pick);
    tr.append(number);
    for (let column = 0; column < width; column++) {
      const td = document.createElement("td");
      if (column < row.cells.length && next.kind === "adjacency" && column === 2 && !row.protected) {
        const choice = document.createElement("button");
        choice.setAttribute("aria-label", `Row ${row.line + 1}, adjacency type`);
        const values = [...new Set([...next.types, row.cells[column]])];
        dropdown(
          choice,
          values.map((value) => ({ value, label: value })),
          row.cells[column]
        );
        choice.disabled = !next.writable;
        choice.addEventListener("change", () =>
          edit({ type: "cell", line: row.line, column, value: choice.value }, next)
        );
        td.append(choice);
      } else if (column < row.cells.length) {
        const input = document.createElement("input");
        input.className = "px-input";
        input.value = row.cells[column];
        input.readOnly = !next.writable || row.protected;
        input.setAttribute(
          "aria-label",
          `Row ${row.line + 1}, ${next.columns[column] ?? `column ${column + 1}`}`
        );
        input.onchange = () => edit({ type: "cell", line: row.line, column, value: input.value }, next);
        td.append(input);
      }
      tr.append(td);
    }
    const actions = document.createElement("td");
    const remove = document.createElement("button");
    remove.className = "px-btn";
    remove.dataset.variant = "ghost";
    remove.textContent = "Delete";
    remove.disabled = !next.writable || row.protected;
    remove.onclick = async () => {
      const version = next.version;
      if (
        await confirmAction({
          title: `Delete row ${row.line + 1}?`,
          description: "The row is removed from the current document. Use Undo to restore it.",
          confirmLabel: "Delete row",
          destructive: true,
        })
      )
        send({ type: "edit", kind: next.kind, version, edit: { type: "delete", line: row.line } });
    };
    actions.append(remove);
    tr.append(actions);
    fragment.append(tr);
  }
  el("rows").replaceChildren(fragment);
}
window.addEventListener("message", (event: MessageEvent) => {
  const message = event.data;
  if (message.type === "map") {
    layers = message.layers;
    layerControl.setItems(layers.map((layer, index) => ({ label: layer.label, value: String(index) })));
    tableControl.setItems(
      message.tables.map((kind: string) => ({
        label: kind === "definition" ? "Provinces" : "Adjacencies",
        value: kind,
      }))
    );
    el("warnings").textContent = message.warnings.join(" ");
    if (layers.length) void loadLayer();
    else el("mapStatus").textContent = "No map images available";
  } else if (message.type === "table") renderTable(message);
  else if (message.type === "error") status(message.message);
  else if (message.type === "definitions") {
    colors.clear();
    provinceColors.clear();
    for (const row of message.rows as string[][]) {
      if (!/^\d+$/.test(row[0]) || row.length < 4) continue;
      const color = provinceColorKey(Number(row[1]), Number(row[2]), Number(row[3]));
      colors.set(color, { id: row[0], name: row[4] ?? "" });
      provinceColors.set(row[0], color);
    }
  }
});
window.addEventListener("pagehide", () => {
  generation++;
  selectionGeneration++;
  abort?.abort();
  if (bitmap !== provinceBitmap) bitmap?.close();
  provinceBitmap?.close();
  clearTimeout(searchTimer);
});
send({ type: "ready" });
