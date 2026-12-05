import type { Connection } from "vscode-languageserver/node";
import {
  definitionEditRequest,
  definitionFormRequest,
  dynastyTreeRequest,
  eventBannerRequest,
  eventDetailRequest,
  eventGraphRequest,
  eventValueOptionsRequest,
  eventVocabularyRequest,
  locCoverageRequest,
  modifierFormatsRequest,
  modOverviewRequest,
  overridesRequest,
  type DefinitionEditParams,
  type DefinitionFormParams,
  type DynastyTreeParams,
  type EventBannerParams,
  type EventDetailParams,
  type EventGraphParams,
  type EventValueOptionsParams,
  type EventVocabularyParams,
  type ModifierFormatsParams,
  type ModScopedParams,
  type ParadoxSettings,
} from "@px-lsp/protocol/protocol";
import type { ServerData } from "../serverData";
import { activeProfile } from "../games/active";
import { computeDefinitionEdits } from "../creators/definitionEdit";
import { computeDefinitionForm } from "../creators/definitionForm";
import { computeModifierFormats } from "../creators/modifierFormats";
import { computeDynastyTree } from "../overview/dynastyTree";
import { computeEventBanner } from "../overview/eventBanner";
import { computeEventDetail } from "../overview/eventDetail";
import { computeEventGraph } from "../overview/eventGraph";
import { computeEventVocabulary, computeValueOptions } from "../overview/eventVocabulary";
import type { LocalizationCoverage } from "../overview/locCoverageCache";
import { computeModOverview } from "../overview/modOverview";
import { computeOverrides } from "../overview/overrides";
import type { SchemaData } from "../schema/loader";

export interface OverviewHandlerContext {
  data: ServerData;
  getSettings(): ParadoxSettings;
  getSchema(): SchemaData;
  workspaceModRoots(): string[];
  focusFilter(modRoot?: string | null): ((file: string) => boolean) | undefined;
  localizationCoverage: LocalizationCoverage;
  flushModFileChanges(): void;
  perf(message: string): void;
}

export function registerOverviewHandlers(connection: Connection, ctx: OverviewHandlerContext): void {
  connection.onRequest(modOverviewRequest, (params: ModScopedParams | null) =>
    computeModOverview(ctx.data, ctx.focusFilter(params?.modRoot))
  );

  connection.onRequest(locCoverageRequest, async (params: ModScopedParams | null) => {
    ctx.flushModFileChanges();
    const started = performance.now();
    // Coverage is inherently per-mod: default to the first workspace mod when
    // the client sends no focus (older clients, tests).
    const settings = ctx.getSettings();
    const root = params?.modRoot ?? settings.modPath ?? ctx.workspaceModRoots()[0] ?? null;
    try {
      return await ctx.localizationCoverage.get(
        root,
        settings.locLanguage,
        ctx.getSchema().entries,
        ctx.focusFilter(root)
      );
    } finally {
      ctx.perf(`locCoverage ${(performance.now() - started).toFixed(1)}ms`);
    }
  });

  connection.onRequest(overridesRequest, (params: ModScopedParams | null) =>
    computeOverrides(ctx.data, ctx.getSettings().gamePath, ctx.focusFilter(params?.modRoot))
  );

  connection.onRequest(eventGraphRequest, (params: EventGraphParams) =>
    computeEventGraph(ctx.data, params ?? {}, ctx.focusFilter(params?.modRoot))
  );

  // The dynasty picker list, or one dynasty's houses and members. The whole
  // character corpus is read once per index revision (see overview/dynastyTree.ts);
  // a profile without a `dynasty` schema kind answers supported: false.
  connection.onRequest(dynastyTreeRequest, (params: DynastyTreeParams | null) =>
    computeDynastyTree(ctx.data, params ?? {}, ctx.focusFilter(params?.modRoot))
  );

  // What an event editor may offer: the profile's structure table, the schema's
  // reference fields resolved through the index, and the script_docs tokens.
  // Never a hand-written name list.
  connection.onRequest(eventVocabularyRequest, (params: EventVocabularyParams | null) =>
    computeEventVocabulary(ctx.data, ctx.getSchema(), ctx.focusFilter(params?.modRoot))
  );

  // The value set one VALUE belongs to, for the graph inspector's nested rows:
  // resolve the value through the index, answer every definition of its kind.
  connection.onRequest(eventValueOptionsRequest, (params: EventValueOptionsParams | null) =>
    computeValueOptions(ctx.data, params?.value ?? "", ctx.focusFilter(params?.modRoot))
  );

  // The theme's illustration, through the game's own event_themes ->
  // event_backgrounds hops. Answering "nothing resolved" is a real answer.
  connection.onRequest(eventBannerRequest, (params: EventBannerParams) =>
    computeEventBanner(ctx.data, params?.theme ?? "")
  );

  // What a visual creator may offer for one definition kind: the schema entry,
  // the harvested structure keys, the index (options and the mod's own
  // definitions) and the modifier tokens. Never a hand-written field list.
  connection.onRequest(definitionFormRequest, (params: DefinitionFormParams | null) =>
    computeDefinitionForm(ctx.data, ctx.getSchema(), params ?? { kind: "" }, ctx.focusFilter(params?.modRoot))
  );

  // The script sibling of guiSourceEdit: the creators' writes as offsets into the
  // text the host handed over, applied there as one WorkspaceEdit.
  connection.onRequest(definitionEditRequest, (params: DefinitionEditParams | null) =>
    computeDefinitionEdits(params)
  );

  // How the game itself prints a modifier: the profile's format folder, the loc
  // index and the game's own texticon blocks. A profile that names no formats
  // source answers null instead of a made-up label.
  connection.onRequest(modifierFormatsRequest, (params: ModifierFormatsParams | null) =>
    computeModifierFormats(
      ctx.data,
      activeProfile().modifierFormats,
      ctx.getSettings().gamePath,
      params?.lines
    )
  );

  connection.onRequest(eventDetailRequest, (params: EventDetailParams) =>
    params?.id ? computeEventDetail(ctx.data, ctx.getSchema(), params.id, params.file) : null
  );
}
