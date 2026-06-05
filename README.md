# Codex light

Codex light is a macOS Electron app for Codex Desktop. It provides a desktop control console and a floating status light that shows what Codex is doing right now.

The app is unofficial and is not affiliated with OpenAI.

## Features

- Start, stop, and restart Codex Desktop from a local console.
- Show a floating always-on-top status light.
- Map Codex activity to simple colors:
  - Red: executing.
  - Flashing red: waiting for permission or manual attention.
  - Orange: thinking.
  - Green: finished or idle.
- Read Codex account quota from the official local app-server interface when available.
- Fall back to local rollout logs when account quota is not available.
- Auto-detect common first-run defaults such as Codex app path, Codex log folders, launcher log path, and local proxy ports.
- Keep voice prompts off by default for shared builds.

## Install

Download the latest DMG from GitHub Releases, then drag `Codex light.app` into `/Applications`.

Current packaged build:

- Version: `0.1.3`
- Platform: macOS arm64
- Default local port: `19001`

## Development

Requirements:

- macOS
- Node.js 16 or newer
- Codex Desktop installed at `/Applications/Codex.app` or `~/Applications/Codex.app`

Install dependencies:

```bash
npm install
```

Run the app:

```bash
npm start
```

Run the local status server only:

```bash
npm run server
```

Build a DMG:

```bash
npm run build
```

The generated installer is written to `dist/`. Do not commit `dist/`; upload the DMG to a GitHub Release instead.

## Configuration

Runtime settings are stored locally at:

```text
~/.traffic-light-service-config.json
```

This file may contain local paths, saved window positions, proxy settings, and voice prompt text. It is intentionally ignored by Git.

Fresh installs use share-friendly defaults:

- Codex app path is auto-detected.
- Codex rollout and desktop log folders are derived from the current user home directory.
- Proxy settings are used only when a common local proxy port is reachable.
- Voice prompts are disabled by default.
- Default voice text is generic: `正在启动 Codex` and `正在关闭 Codex`.

## Project Structure

- `server.js`: local Express/WebSocket server, Codex state parsing, quota reading, and launch control.
- `main.js`: Electron main process, app windows, floating widget, and window persistence.
- `public/index.html`: control console UI.
- `public/widget.html`: floating status widget UI.
- `public/status-meta.js`: mapping from Codex state to light color and text.
- `scripts/generate-icon.js`: helper for generating the macOS app icon.

## Release Checklist

Before publishing a release:

```bash
node --check server.js
node --check public/app.js
node --check main.js
npm run build
```

Then upload the generated DMG from `dist/` to GitHub Releases. Keep large release files out of the Git repository.

## Attribution

This project was adapted from the original `traffic_light` project by `cuiyuyuanZero`, then modified for Codex Desktop workflows.
