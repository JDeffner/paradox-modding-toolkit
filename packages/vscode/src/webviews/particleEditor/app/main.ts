import type { ParticleAppMessage, ParticleHostMessage } from "../messages";
import type { ParticleGraphNode, ParticleMutation, ParticlePosition } from "@px-lsp/server/particles/types";
import { icon, iconEl } from "../../shared/icons";
import { menu, confirmAction } from "../../shared/overlay";
import { sidePanel } from "../../shared/sidePanel";
import { installTips } from "../../shared/tips";

declare function acquireVsCodeApi(): { postMessage(message: ParticleAppMessage): void };
const vscode = acquireVsCodeApi();
const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const stage = el("stage");
const world = el("world");
const nodesElement = el("nodes");
const connections = document.getElementById("connections") as unknown as SVGSVGElement;
let state: Extract<ParticleHostMessage, { type: "state" }> | undefined;
let selected: number | undefined;
let pendingOutput: { node: number; output: string } | undefined;
let positions: Record<string, ParticlePosition> = {};
let scale = 1;
let pan = { x: 30, y: 30 };
let busy = false;
let initialized = false;
const panel = sidePanel(el("panel"), {
  onChange: (value) => vscode.postMessage({ type: "panel", ...value }),
});
installTips();
const send = (message: ParticleAppMessage): void => vscode.postMessage(message);
const mutable = (): boolean => !!state && !state.readonly && !busy;
function controls(): void {
  for (const id of ["add", "templates", "save", "undo", "redo"])
    el<HTMLButtonElement>(id).disabled = !mutable();
  nodesElement.querySelectorAll<HTMLButtonElement>(".pin").forEach((button) => {
    button.disabled = !mutable();
  });
  el("inspector")
    .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,button,textarea")
    .forEach((input) => {
      input.disabled = !mutable();
    });
}
function mutate(mutation: ParticleMutation): void {
  if (!mutable() || !state) return;
  busy = true;
  el("error").textContent = "";
  controls();
  send({ type: "mutate", revision: state.revision, mutation });
}
function transform(): void {
  world.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${scale})`;
  el("zoom").textContent = `${Math.round(scale * 100)}%`;
}
function zoom(factor: number, x = stage.clientWidth / 2, y = stage.clientHeight / 2): void {
  const next = Math.max(0.08, Math.min(2.5, scale * factor));
  pan = { x: x - ((x - pan.x) * next) / scale, y: y - ((y - pan.y) * next) / scale };
  scale = next;
  transform();
}
function fit(): void {
  if (!state?.graph.nodes.length) return;
  const values = Object.values(positions);
  const minX = Math.min(...values.map((p) => p.x));
  const minY = Math.min(...values.map((p) => p.y));
  const maxX = Math.max(...values.map((p) => p.x + 240));
  const maxY = Math.max(
    ...state.graph.nodes.map(
      (node) => positions[node.id].y + 60 + Math.max(node.inputs.length, node.outputs.length) * 28
    )
  );
  scale = Math.max(
    0.08,
    Math.min(
      1,
      (stage.clientWidth - 80) / Math.max(1, maxX - minX),
      (stage.clientHeight - 100) / Math.max(1, maxY - minY)
    )
  );
  pan = { x: 40 - minX * scale, y: 30 - minY * scale };
  transform();
}
function pinPosition(node: ParticleGraphNode, pin: string, output: boolean): ParticlePosition {
  const position = positions[node.id];
  return {
    x: position.x + (output ? 234 : 6),
    y: position.y + 64 + (output ? node.outputs : node.inputs).indexOf(pin) * 28,
  };
}
function drawConnections(): void {
  connections.replaceChildren();
  if (!state) return;
  const map = new Map(state.graph.nodes.map((node) => [node.id, node]));
  for (const node of state.graph.nodes)
    for (const link of node.links) {
      const source = map.get(link.node);
      if (!source) continue;
      const from = pinPosition(source, link.output, true);
      const to = pinPosition(node, link.pin, false);
      const bend = Math.max(60, Math.abs(from.x - to.x) * 0.4);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute(
        "d",
        `M${from.x},${from.y} C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}`
      );
      if (node.id === selected || source.id === selected) line.setAttribute("class", "selected");
      connections.append(line);
    }
}
function select(id: number): void {
  selected = id;
  nodesElement
    .querySelectorAll<HTMLElement>(".node")
    .forEach((node) => node.setAttribute("aria-selected", String(Number(node.dataset.id) === id)));
  drawConnections();
  inspector();
}
function action(glyph: Parameters<typeof icon>[0], label: string, callback: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "px-btn";
  button.dataset.variant = "ghost";
  button.dataset.size = "icon-sm";
  button.dataset.tip = label;
  button.setAttribute("aria-label", label);
  button.append(iconEl(glyph));
  button.onclick = callback;
  return button;
}
function inspector(): void {
  const target = el("inspector");
  target.replaceChildren();
  const node = state?.graph.nodes.find((entry) => entry.id === selected);
  if (!node) {
    target.textContent = "Select a node to edit its values and connections.";
    return;
  }
  const heading = document.createElement("div");
  heading.className = "px-panel-title";
  const name = document.createElement("span");
  name.textContent = `Node ${node.id}`;
  heading.append(
    name,
    action("copy", "Duplicate node", () => mutate({ type: "duplicate", id: node.id })),
    action("trash", "Delete node and its connections", () => {
      void confirmAction({
        title: `Delete node ${node.id}?`,
        description: "This also removes every connection to or from the node.",
        confirmLabel: "Delete node",
        destructive: true,
      }).then((confirmed) => {
        if (confirmed) mutate({ type: "delete", id: node.id });
      });
    })
  );
  target.append(heading);
  const kind = document.createElement("p");
  kind.className = "note";
  kind.textContent = node.kind;
  target.append(kind);
  const properties = document.createElement("details");
  properties.open = true;
  const summary = document.createElement("summary");
  summary.textContent = "Values";
  properties.append(summary);
  if (!node.properties.length) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "This node has no stored literal values.";
    properties.append(note);
  }
  for (const property of node.properties) {
    const label = document.createElement("label");
    label.className = "property";
    const title = document.createElement("span");
    title.textContent = property.name;
    const input = document.createElement("textarea");
    input.className = "px-input";
    input.value = property.value;
    input.rows = property.value.includes("\n") ? 3 : 1;
    input.spellcheck = false;
    input.setAttribute("aria-label", property.name);
    input.addEventListener("change", () => {
      if (input.value !== property.value)
        mutate({ type: "property", id: node.id, path: property.path, value: input.value });
    });
    label.append(title, input);
    properties.append(label);
  }
  target.append(properties);
  const links = document.createElement("details");
  links.open = true;
  const linkTitle = document.createElement("summary");
  linkTitle.textContent = "Connections";
  links.append(linkTitle);
  for (const link of node.links) {
    const row = document.createElement("div");
    row.className = "connection-row";
    const label = document.createElement("span");
    label.textContent = `${link.pin} ← ${link.node}.${link.output}`;
    row.append(
      label,
      action("x", `Disconnect ${link.pin}`, () => mutate({ type: "unlink", id: node.id, pin: link.pin }))
    );
    links.append(row);
  }
  const note = document.createElement("p");
  note.className = "note";
  note.textContent =
    "Select an output pin, then an input pin to connect them. Pins come from this graph and loaded templates. Values use source syntax. Preview support is reported by the effect viewer.";
  target.append(links, note);
  controls();
}
function render(): void {
  if (!state) return;
  el("name").textContent = state.name;
  el("status").textContent =
    `${state.graph.nodes.length} nodes · ${state.readonly ? "Read-only source" : state.dirty ? "Unsaved changes" : "Saved"} · ${state.graph.compound ? "Compound interface, no standalone simulation" : "Effect graph"}`;
  el<HTMLButtonElement>("preview").disabled = state.graph.compound;
  nodesElement.replaceChildren();
  state.graph.nodes.forEach((node, index) => {
    positions[node.id] ??= { x: (index % 5) * 300, y: Math.floor(index / 5) * 260 };
    const card = document.createElement("div");
    card.className = "node";
    card.dataset.id = String(node.id);
    card.setAttribute("aria-selected", String(selected === node.id));
    const position = positions[node.id];
    card.style.left = `${position.x}px`;
    card.style.top = `${position.y}px`;
    const title = document.createElement("button");
    title.className = "node-title";
    title.textContent = `${node.id} · ${node.kind.replace(/^pdxns:/, "")}`;
    title.title = node.kind;
    title.addEventListener("click", () => select(node.id));
    title.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.stopPropagation();
      select(node.id);
      if (!mutable()) return;
      title.setPointerCapture(down.pointerId);
      const original = { ...positions[node.id] };
      let moved = false;
      const move = (event: PointerEvent): void => {
        moved ||= Math.abs(event.clientX - down.clientX) + Math.abs(event.clientY - down.clientY) > 3;
        if (!moved) return;
        positions[node.id] = {
          x: original.x + (event.clientX - down.clientX) / scale,
          y: original.y + (event.clientY - down.clientY) / scale,
        };
        card.style.left = `${positions[node.id].x}px`;
        card.style.top = `${positions[node.id].y}px`;
        drawConnections();
      };
      const up = (event: PointerEvent): void => {
        title.removeEventListener("pointermove", move);
        title.removeEventListener("pointerup", up);
        title.removeEventListener("pointercancel", up);
        if (moved && state && event.type !== "pointercancel") {
          busy = true;
          controls();
          send({ type: "position", revision: state.revision, id: node.id, position: positions[node.id] });
        } else if (moved) {
          positions[node.id] = original;
          render();
        }
      };
      title.addEventListener("pointermove", move);
      title.addEventListener("pointerup", up);
      title.addEventListener("pointercancel", up);
    });
    const pins = document.createElement("div");
    pins.className = "pins";
    for (const output of [false, true]) {
      const column = document.createElement("div");
      column.className = "pin-column";
      for (const pin of output ? node.outputs : node.inputs) {
        const button = document.createElement("button");
        button.className = `pin ${output ? "output" : "input"}`;
        button.textContent = pin;
        button.setAttribute("aria-label", `${output ? "Output" : "Input"} ${node.id}.${pin}`);
        button.setAttribute(
          "aria-pressed",
          String(output && pendingOutput?.node === node.id && pendingOutput.output === pin)
        );
        button.addEventListener("pointerdown", (event) => event.stopPropagation());
        button.onclick = () => {
          if (output) {
            pendingOutput = { node: node.id, output: pin };
            render();
            el("status").textContent = `Connect ${node.id}.${pin}: select an input pin. Escape cancels.`;
          } else if (pendingOutput) {
            const source = pendingOutput;
            pendingOutput = undefined;
            mutate({ type: "link", id: node.id, pin, ...source });
          } else select(node.id);
        };
        column.append(button);
      }
      pins.append(column);
    }
    card.append(title, pins);
    nodesElement.append(card);
  });
  drawConnections();
  inspector();
  controls();
  transform();
}
stage.addEventListener("pointerdown", (down) => {
  if (down.button !== 0 && down.button !== 1) return;
  if ((down.target as HTMLElement).closest(".node,#footer")) return;
  down.preventDefault();
  stage.setPointerCapture(down.pointerId);
  const original = { ...pan };
  const move = (event: PointerEvent): void => {
    pan = { x: original.x + event.clientX - down.clientX, y: original.y + event.clientY - down.clientY };
    transform();
  };
  const up = (): void => {
    stage.removeEventListener("pointermove", move);
    stage.removeEventListener("pointerup", up);
    stage.removeEventListener("pointercancel", up);
  };
  stage.addEventListener("pointermove", move);
  stage.addEventListener("pointerup", up);
  stage.addEventListener("pointercancel", up);
});
stage.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const bounds = stage.getBoundingClientRect();
    zoom(Math.exp(-event.deltaY * 0.001), event.clientX - bounds.left, event.clientY - bounds.top);
  },
  { passive: false }
);
for (const type of ["source", "preview", "templates", "refresh", "save", "undo", "redo"] as const)
  el(type).onclick = () => {
    el("error").textContent = "";
    send({ type });
  };
el("details").onclick = () => panel.toggle();
el("zoomIn").onclick = () => zoom(1.2);
el("zoomOut").onclick = () => zoom(1 / 1.2);
el("fit").onclick = fit;
el("add").onclick = () => {
  if (!state || !mutable()) return;
  menu(
    el("add"),
    state.templates.map((template) => ({
      value: template.key,
      label: template.label.replace(/^pdxns:/, ""),
    })),
    { width: 340, search: true, onPick: (template) => mutate({ type: "add", template }) }
  );
};
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    pendingOutput = undefined;
    render();
  }
});
window.addEventListener("message", (event: MessageEvent<ParticleHostMessage>) => {
  const message = event.data;
  if (message.type === "error") {
    busy = false;
    if (state) {
      positions = { ...state.layout.positions };
      render();
    }
    el("error").textContent = message.message;
    controls();
    return;
  }
  state = message;
  busy = false;
  pendingOutput = undefined;
  positions = { ...message.layout.positions };
  if (!initialized) {
    panel.setWidth(message.panel.width);
    panel.toggle(message.panel.collapsed);
  }
  render();
  if (!initialized) {
    fit();
    initialized = true;
  }
});
send({ type: "ready" });
