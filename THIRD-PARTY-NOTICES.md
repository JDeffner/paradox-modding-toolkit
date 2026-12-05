# Third-party notices

## Media format references

The bounded inspectors in `packages/vscode/src/media/formats.ts` use [vgmstream's `src/meta/fsb5.c`](https://github.com/vgmstream/vgmstream/blob/master/src/meta/fsb5.c) for FSB5 sample records and [FFmpeg's `libavformat/bink.c`](https://github.com/FFmpeg/FFmpeg/blob/master/libavformat/bink.c) for Bink container fields. vgmstream's terms are in its [COPYING](https://github.com/vgmstream/vgmstream/blob/master/COPYING); the referenced FFmpeg file is LGPL-2.1-or-later. No vgmstream or FFmpeg decoder or executable is bundled. Optional bank playback invokes a separately installed vgmstream executable selected by the user.

Font metadata follows Microsoft's OpenType [file structure](https://learn.microsoft.com/en-us/typography/opentype/spec/otff) and [name table](https://learn.microsoft.com/en-us/typography/opentype/spec/name) specifications. Browser specimens use the [W3C CSS Font Loading API](https://www.w3.org/TR/css-font-loading-3/). These are documentation references; no game fonts are redistributed.

Bink 2 playback uses a separately installed compatible player. No RAD player, Bink decoder or FMOD SDK is redistributed, and bank sample playback does not implement the FMOD event runtime.

## Mesh preview

The binary decoders in `packages/server/src/mesh/` use the PDX mesh and animation records described by Ross-G's [IO PDX MESH](https://github.com/ross-g/io_pdx_mesh), licensed under GPL-3.0, as a format reference. The relevant upstream files are `pdx_data.py` and `pdx_blender/blender_import_export.py`. Coordinate, UV, locator and animation conventions were checked against that importer and installed game files. No game geometry, clips or textures are redistributed.

The mesh webview bundles [Three.js](https://github.com/mrdoob/three.js) and its OrbitControls under the following license:

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## Website-only dependencies and fonts

The standalone website in `website/` uses Source Sans 3 by Adobe, Archivo by Omnibus-Type and IBM Plex Mono by IBM under the SIL Open Font License 1.1. Their complete license files are included in `website/public/assets/fonts/Source-Sans-OFL.txt`, `website/public/assets/fonts/Archivo-OFL.txt` and `website/public/assets/fonts/IBM-Plex-OFL.txt`. These font files ship with the website, not the extension.

The website build uses [Marked](https://github.com/markedjs/marked), MIT, with its license in `website/public/assets/licenses/Marked-LICENSE.txt`. Browser tests use [Playwright](https://github.com/microsoft/playwright), Apache-2.0, as a development dependency. Neither library is included in the deployed website's JavaScript.

Website documentation is adapted from the project's public GitHub wiki at the revision recorded in each deployment's `build.json`. Screenshots and recordings show the toolkit with game and mod content. That content retains its authors' rights; standalone game textures are not redistributed. The website does not use Paradox Interactive's logo and does not imply endorsement.

Paradox Modding Toolkit is GPL-3.0-or-later (see `LICENSE`). It additionally contains
material derived from the projects below (MIT, ISC and CC BY 4.0), and one
release artifact bundles an unmodified third-party binary. License texts are
reproduced verbatim here, linked where the text is too long to quote, or shipped
beside the binary where that is noted.

---

## VS Code language-server libraries

The server uses the [VS Code language-server libraries](https://github.com/microsoft/vscode-languageserver-node) (MIT, Microsoft) for LSP transport. Their [MIT license](https://github.com/microsoft/vscode-languageserver-node/blob/main/License.txt) applies to those libraries.

---

## cwtools-eu5-config

- Upstream: https://github.com/kaiser-chris/cwtools-eu5-config
- Pinned commit: `7f2764a9536951dc9915c0b05509d0499408381a` (targets EU5 1.3.4-beta)
- Imported: 2026-08-01

**What it is used for.** The Europa Universalis V schema table
(`packages/server/src/games/eu5/schema.generated.ts`) is machine-generated from
this project's `types = { ... }` declarations by `scripts/import-cwt-types.ts`.
The generated file is a derived work: the folder paths, definition kinds, file
extensions and the commented-out `requiredLoc` patterns all come from upstream.
No CWT source file is redistributed, and none of the rule language (aliases,
enums, cardinalities, scopes) is used, only the type-to-folder table.

```
MIT License

Copyright (c) 2025 Chris Kaiser

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## cwtools-vic3-config

- Upstream: https://github.com/kaiser-chris/cwtools-vic3-config
- Consulted at commit: `d87e303234cc049051ac7ae3c5984f8047973f88`

**What it is used for.** Nothing is generated from this project. The Victoria 3
schema table (`packages/server/src/games/vic3/schema.ts`) was written by hand
against a real Vic3 install and then **cross-checked** against these rules to
confirm folder names and definition kinds (for example that Vic3 reads the
plural `common/on_actions`). Any overlap is limited to those factual folder and
kind names; the notice is kept because the cross-check informed the table.

```
MIT License

Copyright (c) 2020 cwtools

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## pdx-flag-builder

- Upstream: https://github.com/kaiser-chris/pdx-flag-builder
- Reference commit: `75d442b794f20c75010a68ea3bc18d8316296793`
- Consulted: 2026-08-22

**What it is used for.** The Flag Builder
(`packages/vscode/src/webviews/flagBuilder/`) is a reimplementation in
TypeScript of this Odin application's approach: its coat-of-arms model
(pattern + colored/textured emblems + subs, with instances), the placeholder
colors the game paints patterns and colored emblems with, and the recolor
rule of its `recolor.fs` shader (tolerance, blue-channel shading, pattern
masks) are ported into `packages/server/src/coa/coa.ts` and
`app/render.ts`. No source file is copied; no asset is redistributed.

```
MIT License

Copyright (c) 2026 Chris Kaiser

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## shadcn/ui (design only)

- Upstream: https://github.com/shadcn-ui/ui
- Consulted: 2026-08-23, preset `b0` (Nova style, neutral theme)

**What it is used for.** The webviews' shared stylesheet
(`packages/vscode/src/webviews/shared/ui.css`) reproduces the look of the
Nova style in plain CSS: the neutral palette ratios, radii, control heights,
focus ring and hover treatment were read off the generated components and
written by hand. No source file of the project is copied or redistributed;
the components themselves (React, Tailwind, Radix/Base UI) are not used.

```
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Lucide

- Upstream: https://github.com/lucide-icons/lucide
- Consulted: 2026-08-23 (`lucide-static` 1.33.0)

**What it is used for.** The icons the webviews draw
(`packages/vscode/src/webviews/shared/icons.ts`) are Lucide's SVG paths,
inlined so the pages stay asset-free.

```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

---

## VS Code codicons

- Upstream: https://github.com/microsoft/vscode-codicons
- Consulted: 2026-09-01 (`@vscode/codicons` 0.0.46-24)

**What it is used for.** A webview cannot load the editor's codicon font, so the
Examples Wiki inlines the paths of the 24 icons the kind table names
(`packages/vscode/src/webviews/exampleWiki/codiconGlyphs.ts`, generated by
`scripts/gen-codicon-glyphs.ts`). What ships is the icon artwork, unmodified,
under CC BY 4.0; none of the project's code, font builds or CSS is redistributed.

Icons: Copyright (c) Microsoft Corporation, licensed under the Creative Commons
Attribution 4.0 International license, https://creativecommons.org/licenses/by/4.0/
(full text: https://github.com/microsoft/vscode-codicons/blob/main/LICENSE). The
project's code is MIT, and is not used here.

---

## Node.js

- Upstream: https://nodejs.org
- Bundled build: `node-v24.18.1-win-x64`, unmodified
- Ships in: `px-lsp-win-x64-<version>.zip` only (not in the .vsix, not in the
  server tarball, not in the npm packages)

**What it is used for.** The self-contained Windows artifact carries the
official `node.exe` so the server runs on a machine with no Node install.
`scripts/build-server-zip.mjs` downloads the published dist archive from
nodejs.org, verifies it against that release's `SHASUMS256.txt` and copies the
binary in byte for byte; nothing is patched or recompiled, and the toolkit's
own code stays a separate work in the same archive.

Node's license text also covers the components Node itself bundles (V8,
OpenSSL, ICU and many more) and runs to thousands of lines, so instead of
excerpting it the full file ships next to the binary as `NODE-LICENSE`. That
copy is the one that governs the bundled `node.exe`.

---

## pngjs

- Upstream: https://github.com/pngjs/pngjs
- Bundled version: 7.0.0 (MIT)

The VS Code extension bundles pngjs to decode PNG files without losing RGB data under zero alpha. No external program is required.

```text
pngjs original work Copyright (c) 2015 Luke Page & Original Contributors
pngjs derived work Copyright (c) 2012 Kuba Niegowski

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

---

## yauzl

- Upstream: https://github.com/thejoshwolfe/yauzl
- Bundled version: 3.4.0

The VS Code extension bundles yauzl for streaming legacy mod ZIP imports.

```
The MIT License (MIT)

Copyright (c) 2014 Josh Wolfe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Steam Workshop tag names

The bundled `packages/server/data/<game>/workshopTags.json` files contain public tag names and group labels from each game's Steam Workshop configuration. They are factual lookup data, harvested with `scripts/build-workshop-tags.ts`, with their source URLs recorded in the files. No Steam page code or artwork is redistributed.

- [Crusader Kings III](https://steamcommunity.com/workshop/browse/?appid=1158310&l=english)
- [Victoria 3](https://steamcommunity.com/workshop/browse/?appid=529340&l=english)
- [Europa Universalis V](https://steamcommunity.com/workshop/browse/?appid=3450310&l=english)

## pend

- Upstream: https://github.com/andrewrk/node-pend
- Bundled version: 1.2.0

The VS Code extension bundles pend for streaming legacy mod ZIP imports.

```
The MIT License (Expat)

Copyright (c) 2014 Andrew Kelley

Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation files
(the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of the Software,
and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
