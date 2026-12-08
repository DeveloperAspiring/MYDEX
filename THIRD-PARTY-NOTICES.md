# Third-party components

Mydex is an independent local-model client. The installed proprietary Codex desktop executable, desktop JavaScript, extracted stylesheet and original account/profile are not release inputs. The stylesheet compatibility filename `codex-shell.css` now contains independently authored Mydex primitives.

| Component | Source and scope | License/notice in package |
|---|---|---|
| Electron 45.6.1, Chromium and embedded Node | [Official Windows x64 release](https://github.com/electron/electron/releases/tag/v45.6.1); vendor bytes unchanged | `LICENSE.electron.txt`, `LICENSES.chromium.html` |
| OpenAI Codex CLI 0.171.0-alpha.13.2 and four native helpers | [Official public release](https://github.com/openai/codex/releases/tag/rust-v0.171.0-alpha.13.2); unmodified public binaries, not the differently hashed installed desktop copies | `licenses/codex-LICENSE.txt` (Apache-2.0), `licenses/codex-NOTICE.txt`, `licenses/codex-Ratatui-LICENSE.txt` |
| ripgrep 15.2.0 | [Official Windows x64 release](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0), linked PCRE2 10.45 | `licenses/ripgrep-LICENSE-MIT`, `licenses/ripgrep-UNLICENSE`, `licenses/ripgrep-COPYING`, `licenses/ripgrep-PCRE2-LICENCE.md` |
| Node.js 26.13.0 web helper | [Official standalone Windows binary](https://nodejs.org/dist/v26.13.0/win-x64/node.exe), digest compared with official SHASUMS | `resources/mydex-web/LICENSE.node.txt` including Node bundled dependencies |
| @xterm/xterm 5.5.0 | [xterm.js release](https://github.com/xtermjs/xterm.js/releases/tag/5.5.0), bundled terminal renderer and stylesheet | MIT license and original copyright in `resources/mydex-ui/xterm.js` |
| npm web dependencies | Pinned `resources/mydex-web/package-lock.json`; package manifests and original license/notice files retained in node_modules | `resources/mydex-web/THIRD-PARTY-NOTICES.md` and per-package original texts |

The published boolbase 1.0.0 npm package declares ISC but omits a standalone license text. The author's [original ISC copyright and permission text](https://raw.githubusercontent.com/fb55/boolbase/master/LICENSE) is additionally retained as `licenses/npm-boolbase-LICENSE.txt`; its digest is recorded in the Node component provenance. The exact package metadata remains unchanged.

`SBOM.json` records the exact public binary hashes, archive digest attestations, release URLs and installed npm versions/licenses. Its native inventory is a component inventory rather than a complete graph of every Rust statically linked dependency. The upstream CLI source and original notices are linked and retained. The optional native voice runtime and model weights are not included or enabled by this distribution.

The application's own license scope is explained in `LICENSE-Mydex.txt`; third-party licenses do not automatically license the independent UI. No new public open-source license for Mydex-specific code is selected by this build.
