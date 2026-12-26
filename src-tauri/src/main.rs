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

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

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

            if is_dev_mode() {
                let url = match app.config().build.dev_url.clone() {
                    Some(url) => WebviewUrl::External(url),
                    None => WebviewUrl::App("index.html".into()),
                };
                logs.log(&format!("dev mode: opening {url:?}"));
                if let Err(err) = builder(url).build() {
                    fail(
                        &format!("Could not open the Galaxy window.\n\n{err}"),
                        &logs,
                    );
                }
                return Ok(());
            }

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
            if let Err(err) = builder(WebviewUrl::External(url)).build() {
                if let Some(state) = app.try_state::<BackendState>() {
                    state.shutdown();
                }
                fail(
                    &format!("Could not open the Galaxy window.\n\n{err}"),
                    &logs,
                );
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
