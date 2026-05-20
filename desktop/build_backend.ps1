$ErrorActionPreference = "Stop"

# 在本目录执行：
#   pwsh -File .\desktop\build_backend.ps1
#
# 产物：
#   .\desktop\dist\github_explainer_backend.exe

$root = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $root ".venv\Scripts\python.exe"

if (!(Test-Path $venvPy)) {
  throw "未找到 venv：$venvPy。请先在项目根目录创建 .venv 并安装依赖。"
}

& $venvPy -m pip install --upgrade pip | Out-Null
& $venvPy -m pip install pyinstaller | Out-Null

$spec = Join-Path $PSScriptRoot "pyinstaller_backend.spec"
& $venvPy -m PyInstaller --noconfirm --clean $spec

