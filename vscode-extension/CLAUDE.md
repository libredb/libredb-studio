# CLAUDE.md

The VS Code extension builds with npm, after the root `bun install`; the toolchain is described in `docs/TOOLCHAIN.md`, "VS Code extension".
Run these from the repository root:

```bash
(cd vscode-extension && npm ci --ignore-scripts && npm run build)   # host and child bundles, metafile checks, notices
(cd vscode-extension && npm run test:unit && npm run coverage:check) # its own coverage floor, unit leg only
(cd vscode-extension && LIBREDB_BACKEND_RUNTIME=node npm run test:integration)  # or =vscode (P5)
(cd vscode-extension && xvfb-run -a npm run test:e2e && npm run package)        # e2e needs a display on Linux
```
