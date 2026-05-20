from __future__ import annotations

import argparse
import os
import socket
import sys

import uvicorn


DATA_DIR_ENV = "GITHUB_EXPLAINER_DATA_DIR"


def _pick_free_port(host: str) -> int:
    # Bind to port 0 to let OS pick an available port, then close.
    # There is a tiny race, but acceptable for local desktop app usage.
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind((host, 0))
        return int(s.getsockname()[1])
    finally:
        s.close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="GitHub 项目解释器 - 本地后端服务入口（桌面版）")
    p.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    p.add_argument("--port", type=int, default=0, help="监听端口；0 表示自动选择空闲端口")
    p.add_argument(
        "--data-dir",
        default="",
        help=f"数据目录（用于 cache.db/config.local.json）。也可通过环境变量 {DATA_DIR_ENV} 传入。",
    )
    args = p.parse_args(argv)

    if args.data_dir:
        os.environ[DATA_DIR_ENV] = args.data_dir

    port = int(args.port)
    if port == 0:
        port = _pick_free_port(args.host)

    # 打印给桌面壳解析的端口（不要加多余前缀/日志）
    sys.stdout.write(f"PORT={port}\n")
    sys.stdout.flush()

    # 导入 app（会读取 DATA_DIR_ENV，并初始化 cache 路径）
    from app import app  # noqa: WPS433

    config = uvicorn.Config(app, host=args.host, port=port, log_level="info", access_log=False)
    server = uvicorn.Server(config)
    server.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

