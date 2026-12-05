import type { AppToHost, HostToApp } from "../messages";
import { installTips } from "../../shared/tips";
declare function acquireVsCodeApi(): { postMessage(message: AppToHost): void };
const vscode = acquireVsCodeApi();
installTips();
const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
let revision = 0,
  page = 0;
const thumbnails = new Map<string, { image: HTMLImageElement; status: HTMLElement }>();
element("source").onclick = () => vscode.postMessage({ type: "source" });
element("refresh").onclick = () => vscode.postMessage({ type: "refresh" });
element("previous").onclick = () => vscode.postMessage({ type: "page", page: Math.max(0, page - 1) });
element("next").onclick = () => vscode.postMessage({ type: "page", page: page + 1 });
window.addEventListener("message", ({ data }: MessageEvent<HostToApp>) => {
  if (data.type === "error") {
    element("status").textContent = data.message;
    return;
  }
  if (data.type === "thumbnail") {
    if (data.revision !== revision) return;
    const row = thumbnails.get(data.id);
    if (row && data.uri) {
      row.image.src = data.uri;
      row.image.hidden = false;
    } else if (row && data.error) row.status.textContent = data.error;
    return;
  }
  revision = data.revision;
  page = data.page;
  thumbnails.clear();
  element("title").textContent = data.title;
  element("status").textContent = data.dirty ? "Inspecting unsaved source." : "Inspecting current source.";
  element("warnings").replaceChildren(
    ...data.warnings.map((warning) => {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = warning;
      return p;
    })
  );
  element("properties").replaceChildren(
    ...data.properties.map((property) => {
      const tr = document.createElement("tr"),
        key = document.createElement("td"),
        value = document.createElement("td");
      key.textContent = property.name;
      value.textContent = property.value;
      tr.append(key, value);
      return tr;
    })
  );
  element("resources").replaceChildren(
    ...data.resources.map((resource) => {
      const row = document.createElement("div"),
        content = document.createElement("div"),
        label = document.createElement("span"),
        status = document.createElement("span");
      row.className = "resource";
      content.className = "resource-content";
      label.className = "path";
      status.className = "muted";
      label.textContent = resource.value;
      status.textContent = resource.status;
      content.append(label, status);
      if (resource.preview !== "missing") {
        const button = document.createElement("button");
        button.className = "px-btn";
        button.dataset.variant = "outline";
        button.dataset.size = "sm";
        button.textContent =
          resource.preview === "media"
            ? "Open specimen / playback"
            : resource.preview === "mesh"
              ? "Open 3D preview"
              : "Open resource";
        button.onclick = () => vscode.postMessage({ type: "open", revision, id: resource.id });
        content.append(button);
      }
      if (resource.preview === "texture") {
        const image = document.createElement("img");
        image.hidden = true;
        image.alt = resource.value;
        row.append(image);
        thumbnails.set(resource.id, { image, status });
        vscode.postMessage({ type: "thumbnail", revision, id: resource.id });
      }
      row.append(content);
      return row;
    })
  );
  element<HTMLButtonElement>("previous").disabled = page === 0;
  element<HTMLButtonElement>("next").disabled = !data.more;
  element("page").textContent = `Page ${page + 1}`;
});
vscode.postMessage({ type: "ready" });
