# @bangerpage/core

The runtime for [Banger](https://github.com/bangerpage/banger): presentations written as one HTML file, with frames on a canvas and a camera that stops at each point.

Load it from a CDN with the exact version, then write the deck with `bang-*` elements:

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@bangerpage/core@0.8.0-rc.1/dist/index.js"></script>
<bang-root theme="light">
  <bang-frame id="intro" at="0,0"><bang-title>Hello</bang-title></bang-frame>
  <bang-path>
    <bang-stop frame="intro"></bang-stop>
  </bang-path>
</bang-root>
```

`dist/standalone.js` is the same runtime in one file, with the lazy chunks inlined, for a deck that inlines the runtime or opens a saved copy offline.

The elements and their attributes are listed in `custom-elements.json` and in the repository's `skill/reference/components.md`. A roadmap (`bang-roadmap` with `bang-lane`, `bang-plan` and `bang-period`) starts from the `bang-roadmap` entry, and the `window` of `bang-stop` picks the part of its time axis each stop shows. Opening a deck loads fonts from Google Fonts. Versions, themes and the CLI (`@bangerpage/cli`) are described in the repository README.

License: MIT. The package bundles Lit, Apache ECharts and Shiki; see `THIRD-PARTY-LICENSES.txt` and `NOTICE`.
