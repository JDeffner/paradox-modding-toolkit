import * as fs from "fs";
import type { Connection } from "vscode-languageserver/node";
import {
  GUI_PREVIEW_MAX,
  guiDependenciesRequest,
  guiLayoutRequest,
  guiPreviewRequest,
  guiSaveValuesRequest,
  guiSourceEditRequest,
  guiTreeRequest,
  guiVocabularyRequest,
  guiWidgetEditRequest,
  guiWidgetInfoRequest,
  type GuiDependenciesParams,
  type GuiLayoutParams,
  type GuiPreviewParams,
  type GuiPreviewResult,
  type GuiSaveValuesParams,
  type GuiSaveValuesResult,
  type GuiSourceEditParams,
  type GuiTreeParams,
  type GuiVocabularyParams,
  type GuiWidgetEditParams,
  type GuiWidgetInfoParams,
  type ParadoxSettings,
} from "@px-lsp/protocol/protocol";
import type { ServerData } from "../serverData";
import { buildGuiTree } from "../features/guiTree";
import { activeProfile } from "../games/active";
import { computeGuiDependencies } from "../gui/guiDependencies";
import {
  computeGuiLayoutResult,
  getGuiDefs,
  profileMeasurer,
  VIEWPORT,
  type getGuiScriptLinks,
} from "../gui/layoutService";
import { previewEntries } from "../gui/previewService";
import { readSaveValues } from "../gui/saveValues";
import { computeGuiSourceEdit, computeGuiSourceEdits } from "../gui/sourceEditService";
import { resolveGuiText, type ResolvedText } from "../gui/textResolve";
import { computeGuiVocabulary } from "../gui/vocabulary";
import { computeGuiWidgetEdit } from "../gui/widgetEdit";
import { computeGuiWidgetInfo } from "../gui/widgetInfo";
import type { SchemaData } from "../schema/loader";

export interface GuiHandlerContext {
  data: ServerData;
  getSettings(): ParadoxSettings;
  getSchema(): SchemaData;
  engineRoots(): string[];
  locValue(key: string): string | undefined;
  guiLinks(): ReturnType<typeof getGuiScriptLinks>;
}

export function registerGuiHandlers(connection: Connection, ctx: GuiHandlerContext): void {
  const guiTextResolver = (params: GuiLayoutParams): ((raw: string) => ResolvedText) | undefined => {
    if (params.loc === "raw") return undefined;
    return (raw) => resolveGuiText(raw, { loc: ctx.locValue, previewValues: params.previewValues });
  };

  /** The type chain a size guard resolves through is the same store the preview lays out with. */
  const guiDefsForEdits = () => {
    const settings = ctx.getSettings();
    return getGuiDefs(settings.gamePath, settings.modPath, settings.parentPaths, ctx.engineRoots());
  };

  /** Texture paths resolve the way the game loads assets: mod over parents over game. */
  const textureRoots = () => {
    const settings = ctx.getSettings();
    return {
      gamePath: settings.gamePath,
      modPath: settings.modPath,
      parentPaths: settings.parentPaths,
      engineRoots: ctx.engineRoots(),
    };
  };

  connection.onRequest(guiTreeRequest, (params: GuiTreeParams) => buildGuiTree(params.text ?? ""));

  connection.onRequest(guiLayoutRequest, (params: GuiLayoutParams) => {
    const settings = ctx.getSettings();
    return computeGuiLayoutResult(
      params.text ?? "",
      settings.gamePath,
      settings.modPath,
      settings.parentPaths,
      ctx.engineRoots(),
      params.visibility,
      guiTextResolver(params)
    );
  });

  // One op or a batch, never both: a request carrying the two shapes cannot say
  // which one the caller meant, and guessing would write the wrong set.
  connection.onRequest(guiSourceEditRequest, (params: GuiSourceEditParams) => {
    const text = params.text ?? "";
    const defs = guiDefsForEdits();
    if (params.ops) return params.op ? null : computeGuiSourceEdits(text, params.ops, defs);
    return computeGuiSourceEdit(text, params.op, defs);
  });

  // The inspector reads through the same store the preview lays out with, so a
  // row it shows is a value the canvas used.
  connection.onRequest(guiWidgetInfoRequest, (params: GuiWidgetInfoParams) =>
    computeGuiWidgetInfo(params.text ?? "", params.line, guiDefsForEdits(), {
      placement: params.placement === true,
      roots: textureRoots(),
      viewport: VIEWPORT,
    })
  );

  // What a designer palette may offer: the bundled harvest for the active game
  // plus this document's own declarations. Never a hand-written name list.
  connection.onRequest(guiVocabularyRequest, (params: GuiVocabularyParams) =>
    computeGuiVocabulary(params.text ?? "", activeProfile().guiSchema)
  );

  // Library tiles: one instance per entry, same store and measurer as the canvas.
  connection.onRequest(guiPreviewRequest, (params: GuiPreviewParams): GuiPreviewResult => ({
    previews: previewEntries(
      params.text ?? "",
      (params.entries ?? []).slice(0, GUI_PREVIEW_MAX),
      guiDefsForEdits(),
      profileMeasurer()
    ),
  }));

  // Real values for the designer's `[...]` chips, read out of a save game.
  // Cached per file and mtime: a re-layout asks again and pays nothing, while a
  // save written since the last read is picked up on its own.
  let saveValues: { key: string; result: GuiSaveValuesResult } | null = null;
  connection.onRequest(
    guiSaveValuesRequest,
    async (params: GuiSaveValuesParams): Promise<GuiSaveValuesResult> => {
      const file = params?.path ?? "";
      let key = file;
      try {
        key = `${file}:${fs.statSync(file).mtimeMs}`;
      } catch {
        // Unreadable: the read below reports why, and every attempt asks again.
      }
      if (saveValues?.key === key) return saveValues.result;
      const profile = activeProfile();
      const result = await readSaveValues(file, {
        gameId: profile.id,
        schema: profile.saveSchema,
        loc: ctx.locValue,
      });
      saveValues = { key, result };
      return result;
    }
  );

  // The GUI half of the dependency explorer. Same document text the canvas is
  // showing, so a selection answers about what the editor has, not what disk has.
  connection.onRequest(guiDependenciesRequest, (params: GuiDependenciesParams) =>
    computeGuiDependencies(ctx.data, ctx.getSchema(), params.text ?? "", params.line, ctx.guiLinks())
  );

  // Deprecated: the narrow position/size shape, over the same core.
  connection.onRequest(guiWidgetEditRequest, (params: GuiWidgetEditParams) =>
    computeGuiWidgetEdit(params.text ?? "", params.line, params.property, params.values, guiDefsForEdits())
  );
}
