# Mini-player status and Windows compile risk

Date: 2026-12-26. Status: **route preview proven on Linux/headless; native Tauri shell unproven**.

## What is proven

- The `/mini-player` route in the browser runs against the real local backend and shares the main window's player state (now playing, play/pause, previous, next, scrub, volume, like). It has no second audio engine.
- The route shows a preview label: `Linux preview · always-on-top, drag/snap, tray and global shortcuts blocked: needs Jatin on Windows`.
- Doctor and Settings (row `mini-player-status`) report: route preview available at `/mini-player`; native shell unproven until the Windows compile.
- Shared-state proof and Linux screenshots: `1440-mini-player-linux.png`, `375-mini-player-linux.png`, `scripts/screenshots-slice6-t3.mjs`, `docs/PROOF-MATRIX.md` row 6.6.

## What is written but not compiled

`src-tauri/src/main.rs` contains the hidden borderless mini window (`408x178`, always on top, skip taskbar, `/mini-player`), screen-edge snap (24 px), remembered position (`%LOCALAPPDATA%/GalaxyMusic/mini-player.json`), tray menu with show/hide and playback items, and Windows global hotkeys / media keys (`RegisterHotKey`). `src-tauri/Cargo.toml` adds the `tray-icon` feature and `src-tauri/tauri.conf.json` sets `withGlobalTauri: true`.

This code was **not compiled or executed** here: the Linux cloud VM has no Rust toolchain, no WebKitGTK/GTK, and no Windows desktop. No screenshot exists of the native window over another app, and no tray state screenshot exists.

## Exact Windows compile steps

1. Install Windows 10/11 updates, Node.js 24+, Git, Visual Studio Build Tools with the **Desktop development with C++** workload (MSVC v143 and the Windows SDK), the WebView2 Runtime, and Rust via `rustup default stable-msvc`.
2. In a fresh clone on `main`:
   ```powershell
   npm ci
   npm run build
   node scripts/prepare-runtime.mjs
   npm run tauri:build
   ```
   `prepare:runtime` needs `yt-dlp.exe` in `tools/bin` and finds FFmpeg (or downloads a BtbN win64 shared build on first run).
3. Launch `src-tauri\target\release\galaxy-music-library.exe`, start a track, and click **Open mini player** in the player bar.
4. Check, with a screenshot for each:
   - small window stays above another app (always on top),
   - drag and release near a screen edge snaps,
   - quit and relaunch restores the position (`%LOCALAPPDATA%\GalaxyMusic\mini-player.json`),
   - hide to tray and the tray menu shows or controls playback,
   - OS media keys and `Ctrl+Alt+Space`, `Ctrl+Alt+Left`, `Ctrl+Alt+Right` work while another app has focus,
   - a second monitor and a non-100% DPI scale (for example 125% and 150%).

## Likely failure points

| Area | Risk | What to check |
| --- | --- | --- |
| Rust toolchain | Build fails if `cargo`/`rustc` is missing or not the MSVC toolchain. | `rustc -V`, `cargo -V`, `rustup show` shows `stable-x86_64-pc-windows-msvc`. |
| MSVC / Windows SDK | Link errors for missing C++ tools or Windows SDK. | Re-run the Visual Studio Installer and add Desktop development with C++. |
| WebView2 runtime | Window opens blank or fails to load `/mini-player`. | Check WebView2 Runtime is installed; check `%LOCALAPPDATA%\GalaxyMusic\tauri-shell.log`. |
| Tray icon | Tray menu missing or icon not visible on some shells. | Check the `tray-icon` feature compiled in `Cargo.toml`; check Windows notification-area overflow settings. |
| Global shortcuts | `RegisterHotKey` fails when another app owns the combo. | Test with no other app using `Ctrl+Alt+Space/Left/Right`; media keys may be claimed by another player. |
| DPI scaling | Window size or snap edge off at 125% / 150% / 200%. | Repeat drag, snap and position restore at each scale. |
| Multi-monitor | Snap or restore places the window off-screen after a monitor is removed. | Move across two monitors, snap on each, unplug one and relaunch. |

## Claim rule

Until Jatin captures a Windows screenshot of the native mini window over another app and a working tray shortcut test, README, demo output, report and UI must state only: **route preview available; native always-on-top, tray and global shortcuts unproven**. Do not claim always-on-top, tray or shortcuts in the README or demo before that proof exists.
