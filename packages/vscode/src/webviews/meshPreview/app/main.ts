import type {
  MeshPreviewPart,
  MeshPreviewScene,
  MeshSource,
  MeshPreviewWarning,
} from "@px-lsp/protocol/meshPreview";
import type { AppToHost, HostToApp, MeshSide } from "../messages";
import { MeshViewport, type ViewSettings } from "./renderer";
import { inspectChannel, partDimensions } from "./geometry";
import { clipDuration } from "./animation";
import { PARTICLE_PREVIEW_MAX_TIME } from "@px-lsp/protocol/particlePreview";
import { iconEl } from "../../shared/icons";
import { installTips } from "../../shared/tips";
import { sidePanel } from "../../shared/sidePanel";
import { viewerBackground } from "../../shared/viewerBackground";
import { dropdown } from "../../shared/dropdown";

declare function acquireVsCodeApi(): { postMessage(message: AppToHost): void };
const vscode = acquireVsCodeApi();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pickerValue = (id: string) => $<HTMLButtonElement>(id).value;
const choices = (items: Record<string, string>) =>
  Object.entries(items).map(([value, label]) => ({ value, label }));
dropdown(
  $("mode"),
  choices({ lit: "Textured", solid: "Solid", wireframe: "Wireframe", checker: "UV checker" }),
  "lit"
);
const lodPicker = dropdown($("lod"), [{ value: "0", label: "0" }]);
const animationPicker = dropdown($("animation"), [{ value: "", label: "Bind pose" }]);
dropdown(
  $("speed"),
  ["0.25", "0.5", "1", "2"].map((value) => ({ value, label: `${value}×` })),
  "1"
);
const texturePicker = dropdown($("textureSlot"), []);
dropdown($("channel"), choices({ rgba: "RGBA", r: "Red", g: "Green", b: "Blue", a: "Alpha" }), "rgba");
const scenes: Partial<Record<MeshSide, MeshPreviewScene>> = {};
const views: Partial<Record<MeshSide, MeshViewport>> = {};
const selections: Partial<Record<MeshSide, string>> = {};
const renderFailures = new Set<MeshSide>();
let activeSide: MeshSide = "current";
let particleView: boolean | undefined;
let textureRevision = 0;
let background = "#20242a";
let time = 0;
let playing = false;
let frameRequest = 0;
let lastFrame = 0;

installTips();
const inspector = sidePanel($("inspector"), {
  width: 340,
  min: 280,
  max: () => Math.max(260, innerWidth * 0.5),
});
$("toggleInspector").addEventListener("click", () => {
  inspector.toggle();
  $("toggleInspector").replaceChildren(iconEl(inspector.collapsed ? "panelRightOpen" : "panelRightClose"));
  $("toggleInspector").setAttribute("aria-expanded", String(!inspector.collapsed));
});
viewerBackground($("views"), $("backgroundTools"), (value) => {
  background = value === "default" ? "#20242a" : $("views").style.backgroundColor;
  configure();
});
document.addEventListener("pointerdown", (event) => {
  if (!$("displayOptions").contains(event.target as Node))
    $<HTMLDetailsElement>("displayOptions").open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") $<HTMLDetailsElement>("displayOptions").open = false;
});

function send(message: AppToHost): void {
  vscode.postMessage(message);
}
function text(tag: string, value: string, className = ""): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = value;
  element.className = className;
  return element;
}
function sourceLink(source: MeshSource, label = source.name): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "source-link px-btn";
  button.dataset.variant = "outline";
  button.dataset.size = "xs";
  button.textContent = label;
  button.title = `${source.uri}:${source.line + 1}`;
  button.addEventListener("click", () => send({ type: "openSource", source }));
  return button;
}
function settings(): ViewSettings {
  return {
    mode: pickerValue("mode"),
    lod: Number(pickerValue("lod")),
    backfaces: $<HTMLInputElement>("backfaces").checked,
    axes: $<HTMLInputElement>("axes").checked,
    bones: $<HTMLInputElement>("bones").checked,
    clipEnabled: $<HTMLInputElement>("clipEnabled").checked,
    clip: Number($<HTMLInputElement>("clip").value),
    background,
  };
}
function configure(): void {
  const value = settings();
  for (const side of ["current", "vanilla"] as const) {
    views[side]?.configure(value);
    const scene = scenes[side];
    if (scene && !scene.particles) {
      const parts = scene.parts.filter((part) => part.lod === value.lod);
      $(`${side}Status`).textContent = parts.length
        ? ""
        : `This resource has no geometry at LOD ${value.lod}.`;
    }
  }
}

function ensureView(side: MeshSide): MeshViewport | undefined {
  if (views[side]) return views[side];
  try {
    views[side] = new MeshViewport(
      $(side + "View"),
      (id) => {
        activeSide = side;
        selections[side] = id;
        views[side]?.select(id);
        renderInspector();
      },
      (state) => {
        if (!$<HTMLInputElement>("compare").checked) return;
        views[side === "current" ? "vanilla" : "current"]?.syncCamera(state);
      },
      (id, message) => {
        const scene = scenes[side];
        const destination = scene?.parts.find((part) => part.id === id)?.warnings ?? scene?.warnings;
        if (destination && !destination.some((warning) => warning.message === message)) {
          destination.push({ kind: "unsupported", message });
          renderWarnings();
        }
      },
      (message) => {
        if (scenes[side]?.particles) $(`${side}Status`).textContent = message;
      }
    );
    return views[side];
  } catch (error) {
    $(`${side}Status`).textContent =
      `3D rendering is unavailable: ${error instanceof Error ? error.message : String(error)}. Resource information remains available.`;
    return undefined;
  }
}

function receiveScene(side: MeshSide, scene: MeshPreviewScene): void {
  if (side === "vanilla" && !$<HTMLInputElement>("compare").checked) return;
  const previous = scenes[side];
  const linkedCamera = side === "vanilla" ? views.current?.cameraState() : undefined;
  scenes[side] = scene;
  $(`${side}Status`).textContent = "";
  if (side === "current") {
    $("chooseMesh").hidden = true;
    $("title").textContent = scene.name;
    lodPicker.setItems(
      [...new Set(scene.parts.map((part) => part.lod))]
        .sort((a, b) => a - b)
        .map((lod) => {
          const triangles = scene.parts
            .filter((part) => part.lod === lod)
            .reduce((sum, part) => sum + part.indices.length / 3, 0);
          return { label: `${lod} (${triangles.toLocaleString()} triangles)`, value: String(lod) };
        })
    );
    $("lodControl").hidden = !!scene.particles;
    $("mode").hidden = !!scene.particles;
    if (particleView !== !!scene.particles) {
      $<HTMLInputElement>("axes").checked = !scene.particles;
      particleView = !!scene.particles;
    }
  }
  if (!scene.parts.some((part) => part.id === selections[side])) {
    selections[side] = scene.parts.find((part) => part.lod === settings().lod)?.id;
  }
  const view = ensureView(side);
  renderFailures.delete(side);
  if (view) {
    try {
      view.setScene(scene);
      view.configure(settings());
      view.select(selections[side]);
      if (linkedCamera) {
        views.current?.syncCamera(linkedCamera);
        view.syncCamera(linkedCamera);
      } else if (previous && (previous.name !== scene.name || previous.mesh.fsPath !== scene.mesh.fsPath))
        view.fit();
    } catch (error) {
      renderFailures.add(side);
      view.clear();
      $(`${side}Status`).textContent = `Cannot render preview: ${String(error)}`;
    }
  }
  if (side === "current") {
    const changed =
      previous?.animation?.id !== scene.animation?.id || previous?.mesh.fsPath !== scene.mesh.fsPath;
    if (changed) time = scene.particles ? 1 : 0;
    renderPlayback();
    if (changed)
      setPlaying(
        !!(scene.animation || scene.particles) && !matchMedia("(prefers-reduced-motion: reduce)").matches
      );
  }
  seek(time);
  $<HTMLButtonElement>("capture").disabled =
    !views.current || !scenes.current || renderFailures.has("current");
  renderInspector();
}

function selectedPart(): MeshPreviewPart | undefined {
  return scenes[activeSide]?.parts.find((part) => part.id === selections[activeSide]);
}

function badge(value: string): HTMLElement {
  const node = text("span", value, "px-badge");
  node.dataset.variant = "outline";
  return node;
}

function disclosure(label: string): HTMLElement {
  const summary = text("summary", "");
  summary.append(iconEl("chevronRight", "px-icon disclosure"), label);
  return summary;
}

function filename(value: string): string {
  return value.split(/[\\/]/).pop() || value;
}

function markTextureSelection(): void {
  for (const row of document.querySelectorAll<HTMLElement>(".texture-row"))
    row.toggleAttribute("data-selected", row.dataset.slot === pickerValue("textureSlot"));
}

function renderInspector(): void {
  const scene = scenes[activeSide];
  const resource = $("resource");
  const detailsOpen = resource.querySelector("details")?.open ?? false;
  $("inspectorSide").textContent = activeSide === "vanilla" ? "Vanilla" : "Current";
  resource.replaceChildren();
  if (!scene) {
    texturePicker.setItems([]);
    resource.append(text("p", "No preview loaded.", "muted"));
    for (const id of ["parts", "material", "warnings", "usages"]) $(id).replaceChildren();
    for (const id of ["textureSection", "attachments", "locatorList", "partsSection", "warningsSection"])
      $(id).hidden = true;
    textureRevision++;
    return;
  }
  const identity = text("div", "", "resource-title");
  const name = text("span", filename(scene.mesh.reference), "resource-name");
  name.title = scene.mesh.fsPath ?? scene.mesh.reference;
  identity.append(iconEl(scene.particles ? "flame" : "package"), name);
  const meta = text("div", "", "resource-meta");
  meta.append(badge(scene.mesh.origin ?? "Local file"));
  if (scene.source) meta.append(sourceLink(scene.source, "Open source"));
  resource.append(identity, meta);
  const details = document.createElement("details");
  details.className = "resource-details";
  details.open = detailsOpen;
  details.append(disclosure(scene.particles ? "File details" : "Model details"));
  details.append(text("p", scene.mesh.fsPath ?? scene.mesh.reference, "path"));
  const dimensions = partDimensions(scene.parts);
  if (scene.parts.length) {
    const metrics = text("div", "", "metrics");
    for (const [axis, value] of dimensions.entries()) {
      const metric = text("div", "", "metric");
      metric.append(
        text("span", ["Width · X", "Height · Y", "Depth · Z"][axis]),
        text("span", value.toPrecision(4))
      );
      metrics.append(metric);
    }
    details.append(metrics, text("p", `Scale ${scene.scale} · model units · Y up`, "muted"));
  }
  if (scene.animation) {
    const animation = scene.animations?.find((clip) => clip.id === scene.animation!.id);
    if (animation?.source) details.append(sourceLink(animation.source, "Animation source"));
    details.append(
      text(
        "p",
        `${scene.animation.frameCount} frames · ${Number(scene.animation.fps.toFixed(3))} fps`,
        "muted"
      )
    );
  }
  resource.append(details);
  const partList = $("parts");
  $("partsSection").hidden = !scene.parts.length;
  $("partCount").textContent = String(scene.parts.filter((part) => part.lod === settings().lod).length);
  partList.replaceChildren();
  for (const part of scene.parts.filter((part) => part.lod === settings().lod)) {
    const row = document.createElement("div");
    row.className = "part";
    row.setAttribute("aria-current", String(part.id === selections[activeSide]));
    const visible = document.createElement("input");
    visible.type = "checkbox";
    visible.checked = views[activeSide]?.isVisible(part.id) ?? true;
    visible.setAttribute("aria-label", `Show ${part.name}`);
    visible.addEventListener("change", () => views[activeSide]?.setVisible(part.id, visible.checked));
    const button = document.createElement("button");
    button.className = "px-btn";
    button.dataset.variant = "ghost";
    button.dataset.size = "sm";
    button.textContent = part.name;
    button.addEventListener("click", () => {
      selections[activeSide] = part.id;
      views[activeSide]?.select(part.id);
      renderInspector();
    });
    row.append(
      visible,
      button,
      text("span", `${(part.indices.length / 3).toLocaleString()} tris`, "part-count")
    );
    partList.append(row);
  }
  const part = selectedPart();
  const material = $("material");
  const materialHeading = text("div", "", "section-heading");
  materialHeading.append(text("h2", part ? "Material" : "Textures"));
  if (part?.source) materialHeading.append(sourceLink(part.source, "Source"));
  material.replaceChildren(materialHeading);
  if (part) {
    material.append(text("p", part.name, "muted"));
    const shader = text("div", "", "material-shader");
    shader.append(text("span", "Shader", "muted"), text("span", part.shader ?? "Not specified", "path"));
    material.append(shader);
  }
  const textures = part?.textures ?? scene.particles?.textures ?? [];
  material.hidden = !part && !scene.particles;
  const textureList = text("div", "", "texture-list");
  for (const texture of textures) {
    const row = document.createElement("div");
    row.className = "texture-row";
    row.dataset.slot = texture.slot;
    const inspect = document.createElement("button");
    inspect.className = "px-btn texture-pick";
    inspect.dataset.variant = "ghost";
    inspect.setAttribute("aria-label", `Inspect ${texture.slot} texture`);
    const label = text("span", "", "texture-label");
    const slot = text("span", "", "texture-slot");
    slot.append(
      text("span", texture.slot),
      text("span", texture.origin ?? (texture.fsPath ? "Local file" : "Missing"), "muted")
    );
    const file = text("span", filename(texture.reference), "texture-name");
    file.title = texture.fsPath ?? texture.reference;
    label.append(slot, file);
    inspect.append(iconEl("image"), label);
    inspect.addEventListener("click", () => {
      texturePicker.setValue(texture.slot);
      $<HTMLDetailsElement>("textureSection").open = true;
      void renderTexture();
    });
    row.append(inspect);
    if (texture.fsPath) {
      const button = document.createElement("button");
      button.className = "source-link px-btn";
      button.dataset.variant = "ghost";
      button.dataset.size = "icon-sm";
      button.dataset.tip = `Open ${filename(texture.reference)}`;
      button.setAttribute("aria-label", `Open ${texture.slot} texture`);
      button.append(iconEl("fileText"));
      button.title = texture.fsPath;
      button.addEventListener("click", () =>
        send({
          type: "openTexture",
          partId: part?.id,
          ...(scene.particles ? { particle: true } : {}),
          slot: texture.slot,
          side: activeSide,
        })
      );
      row.append(button);
    }
    textureList.append(row);
    if (texture.error) textureList.append(text("p", texture.error, "muted"));
  }
  if (!textures.length) textureList.append(text("p", "No textures assigned.", "muted"));
  material.append(textureList);
  texturePicker.setItems(
    textures.map((texture) => ({
      value: texture.slot,
      label: texture.slot,
      description: filename(texture.reference),
    }))
  );
  $("textureSection").hidden = !textures.length;
  $<HTMLInputElement>("uv").disabled = !part;
  $("uv").closest("label")!.hidden = !part;
  void renderTexture();
  const attachments = $("attachments");
  attachments.hidden = !scene.attachments.length;
  attachments.replaceChildren(text("h2", "Attachments"));
  for (const attachment of scene.attachments) {
    const row = text("div", "", "detail-row");
    row.append(
      text("span", `${attachment.locator} → ${attachment.entity}`, "path"),
      text("span", attachment.status, "muted")
    );
    if (attachment.source) row.append(sourceLink(attachment.source, "Open attached entity"));
    attachments.append(row);
  }
  const locators = $("locatorList");
  locators.hidden = !scene.locators.length;
  const locatorTitle = disclosure("Locators");
  locatorTitle.append(badge(String(scene.locators.length)));
  locators.replaceChildren(locatorTitle);
  for (const locator of scene.locators) {
    const row = text("div", "", "detail-row");
    row.append(text("span", locator.name, "path"));
    if (locator.parent) row.append(text("span", `Bone: ${locator.parent}`, "muted"));
    locators.append(row);
  }
  renderWarnings();
}

function renderWarnings(): void {
  const scene = scenes[activeSide];
  const warnings = $("warnings");
  warnings.replaceChildren();
  const all: MeshPreviewWarning[] = [...(scene?.warnings ?? []), ...(selectedPart()?.warnings ?? [])];
  all.push(...(scene?.particles?.warnings ?? []));
  const seen = new Set<string>();
  for (const warning of all) {
    if (seen.has(warning.message)) continue;
    seen.add(warning.message);
    const row = document.createElement("div");
    row.className = "notice";
    row.append(
      badge(
        { missing: "Missing", unsupported: "Not rendered", approximation: "Approximation" }[warning.kind]
      ),
      text("p", warning.message)
    );
    warnings.append(row);
  }
  $("warningsSection").hidden = seen.size === 0;
  $("warningCount").textContent = String(seen.size);
  if (all.some((warning) => warning.kind === "missing")) $<HTMLDetailsElement>("warningsSection").open = true;
}

async function renderTexture(): Promise<void> {
  const revision = ++textureRevision;
  markTextureSelection();
  const part = selectedPart();
  const texture = (part?.textures ?? scenes[activeSide]?.particles?.textures)?.find(
    (item) => item.slot === pickerValue("textureSlot")
  );
  const canvas = $<HTMLCanvasElement>("textureCanvas");
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.hidden = true;
  $("textureEmpty").hidden = false;
  $("textureEmpty").textContent = texture?.imageUri
    ? "Loading texture..."
    : (texture?.error ?? "No decoded preview available.");
  $("textureStatus").textContent = "";
  if (!texture?.imageUri) return;
  const img = new Image();
  img.crossOrigin = "anonymous";
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Texture inspection could not load this image."));
      img.src = texture.imageUri!;
    });
    if (revision !== textureRevision) return;
    const scale = 512 / Math.max(img.width, img.height);
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    inspectChannel(pixels.data, pickerValue("channel"));
    ctx.putImageData(pixels, 0, 0);
    canvas.hidden = false;
    $("textureEmpty").hidden = true;
    const channel = $("channel").textContent ?? "RGBA";
    const rawChannel = pickerValue("channel");
    const emptyChannel =
      rawChannel !== "rgba" && pixels.data.every((value, index) => index % 4 === 3 || value === 0);
    $("textureStatus").textContent =
      `${img.width} × ${img.height} preview · ${channel}${emptyChannel ? " channel is zero" : ""}`;
    const uv = part?.uvs[0];
    if (part && !uv) $("textureStatus").textContent += " · No UV coordinates";
    if ($<HTMLInputElement>("uv").checked && uv && part) {
      ctx.strokeStyle = "#f0bd53";
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      for (let i = 0; i < part.indices.length; i += 3) {
        for (let j = 0; j < 3; j++) {
          const vertex = part.indices[i + j] * 2;
          const x = uv[vertex] * canvas.width;
          const y = uv[vertex + 1] * canvas.height;
          if (!j) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
      ctx.stroke();
    }
  } catch (error) {
    if (revision !== textureRevision) return;
    const message = error instanceof Error ? error.message : String(error);
    $("textureEmpty").textContent = message;
    const warnings = part?.warnings ?? scenes[activeSide]?.warnings;
    if (warnings && !warnings.some((warning) => warning.message === message))
      warnings.push({ kind: "unsupported", message });
    renderWarnings();
  }
}

function duration(): number {
  const scene = scenes.current;
  return scene?.particles ? PARTICLE_PREVIEW_MAX_TIME : scene?.animation ? clipDuration(scene.animation) : 0;
}

function seek(seconds: number): void {
  time = Math.max(0, Math.min(duration(), seconds));
  $<HTMLInputElement>("time").value = String(time);
  $("timeLabel").textContent = `${time.toFixed(2)} / ${duration().toFixed(2)} s`;
  for (const side of ["current", "vanilla"] as const) {
    if (renderFailures.has(side)) continue;
    try {
      views[side]?.setTime(time);
    } catch (error) {
      setPlaying(false);
      $(`${side}Status`).textContent = `Playback failed: ${String(error)}`;
    }
  }
}

function tick(now: number): void {
  frameRequest = 0;
  if (!playing || document.hidden) return;
  const elapsed = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  let next = time + elapsed * Number(pickerValue("speed"));
  const end = duration();
  if (next >= end) {
    if ($<HTMLInputElement>("loop").checked && end > 0) next %= end;
    else {
      next = end;
      setPlaying(false);
    }
  }
  seek(next);
  if (playing) frameRequest = requestAnimationFrame(tick);
}

function setPlaying(value: boolean): void {
  playing = value && duration() > 0;
  cancelAnimationFrame(frameRequest);
  frameRequest = 0;
  lastFrame = 0;
  const button = $("play");
  button.replaceChildren(playing ? document.createTextNode("Ⅱ") : iconEl("play"));
  button.setAttribute("aria-label", playing ? "Pause" : "Play");
  button.dataset.tip = playing ? "Pause" : "Play";
  button.setAttribute("aria-pressed", String(playing));
  if (playing && !document.hidden) frameRequest = requestAnimationFrame(tick);
}

function renderPlayback(): void {
  const scene = scenes.current;
  $("timeline").hidden = !(scene?.animations?.length || scene?.animation || scene?.particles);
  const picker = $("animation");
  picker.hidden = !!scene?.particles;
  animationPicker.setItems(
    [
      { value: "", label: "Bind pose" },
      ...(scene?.animations ?? []).map((clip) => ({
        value: clip.id,
        label: `${clip.label ?? clip.id}${clip.kind === "additive_animation" ? " (additive)" : ""}`,
        description: clip.resource.error ?? filename(clip.resource.fsPath ?? clip.resource.reference),
      })),
    ],
    scene?.animation?.id ?? ""
  );
  $<HTMLInputElement>("time").max = String(duration());
  for (const id of ["play", "restart", "time", "speed", "loop"])
    $<HTMLInputElement>(id).disabled = duration() === 0;
  if (!duration()) setPlaying(false);
}

$("animation").addEventListener("change", () => {
  setPlaying(false);
  send({ type: "animation", id: pickerValue("animation") || undefined });
});
$("chooseMesh").addEventListener("click", () => send({ type: "chooseMesh" }));
$("play").addEventListener("click", () => {
  if (!playing && time >= duration()) seek(0);
  setPlaying(!playing);
});
$("restart").addEventListener("click", () => seek(0));
$("time").addEventListener("input", () => {
  setPlaying(false);
  seek(Number($<HTMLInputElement>("time").value));
});
document.addEventListener("visibilitychange", () => setPlaying(playing));
for (const side of ["current", "vanilla"] as const) {
  $(`${side}View`).addEventListener("pointerdown", () => {
    if (activeSide !== side && scenes[side]) {
      activeSide = side;
      renderInspector();
    }
  });
}

for (const id of ["mode", "lod", "backfaces", "axes", "bones", "clipEnabled", "clip"]) {
  $(id).addEventListener("input", () => {
    configure();
    $<HTMLInputElement>("clip").disabled = !$<HTMLInputElement>("clipEnabled").checked;
    if (id === "lod") {
      for (const side of ["current", "vanilla"] as const) {
        const part = scenes[side]?.parts.find((part) => part.lod === settings().lod);
        selections[side] = part?.id;
        views[side]?.select(part?.id);
      }
      renderInspector();
    }
  });
}
for (const id of ["textureSlot", "channel", "uv"])
  $(id).addEventListener("change", () => {
    void renderTexture();
  });
$("refresh").addEventListener("click", () => send({ type: "refresh" }));
$("openFile").addEventListener("click", () => {
  const slot = pickerValue("textureSlot");
  send({ type: "openFile", side: activeSide, ...(slot ? { partId: selectedPart()?.id, slot } : {}) });
});
$("fit").addEventListener("click", () => views.current?.fit());
$("compare").addEventListener("change", () => {
  const enabled = $<HTMLInputElement>("compare").checked;
  $("vanillaView").hidden = !enabled;
  $("views").toggleAttribute("data-compare", enabled);
  views.current?.fit();
  if (!enabled) {
    views.vanilla?.dispose();
    delete views.vanilla;
    delete scenes.vanilla;
    activeSide = "current";
    renderInspector();
  }
  send({ type: "compare", enabled });
});
$("findUsages").addEventListener("click", () => {
  $("usages").textContent = "Finding usages...";
  send({ type: "usages", side: activeSide });
});
$("capture").addEventListener("click", () => {
  const available = [
    views.current,
    $<HTMLInputElement>("compare").checked ? views.vanilla : undefined,
  ].filter((view): view is MeshViewport => !!view);
  if (!available.length) return;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = available.reduce((sum, view) => sum + view.renderer.domElement.width, 0);
    canvas.height = Math.max(...available.map((view) => view.renderer.domElement.height));
    const ctx = canvas.getContext("2d")!;
    let x = 0;
    for (const [index, view] of available.entries()) {
      view.render();
      ctx.drawImage(view.renderer.domElement, x, 0);
      ctx.font = "16px sans-serif";
      ctx.fillStyle = "#111111cc";
      ctx.fillRect(x + 8, 8, 80, 28);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(index ? "Vanilla" : "Current", x + 16, 27);
      x += view.renderer.domElement.width;
    }
    send({ type: "savePng", dataUrl: canvas.toDataURL("image/png") });
  } catch (error) {
    $("currentStatus").textContent = `PNG capture failed: ${String(error)}`;
  }
});

window.addEventListener("message", (event: MessageEvent<HostToApp>) => {
  const message = event.data;
  switch (message.type) {
    case "scene":
      receiveScene(message.side, message.scene);
      break;
    case "loading":
      $(`${message.side}Status`).textContent = "Refreshing...";
      break;
    case "error":
      views[message.side]?.clear();
      delete scenes[message.side];
      $(`${message.side}Status`).textContent = message.message;
      $<HTMLButtonElement>("capture").disabled = !scenes.current;
      renderInspector();
      if (message.side === "current") {
        setPlaying(false);
        $("chooseMesh").hidden = !message.meshRequired;
        renderPlayback();
      }
      break;
    case "choices": {
      const choices = $("choices");
      choices.replaceChildren();
      const select = document.createElement("button");
      select.id = "assetChoice";
      select.setAttribute("aria-label", "Asset definition");
      dropdown(select, [
        { value: "", label: "Choose a mesh or entity..." },
        ...message.choices.map((choice, index) => ({
          value: String(index),
          label: `${choice.name} (${choice.kind})`,
        })),
      ]);
      select.addEventListener("change", () => {
        if (select.value !== "") {
          const choice = message.choices[Number(select.value)];
          send({
            type: "choose",
            name: choice.name,
            kind: choice.kind,
            ...(choice.animation ? { meshUri: choice.source.uri, animation: choice.animation } : {}),
          });
        }
      });
      choices.append(select);
      $("currentStatus").textContent = "Choose an asset definition to preview.";
      break;
    }
    case "usages": {
      const usages = $("usages");
      usages.replaceChildren();
      if (message.result.limitation) usages.append(text("p", message.result.limitation, "muted"));
      if (!message.result.sources.length)
        usages.append(text("p", "No usages found in the searched sources.", "muted"));
      for (const source of message.result.sources) {
        const row = document.createElement("p");
        row.append(sourceLink(source, `${source.name} · line ${source.line + 1}`));
        usages.append(row);
      }
      break;
    }
  }
});
window.addEventListener("beforeunload", () => {
  setPlaying(false);
  for (const view of Object.values(views)) view.dispose();
});
send({ type: "ready" });
