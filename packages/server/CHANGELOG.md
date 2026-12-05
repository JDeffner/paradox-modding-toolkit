# @px-lsp/server changelog

The server has its own version, separate from the extension: it starts at
0.1.0 for its first npm release and only gets a bump when the server itself
changes. Before the split it moved inside the extension's version (up to
0.3.2); that history is in the extension changelog
(`packages/vscode/CHANGELOG.md`).

## 0.3.11

Ships with the Toolkit 0.6.2 prerelease.

- Allow `paradox-loc` declarations to initiate safe rename (`textDocument/prepareRename` and `textDocument/rename`), and remove transient definitions when closing non-active-language localization files.
- Evaluate local CommonJS migration artifacts directly from their trust-hashed captured bytes instead of reopening from disk.
- Fix PascalCase `InputPins`/`OutputPins` rename propagation and reject cyclic links in the particle graph editor.
- Pre-filter active animation tracks per channel to avoid quadratic sparse-clip stalls, bound `.asset`/`.particle2` disk reads before allocation, disambiguate same-name `pdxmesh`/`entity` preview selections by `kind`, and align `paradox/meshUsages` coverage warnings with `indexingPolicy`.
- Remove the script parser's dependency on the global game registry and extract modular mesh, GUI and overview request handlers from `server.ts`.

## 0.3.10

Ships with the Toolkit 0.6.1 prerelease.

- Apply background parsing groups and exclusions to all roots, watchers, caches and lazy references. Keep current open documents available, remove excluded-file coverage on close, and disable missing-reference diagnostics and workspace rename while coverage is limited.
- Add on-demand CK3 resource configuration and separate mixed shader/HLSL language modes, with path completion/navigation, outlines and folding. Retain modifier-pack trigger features and animation-definition links; shader text receives no Jomini diagnostics or script formatting. Keep unverified game profiles explicit.
- Add bounded PDX mesh and animation decoding, modern particle graph parsing, and read-only CK3 preview and usage requests. Resolve materials, imported animation sets, owners and resources from current source text and content roots, with an independent vanilla baseline. Unsupported clips and particle nodes report their limits without inventing output. Victoria 3 and EU5 return an explicit unsupported result until their workflows are verified.

## 0.3.9

Ships with Toolkit 0.6.0.

- Refresh CK3 language data for 1.21.0 Florin. Index trade, district and road definitions, resolve their script references, and expand the new trade and district modifier templates. Local script documentation takes priority over the Florin snapshot. Wiki entries enrich the active snapshot without restoring removed names. The packaged data-type dump supplies the baseline for GUI and localization functions.
- Use the installed game's building localization keys for definition labels and missing-key checks. Respect return types in local data-type dumps, including unregistered returns.

## 0.3.8

First published with Toolkit 0.5.5, the preview of 0.6.0. This section includes the unpublished 0.3.7 draft; the server keeps its independent version.

### Game knowledge and editor features

- Refresh bundled CK3 `script_docs` and `DumpDataTypes` from Crozier 1.20.0.2, generated with no mods enabled. Read standalone faiths, rites, tenets, laws and law groups alongside legacy nested definitions, with consistent extraction, navigation, typed references and semantic colors.
- Classify symbols by field and call context. Distinguish declarations, runtime names, definition references and scope chains; use standard LSP token types with optional role modifiers for script, GUI and localization expressions.
- Share datafunction expression context across semantic colors, completion, hover and signature help, including multiline GUI bindings. Correct weighted field colors and normalize declaration roles consistently.
- Read another game's Examples Wiki through an explicit reference context without changing the active profile or workspace indexes. Reuse its documentation and usage loaders, identify the reference game and keep workspace variables out of foreign-game results.
- Expose the installed launch-options documentation path in game metadata. CK3 supplies `_commandline_options.info`; other profiles declare no verified source. Expose harvested Workshop tag groups, including CK3 compatibility versions.
- Include an optional event source fingerprint so clients can reject stale coordinate-based writes. Keep the helper available to browser consumers.
- Invalidate saved-scope, variable-type and call-site inference when its model, index or root-scope context changes. Reuse syntax parses and refresh annotations for unchanged documents.
- Index older nested CK3 faiths and laws with their parent and current unsaved definitions. Keep rename unavailable where indirect reference coverage is incomplete. Wait for index completion in release asset checks.

### Localization and storage

- Use mod localization conventions and portable author defaults for missing-key edits. Respect document-version, file-creation and disabled-action capabilities, preserve current buffers, reject new-file collisions and explain ambiguous or invalid destinations.
- Reuse one localization snapshot across all missing keys in a request. Read diagnostic ignore rules from each editable mod's `project.json`, reload changed declarations and report invalid rules before using client defaults.
- Resolve schema, playset, calendar and localization artifacts independently across current and same-game legacy storage.
- Scan directory aliases once while preserving configured links and schema-bearing paths. Use the same path choice for definitions and references.

### DDS and character data

- Read declared DDS mip counts independently of pixel decoding and allocation limits. Expose each level's dimensions, offsets and byte lengths, and decode selected stored levels.
- Encode full or explicit partial mip chains with independent RGBA filtering. Reject invalid dimensions and block-compressed base sizes the consumer cannot load, and preserve distinct colors with equal luminance in BC1/BC3 output.
- Return the optional death reason from character history in `paradox/dynastyTree`, preserving raw names and localization keys.

### Experimental migration and patch engines

- Provide compiled migration SDK, engine, route planner and fixture-testing exports. Keep the SDK a work in progress pending testing by outside authors. Add folder recipe and fixture-builder examples with finding IDs, source paths and failed checks in author errors.
- Group contributions per exact-build transition, order dependencies and report alternative or missing routes. Load data-only JSON notes separately from trusted JavaScript recipes and prepare exact, hashed per-step plans.
- Extend SDK 2 with bounded listing and header capture, exact discovery, file sizes, selective capture and continuation batches. Retain SDK 1 contributions and freeze selected inputs for review, apply and recovery.
- Include CK3 1.19.0.6 to 1.20.0.2 and 1.20.0.3 faith/rite and portrait/clothing-mask recipes, with explicit choices, consumer evidence and unsupported-case blockers. Victoria 3 and EU5 have no built-in recipes.
- Derive missing female religious-head localization from an unambiguous captured target mapping, preserving explicit values. Capture source-vanilla icons required by custom tenets and remove obsolete core-tenet groups only after validating their members and settings.
- Recheck destination bytes, paths and editor state after staging. Preserve intervening edits during Apply and Restore and never replace a file that appeared after preview. Explain when recovery requires an unchanged generated file to be closed before removal.
- Support cancellation during capture and freshness checks while retaining selected-file path guards. Do not cancel a journaled write transaction halfway through recovery.
- Run filesystem surveys in bounded parallel batches with at most 16 metadata operations, retaining all fresh-input, link and path checks. On one retained real mask fixture, Node API Scan improved from 80.9 to 28.0 seconds and Prepare from 84.2 to 53.0 seconds; captured data, plans and output stayed identical. These timings exclude editor bookkeeping.
- Add a profile-gated compatibility patch engine with ordered shadowing, definition contributions, saved decisions and complete-file preservation. CK3 supports a bounded semantic set; unsupported loading rules require manual work. Share frozen-file apply and recovery with read-only source roots.
- Expose Compatch identity support through profiles: CK3 supports event and localization matching; Victoria 3 and EU5 use file comparisons. Mod-to-mod runtime acceptance remains deferred for this preview.

The bounded faith and mask workflow has user-confirmed acceptance in the Lantern CK3 1.20.0.3 fixture. Clothing-gene integration was separate manual work; arbitrary whole-mod and save conversion are not established.

### Shared consumers

- Retain profile scaffold rendering, the game metadata registry and shared Tiger handling for the separate `paradox-toolkit-cli` project. The external CLI bundles the server and uses existing stdio requests; these helpers add no LSP method.

## 0.3.6

Ships with the toolkit's 0.5.0 release.

- Refresh missing-event and required-localization diagnostics in other open mod scripts after unsaved edits, discarded edits, file creation or deletion, and namespace changes.

### Symbol resolution and live documents

- Apply source priority within each definition kind. A localization key no longer hides a same-name trait, and a scripted GUI does not stand in for a scripted trigger. Preserve all same-kind override sites for navigation.
- Use grammar and schema reference types consistently in definition lookup, references, hover, signature help, semantic tokens, event lookup and dependencies. Keep unknown or ambiguous contexts from silently choosing an unrelated kind.
- Preserve trigger/effect context inside scripted definitions and weighted random-list bodies. Return no unrelated candidates when a typed reference field has no definitions.
- Index open script buffers from `textDocument/didChange`, including their references. On `didClose`, restore disk content or remove unsaved-only definitions. File watcher updates retain the current open buffer and invalidate cached dependency references.

### Rename contract

- Rename one symbol kind at a time and validate current declaration sites and reference text before returning edits. Reject ambiguous types, stale or unreadable text, read-only sources and target names already used by the same kind.
- Return versioned `TextDocumentEdit` entries when the client declares `workspace.workspaceEdit.documentChanges`. Use the open document's version and `null` for closed files. Without this capability, require open sources to match disk and return plain `WorkspaceEdit.changes`.
- Keep graphics and GUI kinds with incomplete reference coverage unavailable for rename. Reject declarations with multiple occurrences of the name on one line until the declaration is split across lines.

### Completion and source selectors

- Propose event localization keys from the current document's event ID and option order, including incomplete or unsaved text. Use verified CK3 and Victoria 3 profile conventions, including Victoria 3 flavor text, and avoid names assigned to another option. EU5 has no assumed new-key convention.
- Label proposed keys as new, preserve existing keys' definition metadata and insert only the reference. Do not create localization files, add definitions to the index or require client commands.
- Accept an optional absolute path or file URI for event details and creator forms. Select that exact source; a missing match returns no selected definition instead of falling back to a duplicate elsewhere. Omitted selectors retain existing lookup behavior.
- Resolve an explicit localization language from saved and unsaved text, including new open files, without substituting another language or changing the completion index. Match open paths according to the platform's case rules.
- Warn about missing UTF-8 BOMs in mod script `.txt` files across all game profiles through the existing `missing-bom` diagnostic. Exclude other script file types and files outside the mod.

### Localization performance

- Cache coverage per mod and language. Script-only edits reuse translations while recomputing required and inherited keys. Localization creation, edits, renames and deletion refresh the affected language and preserve duplicate-key precedence.
- Share concurrent coverage loads, retry reads interrupted by file changes and restart pending readers after cache resets. Clear translations on index rebuilds and evict old mod caches.
- Yield during large coverage calculations so other requests can run, while retaining issue caps.
- Reuse unchanged localization lines after edits, falling back to a full parse when reuse is unsafe. Keep the parse cache keyed by URI and version. Whole-file definition rebuilding remains; worker parsing is deferred.

## 0.3.5

Ships with the toolkit's 0.4.4 release.

- Remove the unused parent-kind argument from internal GUI layout calls.

- Report the loaded data-type source separately from script docs, recognize generated dumps that only override existing names, and refresh source status when game data is reloaded.

- Composite texture hover thumbnails over the configured background without changing source images or rebuilding the index. Honor completion documentation formats and flush pending file changes before localization lookups.

- Honor formatting options, reload schema and playset files through both watcher transports, preserve workspace root inference across settings changes, and validate vanilla caches against their installation and schema. Accept standard LSP configuration updates through the `pxLsp` section alongside `paradox/configChanged`.

## 0.3.4

Ships with the toolkit's 0.4.3 release.

- Add `paradox/snippetCatalogue` for uncapped exports of engine templates, definition skeletons and effective scripted calls, including every variant and its preview.

- Show insertion previews and expected-value descriptions in completion details, using game documentation and scripted-effect `@param` comments. Keep preview hints out of inserted code and label undocumented types explicitly.

- Add selectable keyword insertion modes: Minimal (the default), Examples and Names. Minimal keeps documented fields with blank values and Tab stops, omitting fields marked optional. Generated templates use the snippet icon; clients without snippet support receive plain text.

## 0.3.3

Ships with the toolkit's 0.4.2 release.

- Resolve graphics asset fields by context: mesh-local blend shapes and animations, entity states, shader effects and CK3 accessory variations. Harvest nested keyword completion from vanilla assets; keep binary shape names separate from script definitions.

- Add `indexAssets` (default on) to toggle graphics `.asset` indexing across mods, dependencies and vanilla without restarting. Keep open-file features and texture previews available when indexing is off.

- Fold comment sections headed by three or more `#` characters through the next heading or the end of the file, regardless of closing braces or indentation. Give sections priority over crossing brace folds.

- Index named graphics blocks in CK3 and Victoria 3 `.asset` files, with file navigation, local filename completion and DDS hover previews. Meshes and animations stay unloaded during indexing.

- Browser hovers use plain Markdown without VS Code commands, icons or HTML, while preserving completion snippets and restoring the enclosing host capabilities. Fix the CK3 decision scaffold's picture block from the current game documentation. Add packed npm consumer and Node 18 transport checks.

## 0.3.2

Ships with the toolkit's 0.4.1 release.

- `@name` file constants get hover, definition, completion and inlay hints
  (`features/atConstants.ts`), answered from the open document alone before
  the usual script and gui providers run. They cover `@name` uses,
  declarations and bare operands inside `@[ ... ]`; the hover card carries
  the value (with the number an `@[ ... ]` expression comes to, via
  `evaluateConstant`), the declaring line and the in-file use count, plus the
  indexed definition when the value is a script name. `@` is a completion
  trigger character; after it only the file's constants are offered, each
  item replacing from the `@`. Every use of a declared constant gets an
  inlay hint with its value. The LSP smoke suite covers all four requests.

## 0.3.1

Ships with the toolkit's 0.4.0 release.

- Date hints and hover validate a script date against the engine's twelve
  months and their fixed lengths, whatever the calendar file declares; the
  hover's footer says when the month names are the mod's instead of counting
  months.

- Block templates: a `usage:` example whose `#` comments only mark fields
  optional now produces TWO templates instead of none. `snippet`/`plain` carry
  the required fields, the new `BlockTemplate.full` carries every field, and
  `paradox/snippets` emits it as a second item, `<token>.full` / "<token> (all
  fields)", under the same cap slot as the first. Any other `#` comment still
  rejects the example, and a comment that marks no field (a line of its own, or
  the line that only opens a nested block) rejects it too: a wrong template
  teaches a shape the engine refuses. Two gates in front of the extractor moved
  with it: the classic dump parser now follows a header-less `name = { …` example
  over the following lines until its braces balance (378 of the CK3 effects.log
  examples run over several lines, and every one of them used to be cut after
  its first line), and an example wrapped in the scope it must run in
  (`<founding character> = { create_cadet_branch = { … } }`) is unwrapped when
  that wrapper holds nothing but the token's own block. Measured over the
  shipped dumps: CK3 679 templates before, 718 after, 8 of them carrying
  `full`; Vic3 unchanged at 265 (its markdown dialect already followed
  multi-line examples and its dump carries no scope wrappers). Longer examples
  reach hover too, which shows `usage` under its own line cap.

- `paradox/locText`: a loc value as the PLAYER reads it, the reading half of
  `paradox/lookupLoc`. Markup dropped, `$key$` substituted one level, concept
  links and icon tags resolved, and any `Get<Something>('name')` chain ending
  in `GetName` / `GetTypeName` / `GetNameNoTooltip` rendered through the loc
  key its kind states. No table of function names: the kind comes from the
  definition index and the key pattern from the active profile's schema, so
  every game answers from its own table. Measured over one game's 609
  `culture_parameter_*` values (280 carry a real call): 242 of the 280 render
  completely, and an expression only the running game can finish keeps the
  chain's last word with `resolved: false`.
- `paradox/snippets` and skeleton completion items: a new definition's shape
  per kind, measured over the game's own files at build time
  (`scripts/build-skeletons.ts --game <id>` writes `data/<id>/skeletons.json`;
  keys in at least half the definitions, median order, the most written value
  or number as tabstop text, kinds under ten definitions withheld). Completion
  adds the items at the top level of a kind's folder and on an empty line
  inside a definition; existing items and their ranking are byte-identical in
  rank-eval. Snippet form only for clients declaring `snippetSupport`.
- `paradox/definitionForm`: `existing` lists every definition of the kind
  (mod first, then the game's and a dependency's, each with its `source`);
  block keys and stated value sets (`bool`, `enum:`) carry an `example` too, a
  block body collapsed to one line of at most 120 characters; `conditions`
  carries the value lists of the triggers a no-code condition builder offers
  (`has_dlc_feature`, `has_game_rule`, scripted triggers), read from the
  trigger's own docs and the index. A `Valid …:` doc line is read after its
  LAST colon: the docs parser keeps its own label in front, which swallowed the
  first value of every list.
- `paradox/modifierFormats`: how every modifier prints, read from the game's
  `common/modifier_definition_formats` files, its loc and `gui/texticons.gui`,
  behind the profile (`GameMeta.modifierFormats`, CK3 only). A modifier with no
  `color` prints as good: the format file writes `color = bad` 113 times and
  `color = good` twice across 667 blocks, which is what the player sees.
- `paradox/definitionForm`: a key carries `example` (the literal the game
  writes most, for placeholders) and option and existing entries carry
  `label` (the loc name, following one `$key$` alias hop).
- Coat of arms: an instance's `depth` is parsed and written back, so a design
  that carries it round-trips.
- `paradox/definitionForm` and `paradox/definitionEdit`: the read and the
  write a visual content creator needs. The form is assembled from the schema
  table, the harvested `_*.info` structures, the definition index and the
  modifier tokens, so no field list is written for it; the edit is the GUI
  editor's span writer applied to plain script through a new dialect parameter
  on the source model. The form also answers two things a creator cannot work
  out for itself, both measured rather than stored. An option carries `group`
  when the schema entry declares a `groupKey`, read out of the definition's own
  block: CK3's `culture_pillar` sets it to `type`, which is what splits one
  folder of 163 pillars into the five families `_pillars.info` documents. A key
  with no `refKinds` carries `sampled`, the distinct values the indexed
  definitions of the kind write for it, most used first and dropped past 80 (a
  key whose value differs per definition is a free field, not a list): this is
  the only honest source for a culture's art sets and ethnicities, which no
  index can answer.
- `paradox/dynastyTree`: a dynasty as a family tree. Without a `dynasty` the
  answer is the picker list; with one it is that dynasty's houses and members,
  read out of the folders the active profile's schema maps to the `dynasty`,
  `dynasty_house` and `character` kinds, plus the parents and spouses from
  other dynasties the members name. The character corpus is parsed once per
  index revision: measured on vanilla CK3 (71 142 characters, 17.4 MB) at
  0.8 s cold, 12 ms warm, 1 ms for one dynasty, 62 MB retained. A profile with
  no `dynasty` kind answers `supported: false`.
- CK3 schema rows the creators read; nothing in completion or diagnostics
  changes. A trait carries its icon folder, its loc key patterns and the
  per-kind reference row for `opposites`. A culture carries its full loc key
  set (`$`, `$_prefix`, `$_collective_noun`, all three defined by 244 of 244
  vanilla cultures) and the reference rows for the five pillar keys,
  `name_list`, `traditions` and `parents`. A dynasty legacy track carries its
  `$_desc` loc key (all 21 vanilla tracks define it) and its icon folder
  `gfx/interface/icons/dynasty`, a perk carries `$_name` (all 105 vanilla perks
  define it, and none defines a desc), and a perk's `traits` entries are trait
  references.
- CK3 schema: `culture_pillar` states `$_name` (`$_desc`) and `domicile_building`
  `$_domicile_building` (`$_domicile_building_desc`), measured 160/162 and
  1620/1620 against the game's english loc, so `paradox/locText` renders a
  pillar's or a domicile building's name instead of its key.
- Date inlay hints and hover read the owning mod's
  `<mod>/.px-toolkit/calendar.json` before the `calendar` setting, cached per
  mod root and dropped when the file changes (the server's own watcher now
  covers `**/calendar.json`). The hover's rule line names the source.

## 0.3.0

Ships with the toolkit's 0.3.5 pre-release, ahead of 0.4.0.

### Security

- Schema overlay entries (`<configDir>/schema.json`) with a `path` that could
  climb out of the mod root (absolute, `..` segments, backslashes) are ignored
  with a log line instead of steering the indexer's directory walk.

### Added

- Every hover renders through one shared card assembly
  (`renderHoverMarkdown`): gui, datafunction, localization-format, texture
  and script hovers share the card anatomy and one footer line, and cards
  whose subject has an Examples Wiki article emit a capability-gated link to
  it. Keywords and scope words became wiki kinds, single-sourced from the
  table the hover cards read. The "Scope here: unknown" line is dropped when
  inference has nothing to say.
- The Examples Wiki serves articles for the workspace's own variables and
  lists (kind, inferred value type, set/read sites with inline context,
  containers), rebuilt when the index changes; engine-token example sites
  carry surrounding lines for inline display. Variable hovers link to the
  article via `clientCommands.showExamplesWiki` when the client declares it.
- Document symbols (outline, breadcrumbs, sticky scroll) and workspace
  symbols resolve their `SymbolKind` through the shared kind map
  (`features/symbolKind.ts`), so a definition draws the same glyph in the
  breadcrumb bar as in its hover badge; the hand-kept workspace-symbol kind
  table is gone.
- `producersOf(data, typeName)` in `data/dataTypes.ts`: the reverse of
  `membersOf`, listing every global and member whose return type is `typeName`.
  Built lazily per `DataTypesData` and cached against it, so a reloaded
  `data_types.log` gets a fresh index with no explicit invalidation.
- `features/definitionBody.ts`: the source block of an indexed definition, for
  the hover. Brace-scans from the definition's own line (O(block), not O(file))
  and caches the file already split into lines plus every block it extracted,
  keyed on path and mtime. Benched against vanilla `common/scripted_triggers`
  (3,119 definitions, 127 files): 390 µs cold, **25 µs warm**, a 16x speedup.
  Caching the raw text instead measured 66 µs, because every hover re-split a
  multi-thousand-line file and re-ran the scan.
- `hoverIcons` client capability: the client renders `$(codicon)` in hover
  markdown. Default false, and the default matters, since a client without it
  prints the literal text `$(symbol-method)`.
- `ParadoxSettings.hoverDetail` (`compact` | `standard` | `full`).

- **New `@px-lsp/server/browser` entry: the language service without node.**
  Completion, hover, diagnostics and scope inference against a single in-memory
  document, with no child process, no JSON-RPC, no workspace scan and no
  filesystem. Intended for web hosts that cannot spawn the server at all.
  `docs/EMBEDDING.md` has the API, the payload sizes and the list of what a
  browser build cannot know.
- `scripts/bake-browser-data.ts` (`pnpm run bake:browser`) runs the existing
  script_docs and wikidocs parsers at build time and emits
  `dist/browser-data/<gameId>/{tokens,docs,freqs}.json`. The prose is split from
  the token tables so a host answers completions after 225 KB brotli and can
  fetch the 72 KB of hover text later, or never.
- `loadFreqs` now delegates its validation to a new exported `coerceFreqs`, so
  the browser build validates a parsed freqs.json exactly as the node path does
  instead of duplicating the shape checks.
- `paradox/exampleWiki` + `paradox/exampleWikiEntry`: the catalog behind the
  extension's Examples Wiki panel. The index ships every known trigger,
  effect, event target, modifier, datafunction and data type with a short doc
  and its vanilla usage count, most-used first; the detail request returns the
  full doc, scopes, the engine `usage:` block, observed literal arguments,
  producers and members, and vanilla example sites as absolute paths the
  client can open. Logic in `overview/exampleWiki.ts`; example-site search is
  bounded and memoized per name (45 ms for `add_gold`, 426 ms worst case over
  772 files on a real install).
- Custom-calendar date display when `settings.calendar` is set: inlay hints
  after date tokens in script files and a hover card with the in-game form.
  The setting is sanitized on intake, so clients may pass raw JSON.
- `GameMeta` gains an optional `calendarLoc` field: the game's verified
  date-format and month-name loc keys, consumed by the extension's
  Generate Calendar Localization command (set for CK3).
- `GameMeta` gains an optional `launchPresets` field: game-specific launch
  option presets (flags verified in the game's binary), consumed by the
  extension's `paradox-game` run configurations (set for CK3 and Vic3).

### Changed

- **One kind map, in `@px-lsp/protocol/kinds`.** Glyph, completion-item kind and
  colour family per concept, read by the hover badge, the completion list and
  the client's tree views. It replaced two hand-maintained tables that disagreed
  with each other and with the trees.
- `features/hoverRender.ts` rewritten around four slots (head, doc, example,
  facts) plus one shared footer line per hover instead of a footer per card.
  Badges render in three tiers by capability: codicon, `■` square, or plain
  text. `CardInput.traits` becomes `facts`; `CardInput.footer: string[]` becomes
  `provenance: string`, used only by multi-card hovers.
- Long fenced blocks cap inline and end with a "N more lines" tail. An earlier
  draft disclosed the rest with `<details>`, which does render in a hover, but
  reading a long body inside a widget that closes when the pointer leaves it
  never worked in practice; the whole-body reading surface is the Examples
  Wiki panel instead.
- `[ ... ]` datafunction hovers build the same card model as every other hover
  surface: kind badge (promote = blue stored value, function = purple, data
  type = orange), the `→ ReturnType` tail on the head line, description and
  harvested usage in the doc slot, provenance on the facts line.

### Removed

- `isShortExample()`, dead since it was written: exported and unit-tested but
  never called. The example cap it was meant for now lives in `fencedBlock`.

## 0.2.0

Capability-honest output for bare LSP clients. VSCode behavior is unchanged
(it declares everything); every other client now gets output it can actually
use instead of affordances it cannot.

### Added

- **Engine block templates in completion.** Completing an engine token whose
  `script_docs` `usage:` example qualifies inserts the block that example
  shows (`if = { limit = { … } … }`), as a `${n:…}` snippet or a plain
  skeleton depending on the client. The extractor
  (`features/blockSnippets.ts`) is guard-everything: the example must name
  the token itself, balance its braces, carry only plain identifier keys and
  no `#` comment, or it yields nothing. Measured over the shipped dumps: 679
  CK3 and 265 Vic3 effect/trigger tokens get a template.
- **Block skeletons for schema structure keys.** A structure key the schema
  marks `values: "block"` completes as `key = { }` with the cursor inside
  (~700 keys in the CK3 schema alone).
- **`client.fileLinks` capability** (`@px-lsp/protocol` 0.1.1): declare it if
  your hover renderer navigates `file:` links. Off (the default), provenance
  and set-site lines render as plain `file.txt:12` labels instead of links.

### Changed

- **Completion snippets are gated on the standard LSP
  `snippetSupport` capability.** A client that does not declare
  `textDocument.completion.completionItem.snippetSupport` now gets plain-text
  skeletons (parameter blocks included); `${` never reaches it. Previously
  scripted-effect parameter snippets were sent unconditionally.
- **The hover reference count is dropped for clients without
  `px.showReferences`.** It used to render as plain text; a count nobody can
  click answers no question.
- The deprecated `clientCommands: true` alias now also implies
  `fileLinks: true` plus snippet support, keeping old rich clients
  byte-identical.

### Performance

Large-workspace performance. Measured on a game install plus 5 Steam Workshop
mods, all fully indexed (87,250 files, 1,304,861 definitions, 7,553,947
references).

- A workspace mod root is walked once instead of twice. The definition scan
  covered the schema folders and the reference scan then re-read the whole
  root, and both extractors parsed the file themselves, so nearly every mod
  file was read twice and parsed twice. One walk now reads and parses each
  file once and feeds both extractors. `extractDefinitionsParsed` and
  `extractReferencesParsed` are new exports taking an already-parsed CST; the
  existing `extractDefinitions` and `extractReferences` are unchanged.
- Both indexes compact their buckets when a scan finishes. V8 grows an empty
  array's backing store to 16 slots on the first push and most index names
  hold one entry.
- References share their `kinds` arrays, and the schema root-scope `Set` is
  built per schema entry rather than per file.
- Fixed: `variableTypes()` keyed its cache on the definition index revision,
  but a rebuild installs a fresh index whose revision restarts at 0, so a
  stale variable-type map could be served once the new index counted back up.

Time to indexed on that workspace went 142.9 s to 61.5 s with a cold page
cache and 52.9 s to 44.5 s warm, and post-GC heap after the build went
1735 MB to 1504 MB. The cold half needs the client to fork the server with
`UV_THREADPOOL_SIZE=16`: libuv's default pool of 4 caps how many reads the
scan can really have in flight. Embedders forking the server themselves
should set it too.

## 0.1.0

First npm release. The full language server (parser, index, scope engine,
features, per-game profiles, bundled data) with the `px-lsp` bin, usable over
`--stdio` from any LSP client or over node-ipc.
