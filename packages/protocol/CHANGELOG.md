# @px-lsp/protocol changelog

The protocol has its own version, separate from the extension: it starts at
0.1.0 for its first npm release and only gets a bump when the wire contract or
the shared helpers change. Before the split it moved inside the extension's
version (up to 0.3.2); that history is in the extension changelog
(`packages/vscode/CHANGELOG.md`).

## 0.2.10

Ships with the Toolkit 0.6.2 prerelease.

- Add optional `kind` to `MeshPreviewParams` so clients can disambiguate same-name `pdxmesh` and `entity` definitions inside one `.asset` file.

## 0.2.9

Ships with the Toolkit 0.6.1 prerelease.

- Add optional background `indexGroups` and root-relative `indexExclude` settings, shared indexing-policy helpers, and `paradox/status` coverage fields. Limited coverage preserves open-document support and reports partial workspace searches; workspace rename and missing-reference checks require full coverage. Add personal external-media tool paths.
- Add `paradox/meshPreview` and `paradox/meshUsages` with typed geometry, skeletal clips, model selection, resource origins, source locations and preview warnings. Add the `particlePreview` subpath with bounded deterministic graph sampling, and advertise the optional `px.openMeshPreview` client command for asset hover links.

## 0.2.8

First published with the 0.5.5 preview and included in Toolkit 0.6.0. This section includes the unpublished 0.2.7 draft; the protocol keeps its independent version.

- Add optional game reference context to `paradox/exampleWiki` and `paradox/exampleWikiEntry`. Identify the reference game in catalogue results and allow refresh without changing workspace settings. Existing requests retain their workspace behavior.
- Add optional `EventDetail.sourceHash` for the decoded text behind event coordinates. Older servers remain supported through client source checks.
- Add version-1 portable project rules and per-game personal-path storage, including private patch bindings keyed by portable project and source IDs. Resolve artifacts independently, reject unsafe paths and escaped links, preserve unknown settings and watch `project.json`. Keep whole-directory helpers as deprecated compatibility exports.
- Add the shared localization policy: validated author defaults, deterministic destination suggestions, generated-file detection and edits that preserve headers, comments, line endings and entry versions. Expose header validation and prepared destination selection so batch writers parse each document once.
- Add `@px-lsp/protocol/migration` types for exact-build contributions, compatibility notes, routes and per-entry completion. Version-2 sessions retain routes, reference builds, answers and manual notes. SDK 2 supports selective capture, frozen discovery and optional question groups while retaining SDK 1 contributions. This adds no LSP methods or client capabilities; outside-author SDK testing remains future work.
- Add optional `DynastyCharacter.deathReason` for the first dated death block, and clarify that names can be localization keys.
- Keep the versioned `pxtk` JSON result contract in `agentTools` for the separate `paradox-toolkit-cli` project. Include preparation operations, preview tokens, exact reference sites and focused validation coverage. Share Steam discovery, Tiger configuration, dependency blocks and bounded process handling.
- Add opt-in strict Tiger report parsing. Preserve the tolerant default; process integrations reject incomplete reports instead of reporting a false pass.
- Deduplicate directory aliases while retaining configured linked roots and cycle guards. Add `iterFilesInRoots` so consumers can prioritize semantic folders over a containing fallback root. Report unavailable symlink test cases as skipped with a reason.

## 0.2.6

Ships with the toolkit's 0.5.0 release.

- Add optional `EventDetailParams.file` to `paradox/eventDetail`. Accept an absolute path or file URI to select an exact event source. If that file does not contain the event, return `null` instead of falling back to a same-name event elsewhere.
- Add optional `DefinitionFormParams.file` to `paradox/definitionForm`. Select the source for `name`; if it does not match, leave `current` absent. The selector works alongside the existing `modRoot` filter.
- Add optional `LookupLocParams.language` to `paradox/lookupLoc`. Look up that exact language, including unsaved text, without changing the configured completion language or substituting a different translation.
- Keep all additions optional. Clients that omit them retain name-based definition lookup and the configured localization language; no new client capability is required for these selectors. The server's versioned rename behavior uses the existing standard LSP capability, with details in the server changelog and protocol guide.

## 0.2.5

Ships with the toolkit's 0.4.4 release.

- Add optional dataTypesSource to status and refreshed status to reloadDocs results for clients that show dump provenance.

- Add `texturePreviewBackground` and shared background helpers for DDS editors and texture hovers, with checkerboard as the default.

- Define the `pxLsp` section for standard LSP configuration updates and document settings precedence, workspace root fallback, and schema/playset reload notifications. Keep `paradox/configChanged` as a full settings replacement for existing clients.

## 0.2.4

Ships with the toolkit's 0.4.3 release.

- Add `paradox/snippetCatalogue` for uncapped exports of engine templates, definition skeletons and effective scripted calls, including every variant and its preview.

- Add optional `ParadoxSettings.completionMode` (`minimal`, `examples`, `names`), applied on initialization and configuration changes; the default is `minimal`.

## 0.2.3

Ships with the toolkit's 0.4.2 release.

- Add optional `ParadoxSettings.indexAssets` (default `true`) to control graphics `.asset` definition and reference indexing, including live changes through `paradox/configChanged`.

## 0.2.2

Ships with the toolkit's 0.4.1 release.

- `kinds.ts` names `local_constant` (the `@name = value` file constants'
  hover badge: `symbol-constant`, grey). Never indexed, so no completion or
  tree consumer sees it.

## 0.2.1

Ships with the toolkit's 0.4.0 release.

- `CalendarSetting.months` is `string[]`: the engine's twelve month names in
  order. `sanitizeCalendar` still reads the older `{ name, days }` objects and
  drops the day count, and rejects a list that is not twelve long.
  `isValidScriptDate(y, m, d)` lost its calendar parameter: the bounds are the
  engine's (`ENGINE_MONTH_DAYS`), and `monthsOf` is `monthNames`.

- `protocol`: `paradox/locText` (`LocTextParams`, `LocTextResult`,
  `LocTextValue`) — a localization value rendered to plain text, with `raw`,
  `text` and `resolved` per key; a key the loc index cannot find is absent.
- `protocol`: `paradox/snippets` (`SnippetsParams`, `SnippetsResult`);
  `lines` on `ModifierFormatsParams` / `ModifierFormatsResult` (loc keys
  answered as the same word-or-texticon parts a prefix is).
- `protocol`: `source` on `OverviewDef`, `conditions` on `DefinitionForm`,
  `DEFINITION_FORM_MAX_EXAMPLE`; `dna` and `skills` on `DynastyCharacter`,
  `DYNASTY_SKILLS`.
- `protocol`: `paradox/modifierFormats` (`ModifierFormatsParams`,
  `ModifierFormatsResult`, `ModifierFormat`, `FormatPart`); `example` on
  `DefinitionFormKey`, `label` on `EventVocabularyItem` and `OverviewDef`.
- `protocol`: `paradox/definitionForm` and `paradox/definitionEdit`, the wire
  pair the visual content creators are built on. The form carries two optional
  fields: `group` on an option item (the family a definition belongs to when
  one folder holds several) and `sampled` on a form key (the values the game's
  own definitions write for a key no index can answer), capped by the new
  `DEFINITION_FORM_MAX_SAMPLED`. Both are additive; a client that ignores them
  behaves as before. Documented in docs/PROTOCOL.md; `paradox/guiSourceEdit` is
  unchanged.
- `paradox/dynastyTree`: `DynastyTreeParams` -> `DynastyTreeResult`, with
  `DynastySummary`, `DynastyHouse` and `DynastyCharacter`. Documented in
  `docs/PROTOCOL.md`.

- `calendarFile`: `readCalendarFile` / `writeCalendarFile` / `isCalendarFile`
  / `calendarFilePath` for the per-mod display calendar at
  `<mod>/.px-toolkit/calendar.json` (the JSON form of `CalendarSetting`,
  sanitized on read; an unusable file is told apart from a missing one).
- `configDir`: `resolveConfigDir` / `migrateConfigDir` locate a mod's
  `.px-toolkit/` folder, falling back to (and renaming) the pre-0.4.0 per-game
  name. `readWorkshopMeta` / `upsertWorkshopMeta` now take that folder path
  instead of a root plus a dir name.
- `EventGraphParams.connectedOnly` (default true): definitions with no edge
  are left out of `paradox/eventGraph` before their cards are read; `root`
  always stays. Send `false` for the whole namespace.

## 0.2.0

Ships with the toolkit's 0.3.5 pre-release, ahead of 0.4.0.

### Added

- `paradox/exampleWiki` and `paradox/exampleWikiEntry` requests: the search
  index and the per-entry detail behind the extension's Examples Wiki panel
  (name, kind, short doc and vanilla usage count per row; full doc, scopes,
  usage block, literals, producers, members and example sites per entry).

- Examples Wiki wire additions, all optional and additive: `ExampleWikiKind`
  gains the seven variable/list kinds (`exampleWikiVariableKinds`) and the
  two vocabulary kinds `keyword`/`scope_word`
  (`exampleWikiVocabularyKinds`); scope-producing token details gain
  `fromScope` (triggers/effects/targets declared usable from that scope);
  `ExampleWikiSite` gains `context`/`contextStart`/`label` for inline
  snippets; `ExampleWikiDetail` gains `valueType`/`containers`/
  `containersTotal`; `clientCommands.showExamplesWiki` names the command a
  capable client runs to open the wiki at an article (hover deep links gate
  on it).

- `kinds.ts`: each kind style carries a `symbolKind` (the LSP `SymbolKind`
  name drawing the same picture, or null when none does), so document and
  workspace symbols resolve through the one kind map instead of a second
  hand-kept table. The four list kinds also split into four pictures:
  `list` = array, `variable_list` = enum member, `local_variable_list` =
  plain list, `global_variable_list` = globe (completion rows keep the one
  blue enum-member kind; the widget has no free blue kinds).

- `upsertDescriptorBlock` in `descriptorMod`: replace or append a top-level
  `key={...}` block (tags editing in the Workshop panel), preserving the
  file's EOL style and everything around the block.

- `workshopMeta.ts`: reader/writer for the mod's local Workshop record
  (`<configDir>/workshop.json`: published id, description, per-language
  translations; merge-preserving round trips), plus the Steam API language
  table (`STEAM_LANGUAGES`) and the Paradox-loc-to-Steam language mapping
  (`steamLanguageForLoc`). The store behind the extension's Workshop panel
  and translation uploads.

- `descriptorMod.ts`: `readDescriptorBlock(text, key)` (the quoted strings of
  any top-level `key={ … }` block; `readDescriptorDependencies` now uses it)
  and `upsertDescriptorValue(text, key, value)` (replace or append a scalar
  entry, preserving BOM and line endings). Both for the extension's Steam
  Workshop publishing, which writes `remote_file_id` back after first publish.

- `kinds.ts`: one map from a concept (`trigger`, `saved_scope`, `data_type`, a
  GUI widget type) to its codicon and its `CompletionItemKind` name. Shared by
  the server's hover and completion and by the VS Code client's tree views, so
  the three surfaces cannot drift apart. The badge colour is derived, not
  chosen: it is the `symbolIcon.*Foreground` token of the completion kind, the
  token VS Code paints the completion row with, so the two surfaces agree by
  construction. Carries the two
  facts that make the table easy to re-break: codicon aliases collapse to one
  picture, and only `CompletionItemKind` reaches the suggest widget.
- `ParadoxClientCapabilities.hoverIcons`: the client renders `$(codicon)` in
  hover markdown. Default false.
- `ParadoxSettings.hoverDetail`: `compact` | `standard` | `full`.
- New `calendar.ts` helper module (era mapping for custom-calendar mods:
  script date -> display form and back) and an optional
  `ParadoxSettings.calendar` field carrying the `px.calendar` setting.
- New `calendarLoc.ts` helper module: generates the game-side localization
  for a calendar (era-math datafunction keys plus date-format and month-name
  overrides), with the per-game key names supplied by the caller.

## 0.1.1

- `ParadoxClientCapabilities.fileLinks` (optional, default false): the
  client's hover renderer navigates `file:` links, so provenance lines may be
  markdown links instead of plain labels. Backward compatible: absent means
  off, which is the pre-0.1.1 behavior for object-declaring clients.
- The deprecated `clientCommands: true` alias is documented to also imply
  `fileLinks: true` (and snippet support, which is standard LSP, not part of
  this object).

## 0.1.0

First npm release. The wire contract (custom `paradox/*` requests and
notifications, settings types) and the shared helpers, compiled to CommonJS
with type declarations.
