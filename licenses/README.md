# Unicode case folding data

`src/shared/markdown/unicode-case-folding.json` contains the C and F mappings from Unicode 17.0.0 default full case folding. Unlisted code points map to themselves; Turkic and simple-only mappings are excluded.

Source: [CaseFolding-17.0.0.txt](https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt). The original source SHA-256 and mapping count are recorded in `unicode-case-folding-source.json`. The complete Unicode License V3 is preserved in `Unicode-3.0.txt`, and this directory is included in application packages.

Run `node scripts/update-case-folding.mjs` from the repository root only when intentionally regenerating this pinned data. The script fetches the official data and license, validates the version and mapping count, and rewrites these artifacts. Normal builds and tests require no network access.

## Bundled document parsers

The renderer bundles `yaml` 2.9.1 and `github-slugger` 2.0.0. Their complete ISC notices are preserved verbatim in `yaml-ISC.txt` and `github-slugger-ISC.txt`, copied from the locked installed packages. These notices ship in `licenses/**` with the application.

## Bundled mathematics

KaTeX 0.19.0 and its distributed CSS/fonts are included locally. `katex-MIT.txt` is copied verbatim from that installed package. MathJax `@mathjax/src` 4.1.3 and its pinned `@mathjax/mathjax-newcm-font` 4.1.3 SVG data declare Apache-2.0 in their package metadata; the complete license is copied from `@mathjax/src/LICENSE` to `MathJax-Apache-2.0.txt`. MathJax source copyright: 2017–2026 The MathJax Consortium. The font package does not ship a separate LICENSE or NOTICE file. Package versions and file integrity are pinned in `package-lock.json`.

The application imports the MathJax base, AMS and newcommand TeX modules, lite adaptor, SVG output and local font data. Its browser component loader, speech engine, menu, remote fonts and arbitrary package loading are not used by this renderer. Both engine outputs pass the application's own element/attribute filter. Engine code and font data are unmodified; integration and filtering live in separate application modules.

## Diagram dependencies

The same notice archive includes the MIT-licensed gemoji 8.1.0 Unicode name data used for local emoji completion and preview. No emoji images or remote services are included.

The historical `diagram-dependencies/` archive now also includes the pinned CodeMirror language catalogue, autocomplete package and all installed production language dependencies. Its manifest records original notice hashes and package versions; the pinned language catalogue contains both native parser packages and official StreamLanguage adapters.

Typilex's `codemirror-windows-input.ts` applies a downstream adaptation to the exact MIT-licensed `@codemirror/view` 6.43.14 source during builds. It enables the existing EditContext manager on Windows and adapts its bounded text window, selection mapping and native geometry updates. The installed upstream files and complete original MIT notice remain unchanged. This Windows adaptation is maintained by Typilex; upstream defaults to EditContext on Android. Other bundled libraries described below are unmodified.

`diagram-dependencies/manifest.json` records the locked installed production packages and complete license/notice files copied from their distributions. This includes Mermaid 11.17.2, ZenUML core 3.50.1, css-tree 3.2.1 and their dependencies, including packages that renderer tree shaking may omit. Copies preserve original bytes and SHA-256 values. Fastdom and strictdom include their full distributed README with its MIT license section. The platform canvas package uses its parent package license; NewCM uses the MathJax license described above.

ANTLR 4.11.0 does not include a license file in its npm package. Its complete BSD notice comes from the matching upstream release. Supplementary Apache notices cover React Aria/Stately modules found in the pinned ZenUML distributed source map whose embedded versions are not disclosed there. Origins are recorded per notice in the manifest. The build plugin in `zenuml-icons.ts` substitutes a neutral service symbol for the optional cloud icon set. Source extraction, process isolation and output filtering are separate modules.

## Offline component list

`scripts/licenses.mjs` checks the version and license of each indexed npm component against the lockfile, verifies the archived notice bytes and rejects uncovered production dependencies. The build writes a deduplicated offline index to `out/legal.json`. The About page also lists the app, Electron, the search binary, dictionary and Unicode data. Chromium notices are distributed separately as `LICENSES.chromium.html`.

## Chromium en-US spelling dictionary

The English dictionary in `dictionaries/en-US-10-2.bdic` and its [SCOWL notices](README_en_US.txt) come from [Chromium revision 7829d0c](https://chromium.googlesource.com/chromium/deps/hunspell_dictionaries/+/7829d0c2864eb4a17d3d28e09160621ed1f76728/). SHA-256 is `b0d80e6b6c5491879365e176ecbd98074602a663429bcfcfb0a5a8375c051f13`.

## Folder search

The desktop package includes [ripgrep 15.0.0](https://github.com/BurntSushi/ripgrep/tree/15.0.0) under the [MIT license](ripgrep-MIT.txt), distributed via [@vscode/ripgrep 1.18.0](vscode-ripgrep.txt).
