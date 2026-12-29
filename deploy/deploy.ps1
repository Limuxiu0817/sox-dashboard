<#
.SYNOPSIS
  SOX Dashboard 后端云服务器一键部署脚本（Windows 版）
.DESCRIPTION
  打包 → 上传 → 解压 → 跑 init.sh → pip install → 等你手动登录 OpenD → 启 systemd → 启 pm2 → 配 Nginx → Certbot
.EXAMPLE
  # 在项目根目录执行（会交互式问 服务器IP / SSH用户 / 域名）：
  .\deploy\deploy.ps1
.EXAMPLE
  # 参数化执行（推荐）：
  .\deploy\deploy.ps1 -ServerIP 1.2.3.4 -Domain "api.yourdomain.com" -SSHUser root
.NOTES
  要求本机有 scp/ssh（Windows 10+ 默认自带 OpenSSH）。
  首次运行请先 ssh-keygen 生成密钥，或准备好密码（脚本会交互式问）。
#>

param(
  [string]$ServerIP,       # 必填：云服务器公网 IP
  [string]$Domain,         # 必填：域名（已 DNS 解析指向服务器）
  [string]$SSHUser = "root",
  [string]$SSHPort = "22",
  [string]$LocalZip = "$PSScriptRoot\..\sox-backend.zip"
)

$ErrorActionPreference = "Stop"
$ansiCyan  = [System.ConsoleColor]::Cyan
$ansiGreen = [System.ConsoleColor]::Green
$ansiYellow= [System.ConsoleColor]::Yellow
$ansiRed   = [System.ConsoleColor]::Red

function Step($n, $total, $label) {
  Write-Host ""
  Write-Host "========== [$n/$total] $label ==========" -ForegroundColor $ansiCyan
}
function Done() { Write-Host "   ✅ done" -ForegroundColor $ansiGreen }
function Warn($msg) { Write-Host "   ⚠️ $msg" -ForegroundColor $ansiYellow }
function Fail($msg) { Write-Host "   ❌ $msg" -ForegroundColor $ansiRed; exit 1 }

# ---------- 1. 参数校验 ----------
Step 1 9 "校验参数"
if (-not $ServerIP) { $ServerIP = Read-Host "请输入云服务器公网 IP (如 1.2.3.4)" }
if (-not $Domain)   { $Domain   = Read-Host "请输入域名 (如 api.example.com, 必须已 DNS 解析)" }
if (-not $ServerIP -or -not $Domain) { Fail "服务器 IP 和域名都不能空" }
Done
Write-Host "   Server : $SSHUser@${ServerIP}:$SSHPort"
Write-Host "   Domain : $Domain"

# ---------- 2. 打包 ----------
Step 2 9 "打包后端制品"
Remove-Item $LocalZip -ErrorAction SilentlyContinue
Compress-Archive -Path "server.js","index-closes.js","index-weights.js","index-constituents.js","etf-holdings.js","index-weights.json","listing-history.json","futu_fetch.py","futu_kline.py","futu_meta.py",
  "futu_top10.py","futu_service.py","constituents.json","ndx_constituents.json",
  "top10_constituents.json","ai_main_constituents.json","public","public/chart-features.js","data","deploy" `
  -DestinationPath $LocalZip -Force
$zipSize = [math]::Round((Get-Item $LocalZip).Length / 1KB, 1)
Write-Host "   Zip: $LocalZip ($zipSize KB)"
Done

# ---------- 3. 测试 SSH ----------
Step 3 9 "测试 SSH 连通性"
& ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=no `
  -p $SSHPort "$SSHUser@$ServerIP" "echo OK && hostname && uname -a" `
  2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "SSH 连不上 $SSHUser@$ServerIP，请先确认：IP/端口/密钥/防火墙" }
Done

# ---------- 4. 上传 ----------
Step 4 9 "上传 zip"
& scp -P $SSHPort $LocalZip "$SSHUser@$ServerIP`:$($LocalZip -replace '.*\\','')" `
  2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "scp 上传失败" }
Done

# ---------- 5. 解压 + init.sh ----------
Step 5 9 "解压 + 跑 init.sh"
$initCmd = @"
set -e
mkdir -p /opt/sox-dashboard
mv ~/sox-backend.zip /opt/sox-dashboard/ 2>/dev/null || mv ~/$(Split-Path $LocalZip -Leaf) /opt/sox-dashboard/
cd /opt/sox-dashboard
unzip -o sox-backend.zip && rm sox-backend.zip
bash deploy/init.sh
"@
& ssh -p $SSHPort "$SSHUser@$ServerIP" "bash -lc '$initCmd'" 2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "init.sh 执行失败，翻上面日志找原因" }
Done

# ---------- 6. pip install ----------
Step 6 9 "安装 Python 依赖"
& ssh -p $SSHPort "$SSHUser@$ServerIP" `
  "cd /opt/sox-dashboard && .venv/bin/pip install -r deploy/requirements.txt" `
  2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "pip install 失败" }
Done

# ---------- 7. Futu OpenD 首次登录（必须手动 TTY） ----------
Step 7 9 "Futu OpenD 首次交互式登录"
Write-Host @"

   ╔══════════════════════════════════════════════════════════════════════╗
   ║                                                                      ║
   ║  OpenD 首次登录必须在服务器上交互式执行，脚本代劳不了。              ║
   ║  请先执行下面命令并扫码登录：                                        ║
   ║                                                                      ║
   ║  ssh $SSHUser@$ServerIP -p $SSHPort                                  ║
   ║  cd /opt/futu-opend && ./FutuOpenD -lang=chs                          ║
   ║  手机富途牛牛 App → 扫码登录 → 看到 "API 服务已启动 127.0.0.1:11111" ║
   ║  然后 Ctrl+C 退出                                                    ║
   ║                                                                      ║
   ║  完成后回到本窗口按 Enter 继续；要取消直接关闭窗口。                ║
   ╚══════════════════════════════════════════════════════════════════════╝

"@ -ForegroundColor $ansiYellow
$null = Read-Host "完成 OpenD 首次登录后按 Enter 继续"

# ---------- 8. 启 systemd + PM2 ----------
Step 8 9 "启 Futu OpenD systemd + PM2"
& ssh -p $SSHPort "$SSHUser@$ServerIP" @"
set -e
# 启 systemd
systemctl enable futu-opend 2>/dev/null || true
systemctl restart futu-opend
sleep 2
systemctl status futu-opend --no-pager -l | head -n 15
echo '---'
# 启 Node
cd /opt/sox-dashboard
pm2 start deploy/ecosystem.config.js && pm2 save
sleep 3
pm2 logs sox-dashboard --lines 30 --nostream
"@ 2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "systemd/PM2 启动失败" }
Done

# ---------- 9. Nginx + Certbot ----------
Step 9 9 "Nginx + HTTPS (Certbot)"
& ssh -p $SSHPort "$SSHUser@$ServerIP" @"
set -e
cd /opt/sox-dashboard
sed -i 's/YOUR_DOMAIN/$Domain/g' deploy/nginx-sox-dashboard.conf
cp deploy/nginx-sox-dashboard.conf /etc/nginx/sites-available/sox-dashboard
ln -sf /etc/nginx/sites-available/sox-dashboard /etc/nginx/sites-enabled/
nginx -t
systemctl reload nginx
# Certbot（需要 DNS 已指向服务器）
certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email -d $Domain
"@ 2>&1 | ForEach-Object { Write-Host "   $_" }
if ($LASTEXITCODE -ne 0) { Fail "Nginx/Certbot 失败；如果是 DNS 还没生效，先配 DNS 再手动跑 certbot" }
Done

# ---------- 最终健康检查 ----------
Write-Host ""
Write-Host "================================================" -ForegroundColor $ansiGreen
Write-Host " 🎉 部署完成！健康检查 ..." -ForegroundColor $ansiGreen
Write-Host "================================================" -ForegroundColor $ansiGreen

& ssh -p $SSHPort "$SSHUser@$ServerIP" @"
echo '[API]  sox 接口:'
curl -s 'http://127.0.0.1:8787/api/data?index=sox' | head -c 200
echo ''
echo ''
echo '[Futu] OpenD 端口:'
ss -tlnp | grep 11111 || netstat -tlnp 2>/dev/null | grep 11111
echo ''
echo '[PM2] 进程状态:'
pm2 status
echo ''
echo '[Nginx]:'
systemctl is-active nginx
"@ 2>&1 | ForEach-Object { Write-Host "   $_" }

Write-Host ""
Write-Host "  下一步：" -ForegroundColor $ansiCyan
Write-Host "  1. 浏览器测试 HTTPS：https://$Domain/api/data?index=sox"
Write-Host "  2. 小程序 config.js → productionApiBase='https://$Domain'"
Write-Host "  3. 微信开发者后台 → 开发设置 → request 合法域名 加 https://$Domain"
Write-Host ""
