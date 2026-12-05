import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { connect } from "./webview-cdp";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function checks() {
  const scratch = process.env.PX_MESH_TEST_SCRATCH!;
  const receipt = process.env.PX_MESH_TEST_RECEIPT!;
  const screenshot = process.env.PX_MESH_TEST_SCREENSHOT!;
  assert.ok(scratch && receipt && screenshot);
  const completed: string[] = [];
  const done = (message: string) => {
    completed.push(message);
    console.log(`Mesh editor check passed: ${message}`);
  };
  const observations: Record<string, unknown> = {};
  const folder = path.join(scratch, "Mod/gfx/models/vehicles");
  const mesh = path.join(folder, "travel_cart_01.mesh");
  const asset = path.join(folder, "travel_cart_01.asset");
  const meshBytes = await fs.readFile(mesh);
  const sourceText = await fs.readFile(asset, "utf8");
  const fixtures = JSON.parse(await fs.readFile(path.join(scratch, "fixtures.json"), "utf8")) as {
    animationId: string;
    animationFile: string;
    particleFile: string;
  };
  let ui: Awaited<ReturnType<typeof connect>> | undefined;
  const evaluate = (expression: string) => ui!.eval(expression);
  const waitFor = async (expression: string, label: string, attempts = 120) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await evaluate(expression)) return;
      await pause(100);
    }
    throw new Error(`Timed out: ${label}. Page: ${await evaluate("document.body.innerText")}`);
  };
  const waitHost = async (check: () => boolean, label: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      await pause(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const pickOption = async (id: string, pattern: string) => {
    await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
    await waitFor("Boolean(document.querySelector('.px-menu [role=option]'))", `${id} menu`);
    await evaluate(`(() => {
      const pattern = new RegExp(${JSON.stringify(pattern)});
      const option = [...document.querySelectorAll('.px-menu [role=option]')].find(el => pattern.test(el.querySelector('.px-grow').firstChild.textContent.trim()));
      if (!option) throw new Error('Missing menu choice: ' + pattern);
      option.click();
    })()`);
  };
  const input = async (id: string, value: string | boolean) => {
    if (
      await evaluate(
        `document.getElementById(${JSON.stringify(id)}).matches('button[aria-haspopup=listbox]')`
      )
    ) {
      const labels: Record<string, string> = {
        lit: "Textured",
        solid: "Solid",
        wireframe: "Wireframe",
        checker: "UV checker",
        rgba: "RGBA",
        r: "Red",
        g: "Green",
        b: "Blue",
        a: "Alpha",
      };
      const label =
        id === "mode" || id === "channel"
          ? labels[String(value)]
          : id === "speed"
            ? `${value}×`
            : value === ""
              ? "Bind pose"
              : String(value);
      await pickOption(id, `^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${id === "lod" ? " \\(" : "$"}`);
      return;
    }
    await evaluate(
      `(() => { const el=document.getElementById(${JSON.stringify(id)}); el.${typeof value === "boolean" ? "checked" : "value"}=${JSON.stringify(value)}; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); })()`
    );
  };
  const pixels = (side = "current") =>
    evaluate(`(() => {
    const canvas=document.querySelector('#${side}View canvas');
    if (!canvas) return null;
    const gl=canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return null;
    const bytes=new Uint8Array(canvas.width*canvas.height*4);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    let hash=2166136261, changed=0;const colors=new Set();
    for(let i=0;i<bytes.length;i+=16){ hash=Math.imul(hash^bytes[i],16777619)>>>0; colors.add((bytes[i]<<16)|(bytes[i+1]<<8)|bytes[i+2]);if(bytes[i]!==32 || bytes[i+1]!==36 || bytes[i+2]!==42) changed++; }
    return {width:canvas.width,height:canvas.height,changed,colors:colors.size,hash};
  })()`);
  const textureHash = () =>
    evaluate(`(() => {
    const c=document.getElementById('textureCanvas'), b=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let hash=2166136261; for(let i=0;i<b.length;i+=16) hash=Math.imul(hash^b[i],16777619)>>>0; return hash;
  })()`);
  const attach = async () => {
    ui?.close();
    ui = await connect("Boolean(document.getElementById('currentView') && document.getElementById('lod'))");
  };
  const capture = async (file: string) => {
    await vscode.commands.executeCommand("notifications.clearAll");
    const viewportFile = file.replace(/\.png$/, "-viewport.png");
    const viewport = (await evaluate(`(() => {
      const views=[...document.querySelectorAll('#views .view:not([hidden]) canvas')];
      const canvas=document.createElement('canvas');
      canvas.width=views.reduce((sum,view)=>sum+view.width,0);
      canvas.height=Math.max(...views.map(view=>view.height));
      const ctx=canvas.getContext('2d');let x=0;
      for(const view of views){ctx.drawImage(view,x,0);x+=view.width;}
      return canvas.toDataURL('image/png');
    })()`)) as string;
    await fs.writeFile(viewportFile, Buffer.from(viewport.slice("data:image/png;base64,".length), "base64"));
    ((observations.viewportScreenshots ??= []) as string[]).push(viewportFile);
    try {
      await Promise.race([
        (async () => {
          // The shared helper waits for workbench animation frames, which can stop in a GPU test window.
          await ui!.sendWorkbench("Page.bringToFront", {});
          await pause(250);
          const shot = await ui!.sendWorkbench("Page.captureScreenshot", {
            format: "png",
            fromSurface: true,
          });
          await fs.writeFile(file, Buffer.from(shot.data as string, "base64"));
        })(),
        pause(5000).then(() => {
          throw new Error("Workbench screenshot exceeded five seconds");
        }),
      ]);
    } catch (failure) {
      const failures = (observations.captureFailures ??= []) as string[];
      failures.push(`${file}: ${String(failure)}`);
      console.log(`Mesh editor screenshot limitation: ${String(failure)}`);
    }
  };
  const sceneReady = () =>
    waitFor(
      "document.getElementById('parts').children.length>0 && document.getElementById('currentStatus').textContent===''",
      "mesh scene"
    );
  type PixelStats = { width: number; height: number; changed: number; colors: number; hash: number };
  const stablePixels = async (label: string, minimum = 1000): Promise<PixelStats> => {
    let stable = 0;
    let lastHash = -1;
    for (let attempt = 0; attempt < 80; attempt++) {
      const frame = (await pixels()) as PixelStats;
      stable =
        frame?.changed >= minimum && frame.colors > 16 ? (frame.hash === lastHash ? stable + 1 : 1) : 0;
      lastHash = frame?.hash ?? -1;
      if (stable >= 3) return frame;
      await pause(100);
    }
    throw new Error(`Timed out: ${label} has no settled visible frame`);
  };
  const pausePlayback = () =>
    evaluate(
      "if(document.getElementById('play').getAttribute('aria-label')==='Pause')document.getElementById('play').click()"
    );
  const seek = async (seconds: number) => {
    await input("time", String(seconds));
    assert.equal(await evaluate("document.getElementById('play').getAttribute('aria-label')"), "Play");
  };
  const closeEditors = async () => {
    ui?.close();
    ui = undefined;
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  };
  const waitWorkbench = async (expression: string, label: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await ui!.evalWorkbench(expression)) return;
      await pause(100);
    }
    throw new Error(`Timed out: ${label}. Workbench: ${await ui!.evalWorkbench("document.body.innerText")}`);
  };
  const pickHostOption = async (label: string) => {
    const rowExpression = `[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(row=>row.querySelector('.label-name')?.textContent===${JSON.stringify(label)} && row.getBoundingClientRect().width>0 && row.getBoundingClientRect().height>0)`;
    await waitWorkbench(`Boolean(${rowExpression})`, `file action ${label}`);
    const point = (await ui!.evalWorkbench(
      `(() => {const row=${rowExpression};const rect=row.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};})()`
    )) as { x: number; y: number };
    await ui!.sendWorkbench("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...point,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await ui!.sendWorkbench("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...point,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await waitWorkbench(`!(${rowExpression})`, `file action ${label} accepted`);
  };
  const copiedPath = async (expected: string) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      if ((await vscode.env.clipboard.readText()).toLowerCase() === expected.toLowerCase()) return;
      await pause(100);
    }
    assert.equal((await vscode.env.clipboard.readText()).toLowerCase(), expected.toLowerCase());
  };
  let error: unknown;
  try {
    await vscode.extensions.getExtension("JDeffner.px-toolkit")!.activate();
    await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(mesh), "px.meshPreview");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await attach();
    // The extension can activate before its language server is ready.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await evaluate("document.getElementById('parts').children.length>0")) break;
      await pause(500);
      await evaluate("document.getElementById('refresh').click()");
    }
    await sceneReady();
    await input("axes", false);
    const initial = (await pixels()) as { changed: number; colors: number; hash: number };
    assert.ok(
      initial?.changed > 1000 && initial.colors > 16,
      "WebGL draws nonuniform mesh geometry after hiding axes and bounds"
    );
    observations.directMeshPixels = initial;
    assert.match(String(await evaluate("document.getElementById('resource').innerText")), /mod/i);
    assert.ok(
      await evaluate(
        "Boolean(document.querySelector('#material .material-shader .path')?.textContent.trim())"
      ),
      "material reports the shader"
    );
    assert.equal(await evaluate("document.querySelectorAll('select').length"), 0);
    await evaluate("document.getElementById('lod').click()");
    assert.equal(await evaluate("document.querySelectorAll('.px-menu [role=option]').length"), 3);
    await evaluate("document.getElementById('lod').click()");
    const lodHashes = [];
    for (const lod of ["0", "1", "2"]) {
      await input("lod", lod);
      const result = (await pixels()) as { changed: number; colors: number; hash: number };
      assert.ok(result.changed > 1000 && result.colors > 16, `LOD ${lod} renders geometry`);
      lodHashes.push(result.hash);
    }
    assert.ok(new Set(lodHashes).size > 1, "LOD selection changes rendered geometry");
    observations.lodHashes = lodHashes;
    await input("lod", "0");
    done(
      "packaged .mesh custom-editor entry point, WebGL geometry, resource origin, material metadata and three LODs"
    );

    ui?.close();
    ui = undefined;
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await pause(500);
    const assetDocument = await vscode.workspace.openTextDocument(asset);
    await vscode.window.showTextDocument(assetDocument);
    await vscode.commands.executeCommand("px.openMeshPreview", vscode.Uri.file(asset));
    await attach();
    await waitFor("Boolean(document.getElementById('assetChoice'))", "asset definition choices");
    await pickOption("assetChoice", "\\(pdxmesh\\)$");
    await sceneReady();
    await input("axes", false);
    await waitFor(
      "Boolean(document.querySelector('#material .texture-row .source-link'))",
      "texture navigation"
    );
    await input("uv", false);
    await pause(500);
    assert.match(String(await evaluate("document.getElementById('resource').textContent")), /Scale 1\b/);
    await evaluate(
      "if(!document.getElementById('warningsSection').open)document.querySelector('#warningsSection summary').click()"
    );
    assert.match(String(await evaluate("document.getElementById('warnings').innerText")), /approximat/i);
    await capture(screenshot);
    observations.assetMetadata = await evaluate(
      "({resource:document.getElementById('resource').innerText,material:document.getElementById('material').innerText,warnings:document.getElementById('warnings').innerText})"
    );
    done(
      "asset command entry point, definition selection, source/material/texture metadata and explicit shader limits"
    );

    for (const theme of ["Default Light Modern", "Default Dark Modern"]) {
      await vscode.workspace
        .getConfiguration("workbench")
        .update("colorTheme", theme, vscode.ConfigurationTarget.Global);
      await waitFor(
        `document.body.classList.contains(${JSON.stringify(theme.includes("Light") ? "vscode-light" : "vscode-dark")})`,
        "webview theme"
      );
      await sceneReady();
      await evaluate(
        "document.getElementById('inspector').style.setProperty('--px-sidepanel-width','280px')"
      );
      await pause(200);
      await evaluate(
        "(() => {const body=document.querySelector('.px-sidepanel-body');body.scrollTop=document.getElementById('textureSection').getBoundingClientRect().top-body.getBoundingClientRect().top+body.scrollTop-20;document.getElementById('channel').click();})()"
      );
      const measured = (await evaluate(`(() => {
        const trigger=document.getElementById('channel'), arrow=trigger.querySelector('svg'), label=trigger.querySelector('.px-truncate');
        const a=arrow.getBoundingClientRect(), b=trigger.getBoundingClientRect(), l=label.getBoundingClientRect();
        const menu=document.querySelector('.px-popover');
        return {arrowVisible:a.width>=12 && a.height>=12 && a.right<=b.right && a.left>=l.right, background:getComputedStyle(menu).backgroundColor, options:menu.querySelectorAll('[role=option]').length, overflow:document.querySelector('.inspector-content').scrollWidth>document.querySelector('.inspector-content').clientWidth};
      })()`)) as { arrowVisible: boolean; background: string; options: number; overflow: boolean };
      assert.ok(measured.arrowVisible, "dropdown chevron retains its own visible space");
      assert.equal(measured.options, 5);
      assert.equal(
        measured.overflow,
        false,
        `narrow inspector has no horizontal overflow: ${JSON.stringify(await evaluate("[...document.querySelectorAll('.inspector-content, .inspector-content *')].filter(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).overflowX==='visible').map(el=>({tag:el.tagName,cls:el.className,id:el.id,width:el.clientWidth,scroll:el.scrollWidth}))"))}`
      );
      assert.notEqual(measured.background, "rgba(0, 0, 0, 0)");
      observations[theme] = measured;
      await capture(
        screenshot.replace("-editor.png", theme.includes("Light") ? "-menu-light.png" : "-menu-dark.png")
      );
      await ui!.sendWorkbench("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await waitFor("!document.querySelector('.px-popover')", "Escape closes option menu");
      assert.equal(await evaluate("document.activeElement.id"), "channel");
    }
    await input("channel", "g");
    await waitFor(
      "document.getElementById('textureStatus').textContent.includes('Green')",
      "channel selection updates texture inspection"
    );
    await input("channel", "rgba");
    await evaluate(
      "document.getElementById('inspector').style.setProperty('--px-sidepanel-width','340px');document.querySelector('.px-sidepanel-body').scrollTop=0"
    );
    await sceneReady();
    done(
      "opened dark/light menus retain visible chevrons at 280px, keyboard dismissal restores focus and texture controls update inspection"
    );

    const clipboardBefore = await vscode.env.clipboard.readText();
    try {
      for (const [file, expected] of [
        [path.basename(mesh), mesh],
        ["travel_cart_canvas_01_a_diffuse.dds", path.join(folder, "travel_cart_canvas_01_a_diffuse.dds")],
      ]) {
        await evaluate("document.getElementById('openFile').click()");
        await pickHostOption(file);
        await pickHostOption("Copy file path");
        await copiedPath(expected);
      }
    } finally {
      await vscode.env.clipboard.writeText(clipboardBefore);
    }
    done(
      "Open / edit reaches the resolved mesh and selected DDS through real file/action pickers; Copy file path uses the chosen resource"
    );

    await evaluate("document.querySelector('#resource .source-link').click()");
    await waitHost(
      () => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === asset.toLowerCase(),
      "asset source navigation"
    );
    assert.equal(vscode.window.activeTextEditor!.selection.start.line, 0);
    await vscode.commands.executeCommand("workbench.action.previousEditor");
    await evaluate("document.querySelector('#material .texture-row .source-link').click()");
    await waitHost(
      () =>
        vscode.window.tabGroups.all.some((group) =>
          group.tabs.some(
            (tab) =>
              tab.isActive &&
              tab.input instanceof vscode.TabInputCustom &&
              tab.input.viewType === "px.ddsPreview"
          )
        ),
      "DDS editor navigation"
    );
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    done("source link reaches the asset line and texture link opens the DDS custom editor");

    await input("compare", true);
    await waitFor(
      "document.querySelector('#vanillaView canvas') && document.getElementById('vanillaStatus').textContent===''",
      "vanilla counterpart"
    );
    // Identical copied inputs must show diffuse detail on both sides, beyond plain lit geometry.
    await input("mode", "solid");
    const solidCurrent = (await pixels()) as { changed: number; colors: number; hash: number };
    const solidVanilla = (await pixels("vanilla")) as { changed: number; colors: number; hash: number };
    await input("mode", "lit");
    const textureFrames: unknown[] = [];
    let stableFrames = 0;
    let previousPair = "";
    for (let attempt = 0; attempt < 120; attempt++) {
      const current = (await pixels()) as { changed: number; colors: number; hash: number };
      const vanilla = (await pixels("vanilla")) as { changed: number; colors: number; hash: number };
      const pair = `${current.hash}:${vanilla.hash}`;
      const detailed =
        current.colors > solidCurrent.colors * 2 &&
        vanilla.colors > solidVanilla.colors * 2 &&
        current.hash !== solidCurrent.hash &&
        vanilla.hash !== solidVanilla.hash;
      stableFrames = detailed ? (pair === previousPair ? stableFrames + 1 : 1) : 0;
      previousPair = pair;
      textureFrames.push({ current, vanilla, detailed, stableFrames });
      if (stableFrames >= 3) break;
      await pause(100);
    }
    observations.compareTextureSettling = { solidCurrent, solidVanilla, frames: textureFrames };
    assert.ok(stableFrames >= 3, "both comparison sides gain diffuse detail and settle beyond solid shading");
    const vanillaPixels = (await pixels("vanilla")) as { changed: number; colors: number; hash: number };
    assert.ok(vanillaPixels.changed > 1000);
    observations.comparePixels = vanillaPixels;
    await capture(screenshot.replace("-editor.png", "-compare.png"));
    await input("compare", false);
    await pause(250);
    done(
      "same relative mod path resolves the read-only vanilla counterpart and both sides settle with diffuse texture detail"
    );

    // Wheel input is handled by OrbitControls; the resulting frame proves camera change.
    const beforeZoom = (await pixels()) as { hash: number };
    await evaluate(
      "document.querySelector('#currentView canvas').dispatchEvent(new WheelEvent('wheel',{deltaY:-150,bubbles:true,cancelable:true}))"
    );
    const afterZoom = (await pixels()) as { hash: number };
    assert.notEqual(afterZoom.hash, beforeZoom.hash, "zoom changes the rendered frame");
    // Real middle-button input enters OrbitControls through the editor's webview.
    const viewport = (await evaluate(
      "(() => {const r=document.querySelector('#currentView canvas').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()"
    )) as { x: number; y: number };
    const frame = (await ui!.evalWorkbench(
      "(() => {const el=[...document.querySelectorAll('iframe')].find(e=>e.getBoundingClientRect().width>300 && e.getBoundingClientRect().height>200);if(!el)throw new Error('No visible webview iframe');const r=el.getBoundingClientRect();return {x:r.left,y:r.top};})()"
    )) as { x: number; y: number };
    const panFrom = { x: frame.x + viewport.x, y: frame.y + viewport.y };
    const beforePan = (await pixels()) as { hash: number };
    await ui!.sendWorkbench("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...panFrom,
      button: "middle",
      buttons: 4,
      clickCount: 1,
    });
    await ui!.sendWorkbench("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: panFrom.x + 85,
      y: panFrom.y,
      button: "middle",
      buttons: 4,
    });
    await ui!.sendWorkbench("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: panFrom.x + 85,
      y: panFrom.y,
      button: "middle",
      buttons: 0,
      clickCount: 1,
    });
    assert.notEqual(
      ((await pixels()) as { hash: number }).hash,
      beforePan.hash,
      "middle drag moves the rendered scene"
    );
    await evaluate("document.getElementById('fit').click()");
    done("middle-button drag pans the rendered mesh and Fit to view remains reachable");
    await evaluate("document.querySelectorAll('#parts .part button')[1].click()");
    const selectedName = await evaluate(
      "document.querySelector('#parts [aria-current=true] button').textContent"
    );
    const selectedIndex = await evaluate(
      "[...document.querySelectorAll('#parts .part')].findIndex(row=>row.getAttribute('aria-current')==='true')"
    );
    const stable = (await pixels()) as { hash: number };
    await fs.writeFile(mesh, Buffer.from("not a mesh"));
    await waitFor(
      "document.getElementById('currentStatus').textContent!=='' && !document.getElementById('currentStatus').textContent.includes('Refreshing')",
      "malformed binary error"
    );
    assert.equal(await evaluate("document.getElementById('capture').disabled"), true);
    observations.binaryFailure = await evaluate("document.getElementById('currentStatus').innerText");
    const failureClipboard = await vscode.env.clipboard.readText();
    try {
      await evaluate("document.getElementById('openFile').click()");
      await pickHostOption("Copy file path");
      await copiedPath(asset);
    } finally {
      await vscode.env.clipboard.writeText(failureClipboard);
    }
    await fs.writeFile(mesh, meshBytes);
    await sceneReady();
    await pause(500);
    assert.equal(
      await evaluate("document.querySelector('#parts [aria-current=true] button').textContent"),
      selectedName
    );
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('#parts .part')].findIndex(row=>row.getAttribute('aria-current')==='true')"
      ),
      selectedIndex
    );
    assert.equal(
      ((await pixels()) as { hash: number }).hash,
      stable.hash,
      "camera and selection survive a binary refresh"
    );
    done(
      "binary watcher reports malformed mesh, keeps Open / edit available, disables capture, recovers after repair and preserves zoom/selected part"
    );

    const textureFile = (await evaluate(
      "document.querySelector('#material .texture-row .source-link').title"
    )) as string;
    const textureRelative = path.relative(path.join(scratch, "Mod"), textureFile);
    assert.ok(
      !path.isAbsolute(textureRelative) && !textureRelative.startsWith(".."),
      "texture edits stay in the scratch mod"
    );
    const textureOriginal = await fs.readFile(textureFile);
    const donor = path.join(
      folder,
      path.basename(textureFile).includes("canvas")
        ? "travel_cart_01_a_diffuse.dds"
        : "travel_cart_canvas_01_a_diffuse.dds"
    );
    const beforeTexture = await textureHash();
    await fs.copyFile(donor, textureFile);
    await waitFor(
      `(() => {const c=document.getElementById('textureCanvas'),b=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let hash=2166136261;for(let i=0;i<b.length;i+=16)hash=Math.imul(hash^b[i],16777619)>>>0;return hash!==${beforeTexture};})()`,
      "live texture refresh"
    );
    await fs.writeFile(textureFile, textureOriginal);
    done("DDS dependency change refreshes decoded texture pixels without reopening");

    const edit = new vscode.WorkspaceEdit();
    edit.insert(assetDocument.uri, new vscode.Position(1, 0), "\tscale = 2\n");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await waitFor(
      "document.getElementById('resource').textContent.includes('Scale 2')",
      "dirty asset refresh"
    );
    assert.ok(assetDocument.isDirty);
    assert.equal(
      await fs.readFile(asset, "utf8"),
      sourceText,
      "dirty source preview does not save or overwrite the asset"
    );
    done("unsaved asset edits refresh scene scale while disk source remains unchanged");

    await vscode.commands.executeCommand(
      "px.openMeshPreview",
      vscode.Uri.file(path.join(scratch, "Mod/descriptor.mod"))
    );
    await waitFor("true", "command completion");
    await pause(200);
    const notifications = (await ui!.evalWorkbench("document.body.innerText")) as string;
    assert.match(notifications, /Choose a local \.mesh, \.anim, \.asset or \.particle2 file/);
    done("unsupported command target produces the actionable local-file message");

    // Restore only the owned scratch document after proving that dirty source took priority.
    const restore = new vscode.WorkspaceEdit();
    restore.replace(
      assetDocument.uri,
      new vscode.Range(assetDocument.positionAt(0), assetDocument.positionAt(assetDocument.getText().length)),
      sourceText
    );
    assert.ok(await vscode.workspace.applyEdit(restore));
    assert.ok(await assetDocument.save());
    await closeEditors();
    await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(mesh), "px.meshPreview");
    await attach();
    await sceneReady();
    await input("animation", fixtures.animationId);
    await waitFor(
      `document.getElementById('animation').value===${JSON.stringify(fixtures.animationId)} && Number(document.getElementById('time').max)>0 && !document.getElementById('timeline').hidden`,
      "skeletal clip loaded"
    );
    await pausePlayback();
    await input("axes", false);
    await input("mode", "solid");
    const duration = Number(await evaluate("document.getElementById('time').max"));
    const firstTime = Math.min(duration * 0.15, duration - 0.001);
    const secondTime = Math.min(duration * 0.65, duration - 0.001);
    await seek(firstTime);
    const firstPose = await stablePixels("first skeletal pose");
    await seek(secondTime);
    const secondPose = await stablePixels("second skeletal pose");
    assert.notEqual(secondPose.hash, firstPose.hash, "skeletal seeking deforms the visible mesh");
    await seek(firstTime);
    assert.equal(
      (await stablePixels("repeated skeletal seek")).hash,
      firstPose.hash,
      "same skeletal time renders the same pose"
    );
    observations.animationPoses = { duration, firstTime, secondTime, firstPose, secondPose };
    await evaluate("document.getElementById('play').click()");
    await waitFor(
      `Number(document.getElementById('time').value)>${firstTime + Math.min(0.05, duration * 0.05)}`,
      "Play advances the skeletal timeline"
    );
    await pausePlayback();
    const pausedTime = await evaluate("document.getElementById('time').value");
    await pause(300);
    assert.equal(
      await evaluate("document.getElementById('time').value"),
      pausedTime,
      "Pause stops timeline advancement"
    );
    await seek(secondTime);
    await evaluate("document.querySelectorAll('#parts .part button')[1].click()");
    await evaluate(
      "document.querySelector('#currentView canvas').dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true,cancelable:true}))"
    );
    const beforeRefresh = await stablePixels("paused animation before refresh");
    const refreshTime = Number(await evaluate("document.getElementById('time').value"));
    const refreshSelection = await evaluate(
      "document.querySelector('#parts [aria-current=true] button').textContent"
    );
    await evaluate(
      `new Promise((resolve,reject)=>{const target=document.getElementById('resource');const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Animation refresh did not update the inspector'));},8000);const observer=new MutationObserver(()=>{clearTimeout(timer);observer.disconnect();resolve(true);});observer.observe(target,{childList:true});document.getElementById('refresh').click();})`
    );
    await sceneReady();
    assert.equal(
      Number(await evaluate("document.getElementById('time').value")),
      refreshTime,
      "Refresh preserves paused time"
    );
    assert.equal(
      await evaluate("document.getElementById('play').getAttribute('aria-label')"),
      "Play",
      "Refresh preserves paused playback"
    );
    assert.equal(
      await evaluate("document.querySelector('#parts [aria-current=true] button').textContent"),
      refreshSelection
    );
    assert.equal(
      (await stablePixels("paused animation after refresh")).hash,
      beforeRefresh.hash,
      "Refresh preserves animated pose, camera and selected part"
    );
    await input("mode", "lit");
    await stablePixels("textured animation capture");
    await capture(screenshot.replace("-editor.png", "-animation.png"));
    done(
      "raw mesh animation selection, deformed deterministic seeks, Play/Pause and refreshed paused time/camera/selection"
    );

    await closeEditors();
    await vscode.commands.executeCommand("px.openMeshPreview", vscode.Uri.file(fixtures.animationFile));
    await attach();
    await waitFor(
      "document.getElementById('parts').children.length>0 || Boolean(document.getElementById('assetChoice'))",
      "direct animation owner result"
    );
    if (await evaluate("Boolean(document.getElementById('assetChoice'))")) {
      await pickOption("assetChoice", "\\(pdxmesh\\)$");
    }
    await sceneReady();
    await waitFor(
      "Number(document.getElementById('time').max)>0 && document.getElementById('animation').value!==''",
      "direct animation resolves its owner"
    );
    await pausePlayback();
    observations.directAnimation = await evaluate(
      "({name:document.getElementById('title').textContent,clip:document.getElementById('animation').value,resource:document.getElementById('resource').innerText})"
    );
    done("direct .anim command resolves a model owner and exposes its selected animation");

    // Use the visible hover link, including its encoded definition and clip selection.
    const sourceEditor = await vscode.window.showTextDocument(assetDocument);
    await vscode.commands.executeCommand("workbench.action.closeOtherEditors");
    const animationOffset = sourceText.indexOf(path.basename(fixtures.animationFile)) + 3;
    assert.ok(animationOffset >= 3);
    const hoverPosition = assetDocument.positionAt(animationOffset);
    sourceEditor.selection = new vscode.Selection(hoverPosition, hoverPosition);
    sourceEditor.revealRange(new vscode.Range(hoverPosition, hoverPosition));
    await vscode.commands.executeCommand("editor.action.showHover");
    await waitWorkbench(
      "[...document.querySelectorAll('.monaco-hover a')].some(link=>link.textContent==='Preview')",
      "visible asset animation hover Preview link"
    );
    await ui!.evalWorkbench(
      "[...document.querySelectorAll('.monaco-hover a')].find(link=>link.textContent==='Preview').click()"
    );
    await attach();
    await sceneReady();
    await waitFor(
      `document.getElementById('animation').value===${JSON.stringify(fixtures.animationId)} && Number(document.getElementById('time').max)>0`,
      "hover passes its model and animation to the 3D preview"
    );
    await pausePlayback();
    await evaluate("document.getElementById('toggleInspector').click()");
    assert.equal(
      await evaluate("document.getElementById('toggleInspector').getAttribute('aria-expanded')"),
      "false"
    );
    await evaluate(
      "document.getElementById('toggleInspector').click();document.querySelector('#displayOptions summary').click()"
    );
    assert.equal(await evaluate("document.getElementById('displayOptions').open"), true);
    await evaluate("document.querySelector('#displayOptions summary').click()");
    done(
      "visible asset-hover Preview action opens the chosen clip; shared inspector toggle and display-options controls are reachable"
    );

    await closeEditors();
    await vscode.commands.executeCommand("px.openMeshPreview", vscode.Uri.file(fixtures.particleFile));
    await attach();
    await waitFor(
      "document.getElementById('currentStatus').textContent==='' && !document.getElementById('timeline').hidden && document.getElementById('animation').hidden",
      "particle graph loaded"
    );
    await pausePlayback();
    assert.equal(
      await evaluate("document.getElementById('axes').checked"),
      false,
      "particles start without axes and bounds"
    );
    assert.equal(
      await evaluate("document.getElementById('uv').closest('label').hidden"),
      true,
      "mesh UV overlay is hidden for particle effects"
    );
    assert.equal(Number(await evaluate("document.getElementById('time').max")), 60);
    await seek(1.2);
    const particleFirst = await stablePixels("first particle atlas frame", 100);
    await capture(screenshot.replace("-editor.png", "-particle-1.png"));
    await seek(1.6);
    const particleSecond = await stablePixels("second particle atlas frame", 100);
    assert.notEqual(
      particleFirst.hash,
      particleSecond.hash,
      "particle seeking changes the visible atlas frame"
    );
    await capture(screenshot.replace("-editor.png", "-particle-2.png"));
    await seek(1.2);
    assert.equal(
      (await stablePixels("repeated particle seek", 100)).hash,
      particleFirst.hash,
      "same particle time renders the same deterministic frame"
    );
    await evaluate("document.getElementById('play').click()");
    await waitFor("Number(document.getElementById('time').value)>1.25", "particle Play advances");
    await pausePlayback();
    const particlePaused = await evaluate("document.getElementById('time').value");
    await pause(300);
    assert.equal(await evaluate("document.getElementById('time').value"), particlePaused);
    await evaluate("document.getElementById('restart').click()");
    assert.equal(Number(await evaluate("document.getElementById('time').value")), 0);
    assert.equal(
      ((await pixels()) as PixelStats).changed,
      0,
      "Restart at zero shows no fabricated particles before emission"
    );
    observations.particleFrames = {
      firstTime: 1.2,
      secondTime: 1.6,
      first: particleFirst,
      second: particleSecond,
    };
    done(
      "shipped roco_candle graph renders visible textured atlas frames, deterministic seeks, Play/Pause and a clear restart"
    );

    const particleSource = await fs.readFile(fixtures.particleFile, "utf8");
    await seek(1.2);
    await stablePixels("particle before malformed source", 100);
    await fs.writeFile(fixtures.particleFile, `${particleSource}\ngraph = {\n`);
    await waitFor(
      "/malformed|parse|brace|expected|unclosed/i.test(document.getElementById('currentStatus').textContent)",
      "malformed particle source error"
    );
    observations.particleFailure = await evaluate("document.getElementById('currentStatus').textContent");
    assert.match(String(observations.particleFailure), /malformed|parse|brace|expected|unclosed/i);
    assert.equal(((await pixels()) as PixelStats).changed, 0, "failed graph clears the previous particles");
    await fs.writeFile(fixtures.particleFile, particleSource);
    await waitFor(
      "document.getElementById('currentStatus').textContent==='' && !document.getElementById('timeline').hidden",
      "particle watcher recovery"
    );
    await pausePlayback();
    await seek(1.2);
    assert.equal((await stablePixels("repaired particle frame", 100)).hash, particleFirst.hash);
    await evaluate("document.querySelector('#resource .source-link').click()");
    await waitHost(
      () =>
        vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() ===
        fixtures.particleFile.toLowerCase(),
      "particle Source navigation"
    );
    done(
      "malformed particle graph reports a source error, clears stale particles, recovers through its watcher and Source reaches the actual file"
    );
    // Language detection retargets files inside mod/game roots. A separate
    // scratch source verifies the independent particle selector in plaintext.
    const plaintextParticle = path.join(scratch, "Outside/roco_candle.particle2");
    await fs.mkdir(path.dirname(plaintextParticle), { recursive: true });
    await fs.writeFile(plaintextParticle, particleSource);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("px.openMeshPreview", vscode.Uri.file(plaintextParticle));
    await attach();
    await waitFor(
      "document.getElementById('currentStatus').textContent==='' && !document.getElementById('timeline').hidden",
      "standalone particle preview"
    );
    await pausePlayback();
    await input("axes", false);
    await seek(1.2);
    const plaintextBefore = await stablePixels("standalone particle frame", 100);
    await evaluate("document.querySelector('#resource .source-link').click()");
    await waitHost(
      () =>
        vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === plaintextParticle.toLowerCase(),
      "standalone particle Source navigation"
    );
    const particleDocument = await vscode.languages.setTextDocumentLanguage(
      vscode.window.activeTextEditor!.document,
      "plaintext"
    );
    assert.equal(particleDocument.languageId, "plaintext");
    const particleText = particleDocument.getText();
    const tint = /pdxns:values:Color\s*=\s*\{[\s\S]*?\bvalue\s*=\s*\{\s*([-\d.]+)/.exec(particleText);
    assert.ok(tint, "the shipped candle graph declares a color value");
    const tintOffset = tint.index + tint[0].length - tint[1].length;
    const tintEdit = new vscode.WorkspaceEdit();
    tintEdit.replace(
      particleDocument.uri,
      new vscode.Range(
        particleDocument.positionAt(tintOffset),
        particleDocument.positionAt(tintOffset + tint[1].length)
      ),
      "0.050000"
    );
    assert.ok(await vscode.workspace.applyEdit(tintEdit));
    await vscode.commands.executeCommand("workbench.action.previousEditor");
    await waitFor(
      `(() => {const canvas=document.querySelector('#currentView canvas'),gl=canvas.getContext('webgl2')||canvas.getContext('webgl'),bytes=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);let hash=2166136261;for(let i=0;i<bytes.length;i+=16)hash=Math.imul(hash^bytes[i],16777619)>>>0;return document.getElementById('currentStatus').textContent==='' && hash!==${plaintextBefore.hash};})()`,
      "unsaved plaintext particle tint reaches the renderer"
    );
    await pausePlayback();
    await seek(1.2);
    const dirtyParticle = await stablePixels("unsaved particle tint", 100);
    assert.notEqual(dirtyParticle.hash, plaintextBefore.hash);
    assert.ok(particleDocument.isDirty);
    assert.equal(particleDocument.languageId, "plaintext");
    assert.equal(
      await fs.readFile(plaintextParticle, "utf8"),
      particleSource,
      "dirty particle preview preserves the disk source"
    );
    observations.dirtyParticle = {
      language: particleDocument.languageId,
      before: plaintextBefore,
      after: dirtyParticle,
    };
    done(
      "unsaved plaintext .particle2 source edits reach the rendered effect while its disk source remains unchanged"
    );
  } catch (failure) {
    error = failure;
    if (ui) {
      observations.lastPage = await Promise.race([
        evaluate("document.body.innerText").catch(String),
        pause(5000).then(() => "Webview inspection exceeded five seconds"),
      ]);
      await capture(screenshot.replace("-editor.png", "-failure.png"));
    }
  } finally {
    ui?.close();
    const originals = JSON.parse(await fs.readFile(path.join(scratch, "originals.json"), "utf8")) as {
      file: string;
      sha256: string;
    }[];
    const unchanged = [];
    for (const original of originals) {
      const hash = createHash("sha256")
        .update(await fs.readFile(original.file))
        .digest("hex");
      unchanged.push({ file: original.file, unchanged: hash === original.sha256 });
    }
    if (unchanged.some((file) => !file.unchanged))
      error ??= new Error("An original game source changed during acceptance checks.");
    await fs.writeFile(
      receipt,
      JSON.stringify(
        {
          passed: !error,
          vscode: vscode.version,
          vsixSha256: process.env.PX_MESH_TEST_VSIX_HASH,
          scratch,
          screenshot,
          checks: completed,
          observations,
          originals: unchanged,
          unverified: [
            "PNG save-dialog cancellation requires native dialog control, which this CDP harness does not provide.",
          ],
          ...(error ? { error: String(error) } : {}),
        },
        null,
        2
      )
    );
  }
  if (error) throw error;
}

export async function run() {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      checks(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("3D editor checks exceeded 240 seconds")), 240_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
