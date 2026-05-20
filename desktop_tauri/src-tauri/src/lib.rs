use std::{
  fs,
  io::{BufRead, BufReader},
  net::TcpStream,
  path::PathBuf,
  process::{Child, Command, Stdio},
  sync::{Arc, Mutex},
  thread,
  time::Duration,
};

use tauri::{AppHandle, Emitter, Manager};

const DATA_DIR_ENV: &str = "GITHUB_EXPLAINER_DATA_DIR";
const BACKEND_EXE_NAME: &str = "github_explainer_backend.exe";

#[derive(Default)]
struct BackendState {
  url: Mutex<Option<String>>,
  child: Mutex<Option<Child>>,
}

#[tauri::command]
fn get_backend_url(state: tauri::State<Arc<BackendState>>) -> Option<String> {
  state.url.lock().ok().and_then(|x| x.clone())
}

fn find_backend_exe(app: &AppHandle) -> Option<PathBuf> {
  // 1) Release: <exe_dir>/resources/backend/github_explainer_backend.exe
  if let Ok(exe) = std::env::current_exe() {
    if let Some(dir) = exe.parent() {
      let p = dir.join("resources").join("backend").join(BACKEND_EXE_NAME);
      if p.exists() {
        return Some(p);
      }
    }
  }

  // 2) Dev: <project>/src-tauri/resources/backend/github_explainer_backend.exe
  // CARGO_MANIFEST_DIR -> .../desktop_tauri/src-tauri
  let dev_p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    .join("resources")
    .join("backend")
    .join(BACKEND_EXE_NAME);
  if dev_p.exists() {
    return Some(dev_p);
  }

  // 3) Fallback: from resource dir (tauri copies resources in dev too)
  if let Ok(resource_dir) = app.path().resource_dir() {
    let p = resource_dir.join("backend").join(BACKEND_EXE_NAME);
    if p.exists() {
      return Some(p);
    }
  }

  None
}

fn ensure_data_dir(app: &AppHandle) -> Option<PathBuf> {
  let base = app.path().app_data_dir().ok()?;
  let dir = base.join("github_explainer");
  let _ = fs::create_dir_all(&dir);
  Some(dir)
}

fn start_backend(app: AppHandle, state: Arc<BackendState>) {
  thread::spawn(move || {
    let data_dir = match ensure_data_dir(&app) {
      Some(p) => p,
      None => return,
    };

    let backend_exe = match find_backend_exe(&app) {
      Some(p) => p,
      None => {
        let _ = app.emit("backend-error", "未找到后端程序（backend.exe）");
        return;
      }
    };

    let child = match Command::new(&backend_exe)
      .arg("--host")
      .arg("127.0.0.1")
      .arg("--port")
      .arg("0")
      .env(DATA_DIR_ENV, &data_dir)
      .stdout(Stdio::piped())
      .stderr(Stdio::null())
      .spawn()
    {
      Ok(c) => c,
      Err(e) => {
        let _ = app.emit("backend-error", format!("启动后端失败：{e}"));
        return;
      }
    };

    // Save child for shutdown
    if let Ok(mut lock) = state.child.lock() {
      *lock = Some(child);
    }

    // Read stdout to find PORT=xxxx
    let port = {
      let stdout = match state
        .child
        .lock()
        .ok()
        .and_then(|mut g| g.as_mut().and_then(|c| c.stdout.take()))
      {
        Some(s) => s,
        None => {
          let _ = app.emit("backend-error", "读取后端输出失败");
          return;
        }
      };

      let mut port: Option<u16> = None;
      let reader = BufReader::new(stdout);
      for line in reader.lines().flatten() {
        if let Some(x) = line.strip_prefix("PORT=") {
          if let Ok(p) = x.trim().parse::<u16>() {
            port = Some(p);
            break;
          }
        }
      }
      port
    };

    let port = match port {
      Some(p) => p,
      None => {
        let _ = app.emit("backend-error", "后端未返回端口信息");
        return;
      }
    };

    let url = format!("http://127.0.0.1:{port}/");

    let mut ok = false;
    for _ in 0..30 {
      thread::sleep(Duration::from_millis(200));
      if TcpStream::connect(("127.0.0.1", port)).is_ok() {
        ok = true;
        break;
      }
    }
    if !ok {
      let _ = app.emit("backend-error", "后端启动超时");
      return;
    }

    if let Ok(mut lock) = state.url.lock() {
      *lock = Some(url.clone());
    }
    let _ = app.emit("backend-ready", url);
  });
}

fn stop_backend(state: &BackendState) {
  if let Ok(mut lock) = state.child.lock() {
    if let Some(mut c) = lock.take() {
      let _ = c.kill();
    }
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(Arc::new(BackendState::default()))
    .plugin(tauri_plugin_opener::init())
    .invoke_handler(tauri::generate_handler![get_backend_url])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      let app_handle = app.handle().clone();
      let shared_state = app.state::<Arc<BackendState>>().inner().clone();
      start_backend(app_handle, shared_state);
      Ok(())
    })
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { .. } = event {
        // Best-effort: stop backend
        let s = window.app_handle().state::<Arc<BackendState>>().clone();
        stop_backend(&s);
      }
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
