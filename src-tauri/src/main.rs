//! Galaxy Music Library - Tauri v2 desktop shell.
//!
//! Release builds are "hybrid": the exe starts the bundled Node runtime
//! (`runtime/node/node.exe runtime/server/index.mjs --port 0`), waits for the
//! `GALAXY_READY <port>` line on stdout and then points the main window at
//! `http://127.0.0.1:<port>/`. The Node child is terminated when the app exits.
//!
//! Debug builds (used by `tauri dev`) skip the bundled runtime and load the
//! Vite dev URL from `tauri.conf.json` instead. Set `GALAXY_FORCE_RUNTIME=1`
//! to exercise the bundled runtime in a debug build, or `GALAXY_RUNTIME_DIR`
//! to point at a specific runtime folder.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, PhysicalPosition, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const APP_TITLE: &str = "Galaxy Music Library";
const READY_PREFIX: &str = "GALAXY_READY ";
const READY_TIMEOUT: Duration = Duration::from_secs(30);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Holds the Node backend child process so it can be killed on exit.
#[derive(Default)]
struct BackendState {
    child: Mutex<Option<Child>>,
}

impl BackendState {
    fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                terminate_child(&mut child);
            }
        }
    }
}

/// Kills the Node process tree. `taskkill /T` also takes down ffmpeg/ffprobe/
/// yt-dlp children that Node may have spawned for an in-flight import.
fn terminate_child(child: &mut Child) {
    let pid = child.id();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Tiny append-only logger (`%LOCALAPPDATA%\GalaxyMusic\tauri-shell.log`).
struct LogSink {
    path: Option<PathBuf>,
    file: Mutex<Option<File>>,
}

impl LogSink {
    fn open() -> Arc<Self> {
        let dir = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir)
            .join("GalaxyMusic");
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("tauri-shell.log");
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > 1_000_000 {
                let _ = fs::remove_file(&path);
            }
        }
        let file = OpenOptions::new().create(true).append(true).open(&path);
        let (path, file) = match file {
            Ok(file) => (Some(path), Some(file)),
            Err(_) => (None, None),
        };
        Arc::new(Self {
            path,
            file: Mutex::new(file),
        })
    }

    fn path_display(&self) -> String {
        self.path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "(no log file)".to_string())
    }

    fn log(&self, line: &str) {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut guard) = self.file.lock() {
            if let Some(file) = guard.as_mut() {
                let _ = writeln!(file, "[{secs}] {line}");
                let _ = file.flush();
            }
        }
    }
}

fn is_dev_mode() -> bool {
    if env::var("GALAXY_FORCE_RUNTIME").ok().as_deref() == Some("1") {
        return false;
    }
    if env::var("GALAXY_FORCE_DEV").ok().as_deref() == Some("1") {
        return true;
    }
    cfg!(debug_assertions)
}

fn is_valid_runtime(dir: &Path) -> bool {
    dir.join("node").join("node.exe").is_file()
        && dir.join("server").join("index.mjs").is_file()
        && dir.join("tools").join("bin").join("ffmpeg.exe").is_file()
}

/// Finds the assembled runtime folder. Supports:
///  - portable layout: `<exe dir>/runtime` or `<exe dir>/resources/runtime`
///  - Tauri bundle resources (`runtime`, `_up_/runtime`, `resources/runtime`, ...)
///  - dev/source checkout fallback: `<project>/runtime`
fn find_runtime_dir(app: &tauri::App) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = env::var("GALAXY_RUNTIME_DIR") {
        if !dir.is_empty() {
            candidates.push(PathBuf::from(dir));
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("runtime"));
            candidates.push(exe_dir.join("resources").join("runtime"));
            candidates.push(exe_dir.join("_up_").join("runtime"));
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("runtime"));
        candidates.push(resource_dir.join("resources").join("runtime"));
        candidates.push(resource_dir.join("_up_").join("runtime"));
        candidates.push(
            resource_dir
                .join("_up_")
                .join("resources")
                .join("runtime"),
        );
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("runtime"),
    );
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtime"));
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("runtime"));
    }
    candidates.into_iter().find(|dir| is_valid_runtime(dir))
}

/// Spawns the bundled Node backend and waits for its `GALAXY_READY <port>` line.
fn spawn_backend(runtime: &Path, logs: &Arc<LogSink>) -> Result<(Child, u16), String> {
    let node = runtime.join("node").join("node.exe");
    let server_dir = runtime.join("server");
    let server = server_dir.join("index.mjs");
    let tools = runtime.join("tools").join("bin");

    let mut path_env = std::ffi::OsString::new();
    path_env.push(tools.as_os_str());
    path_env.push(";");
    path_env.push(runtime.join("node").as_os_str());
    if let Some(existing) = env::var_os("PATH") {
        path_env.push(";");
        path_env.push(existing);
    }

    let mut cmd = Command::new(&node);
    cmd.arg("--disable-warning=ExperimentalWarning")
        .arg(&server)
        .arg("--port")
        .arg("0")
        .current_dir(&server_dir)
        .env("GALAXY_FFMPEG", tools.join("ffmpeg.exe"))
        .env("GALAXY_FFPROBE", tools.join("ffprobe.exe"))
        .env("GALAXY_YTDLP", tools.join("yt-dlp.exe"))
        .env("GALAXY_TOOLS_DIR", &tools)
        .env("PATH", &path_env)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    logs.log(&format!(
        "spawning backend: {} {} --port 0 (cwd {})",
        node.display(),
        server.display(),
        server_dir.display()
    ));

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Could not start the bundled Node runtime.\n\n{}\n\n{e}",
            node.display()
        )
    })?;
    let stdout = match child.stdout.take() {
        Some(pipe) => pipe,
        None => {
            terminate_child(&mut child);
            return Err("The Node backend has no stdout pipe.".to_string());
        }
    };
    let stderr = match child.stderr.take() {
        Some(pipe) => pipe,
        None => {
            terminate_child(&mut child);
            return Err("The Node backend has no stderr pipe.".to_string());
        }
    };

    let (line_tx, line_rx) = mpsc::channel::<String>();
    let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

    {
        let logs = logs.clone();
        let stderr_tail = stderr_tail.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                logs.log(&format!("backend stderr: {line}"));
                if let Ok(mut tail) = stderr_tail.lock() {
                    if tail.len() >= 60 {
                        tail.remove(0);
                    }
                    tail.push(line);
                }
            }
        });
    }
    {
        let logs = logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                logs.log(&format!("backend stdout: {line}"));
                if line_tx.send(line).is_err() {
                    // Receiver is gone (startup finished); keep draining stdout so
                    // the child never blocks on a full pipe.
                }
            }
        });
    }

    let deadline = Instant::now() + READY_TIMEOUT;
    let mut port: Option<u16> = None;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match line_rx.recv_timeout(remaining) {
            Ok(line) => {
                if let Some(rest) = line.strip_prefix(READY_PREFIX) {
                    if let Ok(parsed) = rest.trim().parse::<u16>() {
                        port = Some(parsed);
                        break;
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    match port {
        Some(port) => Ok((child, port)),
        None => {
            terminate_child(&mut child);
            let tail = stderr_tail
                .lock()
                .map(|lines| lines.join("\n"))
                .unwrap_or_default();
            let detail = if tail.trim().is_empty() {
                "(the server printed no error output)".to_string()
            } else {
                tail
            };
            Err(format!(
                "The local Galaxy server did not start within {} seconds.\n\n{detail}",
                READY_TIMEOUT.as_secs()
            ))
        }
    }
}

fn fail(message: &str, logs: &Arc<LogSink>) -> ! {
    logs.log(&format!("FATAL: {message}"));
    let full = format!(
        "Galaxy Music Library could not start.\n\n{}\n\nLog file: {}",
        message,
        logs.path_display()
    );
    show_error_box(&full);
    std::process::exit(1);
}

#[cfg(windows)]
fn show_error_box(message: &str) {
    use std::os::windows::ffi::OsStrExt;
    let wide = |s: &str| -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let text = wide(message);
    let caption = wide(APP_TITLE);
    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONERROR: u32 = 0x0000_0010;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    const MB_TOPMOST: u32 = 0x0004_0000;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut std::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            utype: u32,
        ) -> i32;
    }
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            caption.as_ptr(),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST,
        );
    }
}

#[cfg(not(windows))]
fn show_error_box(message: &str) {
    eprintln!("{message}");
}

fn bounds_file() -> PathBuf {
    env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir)
        .join("GalaxyMusic")
        .join("mini-player.json")
}

fn load_mini_bounds() -> Option<(i32, i32)> {
    let raw = fs::read_to_string(bounds_file()).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    Some((value.get("x")?.as_i64()? as i32, value.get("y")?.as_i64()? as i32))
}

fn save_mini_bounds(x: i32, y: i32) {
    let path = bounds_file();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(path, format!("{{\"x\":{x},\"y\":{y}}}"));
}

/// Snaps a widget rectangle to the nearest work-area edge (within 24 px) and keeps it on screen.
fn snapped_mini_position(x: i32, y: i32, w: i32, h: i32, mx: i32, my: i32, mw: i32, mh: i32) -> (i32, i32) {
    let max_x = (mx + mw - w).max(mx);
    let max_y = (my + mh - h).max(my);
    let mut sx = x.clamp(mx, max_x);
    let mut sy = y.clamp(my, max_y);
    let threshold = 24;
    if (sx - mx).abs() <= threshold {
        sx = mx;
    } else if (sx - max_x).abs() <= threshold {
        sx = max_x;
    }
    if (sy - my).abs() <= threshold {
        sy = my;
    } else if (sy - max_y).abs() <= threshold {
        sy = max_y;
    }
    (sx, sy)
}

#[tauri::command]
fn open_mini_player(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("mini") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn hide_mini_player(window: tauri::WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn mini_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|error| error.to_string())
}

#[tauri::command]
fn mini_snap(window: tauri::WebviewWindow) {
    if let (Ok(pos), Ok(size), Ok(Some(monitor))) = (window.outer_position(), window.outer_size(), window.current_monitor()) {
        let monitor_pos = monitor.position();
        let monitor_size = monitor.size();
        let (x, y) = snapped_mini_position(
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
            monitor_pos.x,
            monitor_pos.y,
            monitor_size.width as i32,
            monitor_size.height as i32,
        );
        let _ = window.set_position(PhysicalPosition::new(x, y));
        save_mini_bounds(x, y);
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Galaxy", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Show mini player", true, None::<&str>)?;
    let play_pause = MenuItem::with_id(app, "play_pause", "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next track", true, None::<&str>)?;
    let previous = MenuItem::with_id(app, "previous", "Previous track", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide_mini", "Hide mini player to tray", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Galaxy", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &mini, &play_pause, &next, &previous, &hide, &quit])?;
    let mut builder = TrayIconBuilder::with_id("galaxy-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Galaxy Music Library");
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "mini" => {
                if let Some(window) = app.get_webview_window("mini") {
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    } else {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
            "hide_mini" => {
                if let Some(window) = app.get_webview_window("mini") {
                    let _ = window.hide();
                }
            }
            "quit" => app.exit(0),
            action => {
                let _ = app.emit("galaxy://media-command", action.to_string());
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn setup_mini_window(app: &tauri::App, main_url: &tauri::Url) -> tauri::Result<()> {
    let mini_url = tauri::Url::parse(&format!("{}/mini-player", main_url.as_str().trim_end_matches('/')))
        .unwrap_or_else(|_| main_url.clone());
    let window = WebviewWindowBuilder::new(app, "mini", WebviewUrl::External(mini_url))
        .title("Galaxy Mini Player")
        .inner_size(408.0, 178.0)
        .min_inner_size(360.0, 168.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
    if let Some((x, y)) = load_mini_bounds() {
        let _ = window.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = window.center();
    }
    Ok(())
}

#[cfg(windows)]
fn start_global_shortcuts(app: tauri::AppHandle) {
    use std::ffi::c_void;

    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt_x: i32,
        pt_y: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, modifiers: u32, vk: u32) -> i32;
        fn GetMessageW(msg: *mut Msg, hwnd: *mut c_void, min: u32, max: u32) -> i32;
    }

    const MOD_ALT: u32 = 0x0001;
    const MOD_CONTROL: u32 = 0x0002;
    const MOD_NOREPEAT: u32 = 0x4000;
    const VK_MEDIA_NEXT_TRACK: u32 = 0xB0;
    const VK_MEDIA_PREV_TRACK: u32 = 0xB1;
    const VK_MEDIA_PLAY_PAUSE: u32 = 0xB3;
    const VK_SPACE: u32 = 0x20;
    const VK_LEFT: u32 = 0x25;
    const VK_RIGHT: u32 = 0x27;
    const WM_HOTKEY: u32 = 0x0312;

    thread::spawn(move || {
        let bindings = [
            (1, MOD_NOREPEAT, VK_MEDIA_PLAY_PAUSE, "play_pause"),
            (2, MOD_NOREPEAT, VK_MEDIA_NEXT_TRACK, "next"),
            (3, MOD_NOREPEAT, VK_MEDIA_PREV_TRACK, "previous"),
            (4, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE, "play_pause"),
            (5, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_RIGHT, "next"),
            (6, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_LEFT, "previous"),
        ];
        unsafe {
            for (id, modifiers, vk, _) in bindings {
                RegisterHotKey(std::ptr::null_mut(), id, modifiers, vk);
            }
            let mut msg: Msg = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                if msg.message == WM_HOTKEY {
                    let id = msg.wparam as i32;
                    if let Some((_, _, _, action)) = bindings.iter().find(|(binding_id, ..)| *binding_id == id) {
                        let _ = app.emit("galaxy://media-command", *action);
                    }
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn start_global_shortcuts(_app: tauri::AppHandle) {
    // Global shortcuts and OS media keys are registered by the Windows shell. On Linux,
    // OS media keys still use the browser MediaSession handlers in the main window.
}

fn main() {
    let logs = LogSink::open();
    logs.log(&format!(
        "--- shell starting: v{} exe={:?} dev_mode={} ---",
        env!("CARGO_PKG_VERSION"),
        env::current_exe().ok(),
        is_dev_mode()
    ));

    let setup_logs = logs.clone();
    let built = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_mini_player,
            hide_mini_player,
            mini_start_dragging,
            mini_snap
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::Moved(_) if window.label() == "mini" => {
                if let Ok(pos) = window.outer_position() {
                    save_mini_bounds(pos.x, pos.y);
                }
            }
            WindowEvent::CloseRequested { api, .. } if window.label() == "mini" => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .setup(move |app| {
            let logs = setup_logs;
            let builder = |url: WebviewUrl| {
                WebviewWindowBuilder::new(app, "main", url)
                    .title(APP_TITLE)
                    .inner_size(1440.0, 920.0)
                    .min_inner_size(960.0, 640.0)
                    .resizable(true)
                    .center()
            };

            let (main_url, dev_mode) = if is_dev_mode() {
                let url = match app.config().build.dev_url.clone() {
                    Some(url) => url,
                    None => tauri::Url::parse("http://localhost:5173/").expect("dev url"),
                };
                logs.log(&format!("dev mode: opening {url:?}"));
                (url, true)
            } else {
                let runtime = match find_runtime_dir(app) {
                    Some(dir) => dir,
                    None => fail(
                        "The bundled runtime folder was not found.\n\nExpected a `runtime` directory next to the executable (or shipped as an app resource) containing node/node.exe, server/index.mjs and tools/bin/ffmpeg.exe.\n\nRun `node scripts/prepare-runtime.mjs` before building.",
                        &logs,
                    ),
                };
                logs.log(&format!("runtime dir: {}", runtime.display()));

                let (child, port) = match spawn_backend(&runtime, &logs) {
                    Ok(result) => result,
                    Err(message) => fail(&message, &logs),
                };
                app.manage(BackendState {
                    child: Mutex::new(Some(child)),
                });

                let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/"))
                    .expect("local server URL must parse");
                logs.log(&format!("backend ready: {url}"));
                (url, false)
            };

            if let Err(err) = builder(WebviewUrl::External(main_url.clone())).build() {
                if let Some(state) = app.try_state::<BackendState>() {
                    state.shutdown();
                }
                fail(
                    &format!("Could not open the Galaxy window.\n\n{err}"),
                    &logs,
                );
            }

            if !dev_mode {
                if let Err(err) = setup_mini_window(app, &main_url) {
                    logs.log(&format!("WARN: mini player window was not created: {err}"));
                }
            }
            match setup_tray(app) {
                Ok(()) => logs.log("tray icon ready"),
                Err(err) => logs.log(&format!("WARN: tray icon was not created: {err}")),
            }
            if !dev_mode {
                start_global_shortcuts(app.handle().clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match built {
        Ok(app) => app,
        Err(err) => {
            logs.log(&format!("FATAL: tauri build failed: {err}"));
            show_error_box(&format!("Galaxy Music Library could not start.\n\n{err}"));
            std::process::exit(1);
        }
    };

    app.run(move |handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            if let Some(state) = handle.try_state::<BackendState>() {
                state.shutdown();
            }
            logs.log("shell exiting");
        }
        _ => {}
    });
}
