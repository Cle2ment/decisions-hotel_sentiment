# 启动酒店评论情感判断的可视化工作台（PowerShell 7）。
# 用法：双击仓库根目录 demo.cmd；或 pwsh -NoProfile -File code/scripts/start_visualization.ps1
# 两个服务分别在新窗口运行；关闭对应窗口即可停止。

param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false # 探针退出码 3 表示端口尚未监听
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$code = Join-Path $repo 'code'

function Get-InferenceHealth {
  try {
    return Invoke-RestMethod -Uri 'http://127.0.0.1:8766/health' -TimeoutSec 3
  } catch {
    return $null
  }
}

function Invoke-InferenceProbe {
  Push-Location -LiteralPath $code
  try {
    & uv run --offline python scripts/final_check.py --probe-worker --device cuda --cuda-graph | Out-Host
    return $LASTEXITCODE
  } finally {
    Pop-Location
  }
}

function Get-UiState {
  try {
    $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8765/' -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -eq 200 -and $response.Content -match '酒店评论情感判断') {
      return 'ready'
    }
    return 'occupied'
  } catch {
    return 'closed'
  }
}

function Open-InEdge {
  param([string]$Url)
  $candidates = @()
  if ($env:ProgramFiles) {
    $candidates += Join-Path $env:ProgramFiles 'Microsoft/Edge/Application/msedge.exe'
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates += Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
  }
  $edge = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if ($edge) {
    Start-Process -FilePath $edge -ArgumentList @('--new-window', $Url)
    return
  }
  Write-Warning '未找到 Microsoft Edge，改用系统默认浏览器打开。'
  Start-Process $Url
}

Write-Host "仓库目录: $repo"

$probeExit = Invoke-InferenceProbe
if ($probeExit -eq 3) {
  Write-Host '启动常驻推理服务（8766，CUDA Graph）...'
  $workerWindow = Start-Process pwsh -PassThru -ArgumentList @(
    '-NoProfile',
    '-Command',
    'uv run --offline python src/inference_service.py --device cuda --cuda-graph'
  ) -WorkingDirectory $code

  $deadline = (Get-Date).AddSeconds(120)
  $ready = $false
  while ((Get-Date) -lt $deadline) {
    if ($workerWindow.HasExited) {
      throw '推理服务启动窗口已退出，请检查启动命令与端口 8766。'
    }
    $health = Get-InferenceHealth
    if ($health.startup_error) {
      throw "推理服务加载失败: $($health.startup_error)"
    }
    if ($health.ready -eq $true) {
      $ready = $true
      break
    }
    Start-Sleep -Seconds 2
  }
  if (-not $ready) {
    throw '推理服务在 120 秒内未就绪，请查看新窗口中的错误日志。'
  }
  if ((Invoke-InferenceProbe) -ne 0) {
    throw '新启动的 worker 未通过封版校验，不启动界面；请检查以上错误。'
  }
} elseif ($probeExit -eq 0) {
  Write-Host '推理服务已通过封版校验，复用现有服务。'
} else {
  throw "已有 worker 未通过封版检查（探针退出码 $probeExit），不启动界面；不会自动停止已有进程。"
}

$uiState = Get-UiState
if ($uiState -eq 'ready') {
  Write-Host '界面服务已在运行，复用现有实例。'
} elseif ($uiState -eq 'occupied') {
  throw '端口 8765 已被其他程序占用，且不是本工作台；请先释放端口。'
} else {
  Write-Host '启动界面服务（8765）...'
  $uiWindow = Start-Process pwsh -PassThru -ArgumentList @(
    '-NoProfile',
    '-Command',
    'uv run --offline python ../visualization/server.py'
  ) -WorkingDirectory $code

  $deadline = (Get-Date).AddSeconds(60)
  $uiReady = $false
  while ((Get-Date) -lt $deadline) {
    if ($uiWindow.HasExited) {
      throw '界面服务启动窗口已退出，请检查端口 8765 和启动日志。'
    }
    $state = Get-UiState
    if ($state -eq 'ready') {
      $uiReady = $true
      break
    }
    if ($state -eq 'occupied') {
      throw '端口 8765 已被其他程序占用，且不是本工作台；请先释放端口。'
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $uiReady) {
    throw '界面服务在 60 秒内未就绪，请查看新窗口中的错误日志。'
  }
}

Write-Host ''
Write-Host '工作台地址: http://127.0.0.1:8765'
Write-Host 'CLI 验证: cd code; uv run python scripts/predict_remote.py --input ../data/sample_input.csv --mode sample'
if (-not $NoBrowser) {
  Open-InEdge 'http://127.0.0.1:8765'
} else {
  Write-Host '已跳过浏览器打开（-NoBrowser）。'
}
