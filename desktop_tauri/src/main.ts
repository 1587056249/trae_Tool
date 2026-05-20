import "./style.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <div style="max-width:680px;margin:64px auto;padding:24px;background:#0b1220;border:1px solid rgba(255,255,255,.08);border-radius:14px;">
    <div style="font-size:18px;font-weight:650;">GitHub 项目解释器</div>
    <div style="margin-top:10px;color:rgba(255,255,255,.7);line-height:1.6;">
      正在启动本地服务，请稍候…
    </div>
    <div id="err" style="display:none;margin-top:12px;color:#ff6b6b;"></div>
    <div style="margin-top:14px;color:rgba(255,255,255,.55);font-size:12px;">
      如果启动较慢：首次运行可能需要初始化缓存。
    </div>
  </div>
`;

function showErr(msg: string) {
  const el = document.getElementById("err")!;
  el.style.display = "block";
  el.textContent = msg;
}

async function redirectIfReady() {
  try {
    const url = await invoke<string | null>("get_backend_url");
    if (url) {
      window.location.href = url;
      return true;
    }
  } catch (e: any) {
    // ignore
  }
  return false;
}

listen<string>("backend-ready", (evt) => {
  const url = evt.payload;
  if (url) window.location.href = url;
});

listen<string>("backend-error", (evt) => {
  showErr(String(evt.payload || "后端启动失败"));
});

// also try once on load
redirectIfReady();
