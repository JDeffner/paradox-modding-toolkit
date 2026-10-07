import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { connect } from "./webview-cdp";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function run(): Promise<void> {
  const scratch = process.env.PX_FILE_TOOLS_SCRATCH!;
  const receipt = process.env.PX_FILE_TOOLS_RECEIPT!;
  const prefix = process.env.PX_FILE_TOOLS_SCREENSHOTS!;
  const fixture = JSON.parse(await fs.readFile(path.join(scratch, "fixtures.json"), "utf8")) as Record<
    string,
    string
  >;
  const checks: string[] = [];
  const screenshots: string[] = [];
  const observations: Record<string, unknown> = {};
  const loadedTools = () =>
    Object.keys(require.cache)
      .filter((file) => /[/\\]dist[/\\]tools[/\\](map|particles|media|resources)\.js$/i.test(file))
      .map((file) => path.basename(file))
      .sort();
  const loaded = (name: string) => {
    const current = loadedTools();
    observations[`${name}LoadedTools`] = current;
    assert.ok(current.includes(`${name}.js`), `The ${name} host bundle loads on first use`);
  };
  const failures: { section: string; error: string; page?: unknown }[] = [];
  let ui: Awaited<ReturnType<typeof connect>> | undefined;
  let appMarker = "";
  let failure: unknown;
  const evaluate = async (expression: string): Promise<unknown> => {
    try {
      return await ui!.eval(expression);
    } catch (error) {
      if (!String(error).includes("Cannot find context with specified id")) throw error;
      ui?.close();
      ui = await connect(appMarker);
      return ui.eval(expression);
    }
  };
  const wait = async (
    condition: () => Promise<unknown> | unknown,
    label: string,
    seconds = 15
  ): Promise<void> => {
    for (let i = 0; i < seconds * 10; i++) {
      if (await condition()) return;
      await pause(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  const waitUi = (expression: string, label: string, seconds?: number) =>
    wait(() => evaluate(expression), label, seconds);
  const done = (message: string) => {
    checks.push(message);
    console.log(`File tools passed: ${message}`);
  };
  const attach = async (marker: string) => {
    appMarker = marker;
    ui?.close();
    ui = await connect(marker);
  };
  const shot = async (name: string) => {
    const file = `${prefix}-${name}.png`;
    await vscode.commands.executeCommand("notifications.clearAll");
    await ui!.sendWorkbench("Page.bringToFront", {});
    await pause(250);
    const capture = await ui!.sendWorkbench("Page.captureScreenshot", { format: "png", fromSurface: true });
    await fs.writeFile(file, Buffer.from(capture.data as string, "base64"));
    screenshots.push(file);
  };
  const setTheme = async (theme: string) => {
    await vscode.workspace
      .getConfiguration("workbench")
      .update("colorTheme", theme, vscode.ConfigurationTarget.Global);
    await pause(350);
  };
  const editText = async (document: vscode.TextDocument, text: string) => {
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, document.positionAt(document.getText().length), text);
    assert.ok(await vscode.workspace.applyEdit(edit));
  };
  const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const change = (selector: string, value: string) =>
    evaluate(
      `(() => { const control=document.querySelector(${JSON.stringify(selector)}); control.value=${JSON.stringify(value)}; control.dispatchEvent(new Event('change',{bubbles:true})); })()`
    );
  const close = async () => {
    ui?.close();
    ui = undefined;
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  };
  const section = async (name: string, check: () => Promise<void>) => {
    try {
      await check();
    } catch (error) {
      const item: { section: string; error: string; page?: unknown } = {
        section: name,
        error: String(error),
      };
      if (ui) {
        item.page = await evaluate("document.body.innerText").catch(String);
        await shot(`${name}-failure`).catch((error: unknown) => {
          observations[`${name}ScreenshotFailure`] = String(error);
        });
      }
      failures.push(item);
      console.error(`File tools failed (${name}): ${String(error)}`);
      // Only disposable test documents are saved before moving to an independent case.
      for (const document of vscode.workspace.textDocuments)
        if (
          document.isDirty &&
          document.uri.fsPath.toLowerCase().startsWith(scratch.toLowerCase() + path.sep)
        )
          await document.save();
      await close();
    }
  };
  try {
    const decoder = JSON.parse(await fs.readFile(path.join(scratch, "decoder.json"), "utf8")) as {
      path: string;
    };
    await vscode.workspace
      .getConfiguration("px")
      .update("media.vgmstreamPath", decoder.path, vscode.ConfigurationTarget.Global);
    await vscode.extensions.getExtension("JDeffner.px-toolkit")!.activate();
    observations.activationLoadedTools = loadedTools();
    assert.deepEqual(
      observations.activationLoadedTools,
      [],
      "Optional tool host bundles are absent after activation"
    );
    done("activation loads no optional tool host bundles");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    if (process.env.PX_FILE_TOOLS_MODE === "resources") {
      const openModifier = async (value: string, expected: string) => {
        const local = (await evaluate(
          `(() => {const button=[...document.querySelectorAll('#resources .resource')].find(row=>row.querySelector('.path')?.textContent===${JSON.stringify(value)}).querySelector('button');button.scrollIntoView({block:'center'});const r=button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`
        )) as { x: number; y: number };
        const frame = (await ui!.evalWorkbench(
          "(() => {const el=[...document.querySelectorAll('iframe')].find(e=>e.getBoundingClientRect().width>300 && e.getBoundingClientRect().height>200);if(!el)throw new Error('No visible webview iframe');const r=el.getBoundingClientRect();return {x:r.left,y:r.top};})()"
        )) as { x: number; y: number };
        const point = { x: frame.x + local.x, y: frame.y + local.y };
        observations[`${value}Click`] = { local, frame, point };
        await ui!.sendWorkbench("Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...point,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await pause(100);
        await ui!.sendWorkbench("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...point,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        await wait(() => {
          observations[`${value}OpenedDocuments`] = vscode.workspace.textDocuments.map(
            (document) => document.uri.fsPath
          );
          observations[`${value}ActiveDocument`] = vscode.window.activeTextEditor?.document.uri.fsPath;
          return vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === expected.toLowerCase();
        }, `${value} source action opens actual declaration`);
      };
      await section("modifierpack", async () => {
        const pack = await vscode.workspace.openTextDocument(fixture.modifierPack);
        const openedBefore = new Set(
          vscode.workspace.textDocuments.map((document) => document.uri.toString())
        );
        await vscode.commands.executeCommand("px.openResourcePreview", pack.uri);
        await attach(
          "Boolean(document.getElementById('resources') && document.getElementById('properties'))"
        );
        loaded("resources");
        await waitUi(
          "[...document.querySelectorAll('#resources .resource')].some(row=>row.querySelector('.path')?.textContent==='fat_additive' && row.querySelector('button'))",
          "installed modifierpack symbolic source resolves",
          45
        );
        const implicit = vscode.workspace.textDocuments.filter(
          (document) => !openedBefore.has(document.uri.toString())
        );
        observations.implicitAnimationDocuments = implicit.map((document) => document.uri.fsPath);
        assert.deepEqual(
          implicit,
          [],
          "Inspecting modifier references does not implicitly open candidate documents"
        );
        await shot("modifierpack-dark");
        await openModifier("fat_additive", fixture.modifierSource);
        const editor = vscode.window.activeTextEditor!;
        assert.match(editor.document.lineAt(editor.selection.active.line).text, /fat_additive\s*=\s*\{/);
        observations.modifierSource = {
          file: editor.document.uri.fsPath,
          line: editor.selection.active.line,
        };
        await vscode.commands.executeCommand("px.openResourcePreview", pack.uri);
        await attach(
          "Boolean(document.getElementById('resources') && document.getElementById('properties'))"
        );
        await waitUi(
          "[...document.querySelectorAll('#resources .resource')].some(row=>row.querySelector('.path')?.textContent==='artifact_axe_equipped_prop' && row.querySelector('button'))",
          "installed modifierpack prop source resolves",
          45
        );
        await openModifier("artifact_axe_equipped_prop", fixture.propSource);
        const propEditor = vscode.window.activeTextEditor!;
        assert.match(
          propEditor.document.lineAt(propEditor.selection.active.line).text,
          /artifact_axe_equipped_prop\s*=\s*\{/
        );
        observations.propSource = {
          file: propEditor.document.uri.fsPath,
          line: propEditor.selection.active.line,
        };
        done(
          "installed modifierpack animation and prop references resolve to their real sources without opening scan candidates"
        );
        await close();
      });
      await section("resource-thumbnail", async () => {
        await vscode.commands.executeCommand("px.openResourcePreview", vscode.Uri.file(fixture.resource));
        await attach(
          "Boolean(document.getElementById('resources') && document.getElementById('properties'))"
        );
        await waitUi(
          "[...document.querySelectorAll('#resources img')].some(image=>!image.hidden && image.complete && image.naturalWidth>0)",
          "real DDS cache thumbnail loads with stable resource roots",
          30
        );
        observations.resourceThumbnail = await evaluate(
          "[...document.querySelectorAll('#resources img')].filter(image=>!image.hidden && image.complete && image.naturalWidth>0).map(image=>({source:image.currentSrc,width:image.naturalWidth,height:image.naturalHeight}))"
        );
        await shot("resource-thumbnail-dark");
        done("real lines DDS texture displays from the cache with stable webview resource roots");
        await close();
      });
      await section("bink", async () => {
        await vscode.commands.executeCommand("px.openMediaPreview", vscode.Uri.file(fixture.bink));
        await attach("Boolean(document.getElementById('content') && document.getElementById('details'))");
        loaded("media");
        await waitUi(
          "document.getElementById('details').textContent.includes('Frames') && document.getElementById('details').textContent.includes('Duration')",
          "Bink metadata rendered"
        );
        assert.match(
          String(await evaluate("document.getElementById('content').textContent")),
          /does not decode|does not play|external|RAD/i
        );
        assert.ok(
          await evaluate(
            "[...document.querySelectorAll('#content button')].some(button=>button.textContent==='Set Bink player' || button.textContent==='Play in RAD player')"
          )
        );
        assert.equal(
          await evaluate("document.querySelectorAll('video').length"),
          0,
          "Bink metadata does not pretend to provide browser playback"
        );
        observations.binkMetadata = await evaluate("document.getElementById('details').textContent");
        await shot("bink-dark");
        done(
          "Bink command displays real metadata and explicit external-player requirement without launching a player"
        );
        await close();
      });
      await section("shader", async () => {
        for (const key of ["shader", "shaderInclude"]) {
          const document = await vscode.workspace.openTextDocument(fixture[key]);
          await vscode.window.showTextDocument(document);
          await wait(() => document.languageId === "paradox-shader", `${key} language mode`);
          observations[`${key}Language`] = document.languageId;
        }
        done("installed shader and include sources enter Paradox Shader language mode");
      });
    } else if (process.env.PX_FILE_TOOLS_MODE === "preload") {
      await vscode.commands.executeCommand("px.openSettings", "indexing.script");
      await attach("Boolean(document.getElementById('categories') && document.getElementById('scope'))");
      await waitUi("Boolean(document.getElementById('category-4'))", "settings categories available");
      await click("#category-4");
      for (const key of [
        "indexing.script",
        "indexing.localization",
        "indexing.gui",
        "indexAssets",
        "indexing.exclude",
      ])
        assert.ok(
          await evaluate(`Boolean(document.getElementById(${JSON.stringify(`setting-${key}`)}))`),
          `${key} control exists in Files & tools`
        );
      assert.deepEqual(loadedTools(), [], "Opening settings does not load optional tools");
      for (const [theme, name] of [
        ["Default Dark Modern", "dark"],
        ["Default Light Modern", "light"],
      ]) {
        await setTheme(theme);
        await shot(`settings-files-${name}`);
      }
      done(
        "Files & tools settings expose script/localization/GUI/assets switches and folder exclusions without loading tools"
      );
      await click("#category-6");
      await waitUi(
        "Boolean(document.getElementById('setting-preload.map'))",
        "advanced preload controls available"
      );
      const tabsBefore = vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label);
      observations.preloadInteraction =
        "Clicked Advanced preload switches in Toolkit Settings. Boolean switches save automatically.";
      const expected: string[] = [];
      for (const name of ["map", "particles", "media", "resources"]) {
        const key = `preload.${name}`;
        await evaluate(`document.getElementById(${JSON.stringify(`setting-${key}`)}).click()`);
        await wait(
          () => vscode.workspace.getConfiguration("px").get(key) === true,
          `${name} preload setting saved`
        );
        expected.push(`${name}.js`);
        await wait(() => loadedTools().includes(`${name}.js`), `${name} preload host module loaded`);
        assert.deepEqual(loadedTools(), [...expected].sort(), "Only selected preload modules are loaded");
        assert.deepEqual(
          vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label),
          tabsBefore,
          "Preloading opens no tool panel"
        );
        observations[`${name}PreloadModules`] = loadedTools();
      }
      await shot("settings-advanced-light");
      done("each Advanced preload switch loads its selected host bundle without opening a tool panel");
      const exclusion = "gfx/particles/roco_candle.particle2";
      const exclusionCommand = vscode.commands.executeCommand(
        "px.indexing.exclude",
        vscode.Uri.file(fixture.particle)
      );
      await wait(
        () =>
          vscode.workspace
            .getConfiguration("px")
            .inspect<string[]>("indexing.exclude")
            ?.workspaceValue?.includes(exclusion),
        "Explorer exclusion persisted at workspace scope"
      );
      await wait(
        () => ui!.evalWorkbench("document.body.innerText.includes('Background indexing excludes')"),
        "Explorer exclusion notification shown"
      );
      await vscode.commands.executeCommand("notifications.clearAll");
      await exclusionCommand;
      const document = await vscode.workspace.openTextDocument(fixture.particle);
      await vscode.window.showTextDocument(document);
      await wait(() => document.languageId === "paradox-resource", "excluded opened file language support");
      observations.excludedOpenLanguage = document.languageId;
      done("Explorer exclusion persists and the excluded particle source still opens in its game language");
    } else {
      await section("map", async () => {
        const definition = await vscode.workspace.openTextDocument(fixture.definition);
        const definitionDisk = await fs.readFile(fixture.definition, "utf8");
        await editText(definition, "\n# packaged dirty source marker\n");
        await vscode.commands.executeCommand("vscode.openWith", definition.uri, "px.mapTable");
        await attach("Boolean(document.getElementById('map') && document.getElementById('tableKind'))");
        loaded("map");
        await waitUi("document.querySelectorAll('#rows input').length>0", "map table loaded");
        await waitUi(
          "document.getElementById('mapStatus').textContent.includes('Provinces') && !document.getElementById('mapStatus').textContent.includes('Loading')",
          "province map drawn",
          30
        );
        assert.equal(await fs.readFile(fixture.definition, "utf8"), definitionDisk);
        assert.ok(definition.isDirty);
        const selector = "#rows tr td:nth-child(6) input:not([readonly])";
        const oldName = String(await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`));
        await change(selector, `${oldName}_packaged`);
        await wait(
          () => definition.getText().includes(`${oldName}_packaged`),
          "map cell updates current document"
        );
        assert.ok(definition.getText().includes("# packaged dirty source marker"));
        await waitUi("!document.getElementById('save').disabled", "map save enabled");
        await click("#save");
        await wait(() => !definition.isDirty, "map save completed");
        assert.ok((await fs.readFile(fixture.definition, "utf8")).includes(`${oldName}_packaged`));
        done("map custom editor preserves dirty source, displays province image, edits and saves a CSV cell");
        // A detached control retains the old view revision after the document refresh.
        await evaluate(`window.fileToolsStaleInput=document.querySelector(${JSON.stringify(selector)})`);
        await editText(definition, "# newer source revision\n");
        const newer = definition.getText();
        await evaluate(
          "window.fileToolsStaleInput.value='stale-write';window.fileToolsStaleInput.dispatchEvent(new Event('change',{bubbles:true}))"
        );
        await waitUi(
          "/changed|refresh|stale/i.test(document.getElementById('status').textContent)",
          "stale map edit rejected"
        );
        assert.equal(definition.getText(), newer);
        await definition.save();
        done("map rejects stale rendered-cell revision and preserves the newer document");
        for (const [theme, name] of [
          ["Default Dark Modern", "dark"],
          ["Default Light Modern", "light"],
        ]) {
          await setTheme(theme);
          await click("#tableKind");
          await waitUi(
            "document.querySelectorAll('.px-menu [role=option]').length===2",
            "opened map table menu"
          );
          await shot(`map-${name}-menu`);
          await click("#tableKind");
        }
        assert.equal(await evaluate("document.querySelectorAll('select').length"), 0);
        await close();
        await setTheme("Default Dark Modern");
      });

      await section("particles", async () => {
        const compound = await vscode.workspace.openTextDocument(fixture.compound);
        const compoundDisk = await fs.readFile(fixture.compound, "utf8");
        await editText(compound, "\n# particle dirty marker\n");
        await vscode.commands.executeCommand("px.openParticleEditor", compound.uri);
        await attach("Boolean(document.getElementById('nodes') && document.getElementById('inspector'))");
        loaded("particles");
        await waitUi("document.querySelectorAll('#nodes .node').length>0", "compound nodes visible");
        const count = Number(await evaluate("document.querySelectorAll('#nodes .node').length"));
        await click(".node[data-id='8'] .node-title");
        await waitUi(
          "Boolean(document.querySelector('#inspector textarea[aria-label=value]'))",
          "literal property editor"
        );
        await change("#inspector textarea[aria-label=value]", "181.000000");
        await wait(() => compound.getText().includes("value=181.000000"), "particle property applied");
        assert.ok(compound.getText().includes("# particle dirty marker"));
        assert.equal(await fs.readFile(fixture.compound, "utf8"), compoundDisk);
        await click("#undo");
        await wait(() => !compound.getText().includes("value=181.000000"), "native property undo");
        await click("#redo");
        await wait(() => compound.getText().includes("value=181.000000"), "native property redo");
        await click("#add");
        await waitUi("Boolean(document.querySelector('.px-menu [role=option]'))", "particle add menu");
        await shot("particle-dark-menu");
        await evaluate(
          "[...document.querySelectorAll('.px-menu [role=option]')].find(el=>el.textContent.includes('values:Float')).click()"
        );
        await waitUi(`document.querySelectorAll('#nodes .node').length===${count + 1}`, "added node");
        const layout = await vscode.workspace.openTextDocument(fixture.layout);
        assert.ok(layout.isDirty, "adding a node updates its companion layout");
        await click("#undo");
        await waitUi(`document.querySelectorAll('#nodes .node').length===${count}`, "native add undo");
        await click("#redo");
        await waitUi(`document.querySelectorAll('#nodes .node').length===${count + 1}`, "native add redo");
        const layoutBefore = layout.getText();
        const localPoint = (await evaluate(
          "(() => {const r=document.querySelector('.node[data-id=\"8\"] .node-title').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()"
        )) as { x: number; y: number };
        const frame = (await ui!.evalWorkbench(
          "(() => {const el=[...document.querySelectorAll('iframe')].find(e=>e.getBoundingClientRect().width>300 && e.getBoundingClientRect().height>200);if(!el)throw new Error('No visible webview iframe');const r=el.getBoundingClientRect();return {x:r.left,y:r.top};})()"
        )) as { x: number; y: number };
        const point = { x: frame.x + localPoint.x, y: frame.y + localPoint.y };
        observations.dragCoordinates = { localPoint, frame, point };
        await evaluate(
          "window.fileToolsPointerEvents=[];for(const type of ['pointerdown','pointermove','pointerup'])document.addEventListener(type,event=>window.fileToolsPointerEvents.push({type: event.type, target:event.target.className,x:event.clientX,y:event.clientY,trusted:event.isTrusted}),true)"
        );
        await ui!.sendWorkbench("Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...point,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await pause(100);
        await ui!.sendWorkbench("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: point.x + 40,
          y: point.y + 30,
          button: "left",
          buttons: 1,
        });
        await pause(100);
        await ui!.sendWorkbench("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: point.x + 40,
          y: point.y + 30,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        observations.dragEvents = await evaluate("window.fileToolsPointerEvents");
        await wait(() => layout.getText() !== layoutBefore, "drag updates layout");
        const layoutAfter = layout.getText();
        await click("#undo");
        await wait(() => layout.getText() === layoutBefore, "native layout drag undo");
        await click("#redo");
        await wait(() => layout.getText() === layoutAfter, "native layout drag redo");
        await click("#save");
        await wait(() => !compound.isDirty && !layout.isDirty, "particle and companion saved");
        done(
          "compound literal/add/drag edits preserve dirty text and support native undo/redo across source and layout"
        );
        await setTheme("Default Light Modern");
        await click("#add");
        await waitUi("Boolean(document.querySelector('.px-menu [role=option]'))", "light particle add menu");
        await shot("particle-light-menu");
        await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
        await close();
        await vscode.commands.executeCommand(
          "vscode.openWith",
          vscode.Uri.file(fixture.particle),
          "px.particleEditor"
        );
        await attach("Boolean(document.getElementById('nodes') && document.getElementById('inspector'))");
        await waitUi("document.querySelectorAll('#nodes .node').length>0", "particle2 custom editor nodes");
        assert.equal(await evaluate("document.getElementById('preview').disabled"), false);
        await shot("particle2-light");
        done("particle2 custom editor loads a real effect and exposes its existing preview action");
        await close();
      });

      await section("resources", async () => {
        const resource = await vscode.workspace.openTextDocument(fixture.resource);
        const resourceDisk = await fs.readFile(fixture.resource, "utf8");
        await editText(resource, "\n# inspector dirty marker\n");
        await vscode.commands.executeCommand("px.openResourcePreview", resource.uri);
        await attach(
          "Boolean(document.getElementById('resources') && document.getElementById('properties'))"
        );
        loaded("resources");
        await waitUi("document.querySelectorAll('#properties tr').length>0", "resource declarations visible");
        await waitUi(
          "Boolean(document.querySelector('#resources img:not([hidden])'))",
          "resource texture thumbnail",
          30
        );
        assert.match(String(await evaluate("document.getElementById('status').textContent")), /unsaved/);
        assert.equal(await fs.readFile(fixture.resource, "utf8"), resourceDisk);
        await shot("resource-light");
        await click("#source");
        await wait(
          () => vscode.window.activeTextEditor?.document.uri.toString() === resource.uri.toString(),
          "resource source navigation"
        );
        await resource.save();
        done("resource inspector displays real texture, reads dirty source and reaches source link");
        await close();
      });
      await section("media", async () => {
        await vscode.commands.executeCommand("px.openResourcePreview", vscode.Uri.file(fixture.fontConfig));
        await attach(
          "Boolean(document.getElementById('resources') && document.getElementById('properties'))"
        );
        await waitUi(
          "[...document.querySelectorAll('#resources button')].some(button=>button.textContent==='Open specimen / playback')",
          "font declaration playback link"
        );
        await evaluate(
          "[...document.querySelectorAll('#resources button')].find(button=>button.textContent==='Open specimen / playback').click()"
        );
        await attach("Boolean(document.getElementById('content') && document.getElementById('details'))");
        loaded("media");
        await waitUi(
          "Boolean(document.getElementById('specimen')) && document.getElementById('status').textContent===''",
          "font specimen loaded"
        );
        assert.ok(
          await evaluate(
            "document.fonts.check('36px '+getComputedStyle(document.getElementById('specimen')).fontFamily)"
          )
        );
        await evaluate(
          "document.getElementById('specimen').value='Packaged font test';const input=document.querySelector('input[aria-label=\"Specimen size\"]');input.value='60';input.dispatchEvent(new Event('input'))"
        );
        assert.equal(await evaluate("document.getElementById('specimen').style.fontSize"), "60px");
        await shot("font-light");
        done("resource font link loads installed specimen with editable text and size controls");
        await close();
        await setTheme("Default Dark Modern");
        await vscode.commands.executeCommand(
          "vscode.openWith",
          vscode.Uri.file(fixture.bank),
          "px.mediaPreview"
        );
        await attach("Boolean(document.getElementById('content') && document.getElementById('details'))");
        await waitUi("document.querySelectorAll('#content tbody tr').length>0", "real FMOD bank samples");
        assert.ok(
          await evaluate(
            "[...document.querySelectorAll('button')].some(button=>button.textContent==='Load sample' && !button.disabled)"
          )
        );
        await evaluate(
          "[...document.querySelectorAll('button')].find(button=>button.textContent==='Load sample').click()"
        );
        await waitUi(
          "Boolean(document.querySelector('audio')?.src) && /ready/.test(document.getElementById('status').textContent)",
          "real sample decoded",
          60
        );
        await waitUi(
          "document.querySelector('audio').readyState>=1 && document.querySelector('audio').duration>0",
          "decoded sample playable",
          15
        );
        observations.audio = await evaluate(
          "({duration:document.querySelector('audio').duration,readyState:document.querySelector('audio').readyState})"
        );
        await shot("bank-dark");
        done("bank custom editor lists actual samples and external decoder produces browser-playable audio");
        await close();
        await vscode.commands.executeCommand(
          "vscode.openWith",
          vscode.Uri.file(fixture.badBank),
          "px.mediaPreview"
        );
        await attach("Boolean(document.getElementById('content') && document.getElementById('details'))");
        await waitUi(
          "/truncated|invalid|small|header|exceeds|missing|does not match/i.test(document.getElementById('status').textContent)",
          "malformed bank failure"
        );
        assert.equal(await evaluate("document.querySelectorAll('#content tbody tr').length"), 0);
        observations.bankFailure = await evaluate("document.getElementById('status').textContent");
        done("truncated bank reports a failure without fabricated samples");
      });
    }
    if (failures.length)
      failure = new Error(failures.map((item) => `${item.section}: ${item.error}`).join("; "));
  } catch (error) {
    failure = error;
    if (ui) {
      observations.lastPage = await evaluate("document.body.innerText").catch(String);
      await shot("failure").catch((error: unknown) => {
        observations.screenshotFailure = String(error);
      });
    }
  } finally {
    ui?.close();
    const originals = JSON.parse(await fs.readFile(path.join(scratch, "originals.json"), "utf8")) as {
      file: string;
      sha256: string;
    }[];
    const unchanged = [];
    for (const item of originals) {
      unchanged.push({
        file: item.file,
        unchanged:
          createHash("sha256")
            .update(await fs.readFile(item.file))
            .digest("hex") === item.sha256,
      });
    }
    if (unchanged.some((item) => !item.unchanged)) failure ??= new Error("A game source was changed.");
    await fs.writeFile(
      receipt,
      JSON.stringify(
        {
          passed: !failure,
          vscode: vscode.version,
          vsixSha256: process.env.PX_FILE_TOOLS_VSIX_HASH,
          mode: process.env.PX_FILE_TOOLS_MODE ?? "editors",
          checks,
          screenshots,
          observations,
          failures,
          originals: unchanged,
          ...(failure ? { error: String(failure) } : {}),
        },
        null,
        2
      )
    );
  }
  if (failure) throw failure;
}
