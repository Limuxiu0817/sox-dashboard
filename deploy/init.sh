#!/usr/bin/env bash
# sox-dashboard 云服务器初始化脚本（目标：Ubuntu 22.04 LTS / Debian 12）
# 用法（在云服务器 root 下执行）：bash init.sh
# 脚本不会自动重启系统服务，每一步都提示当前在做什么，失败会停。
set -euo pipefail

APP_DIR="/opt/sox-dashboard"
echo "=============================================="
echo " SOX Dashboard 后端 · 云服务器初始化"
echo " 目标目录: $APP_DIR"
echo "=============================================="

# ----------------------------- 1. 系统包 -----------------------------
echo
echo "[1/7] 更新 apt 索引 & 安装系统依赖 ..."
apt-get update -y
apt-get install -y curl gnupg ca-certificates git unzip build-essential
apt-get install -y nginx certbot python3-certbot-nginx
apt-get install -y python3 python3-pip python3-venv

# ----------------------------- 2. Node.js 20 -----------------------------
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v)" != v20* ]]; then
  echo "[2/7] 安装 Node.js 20（NodeSource 官方源）..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
else
  echo "[2/7] Node.js 20 已就绪：$(node -v)"
fi

echo "      → npm: $(npm -v)"

# ----------------------------- 3. PM2 -----------------------------
if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/7] 全局安装 PM2 ..."
  npm install -g pm2
else
  echo "[3/7] PM2 已就绪：$(pm2 -v)"
fi

# ----------------------------- 4. 应用目录 -----------------------------
echo "[4/7] 创建应用目录结构 ..."
mkdir -p "$APP_DIR"/{data,public}
# data/*.json 是运行时缓存，不入库。data/*.json.gz 是随仓库提交的启动快照。目录需要写权限。
touch "$APP_DIR"/data/.gitkeep
chown -R www-data:www-data "$APP_DIR"

# ----------------------------- 5. Python 虚拟环境 -----------------------------
echo "[5/7] 创建 Python venv ..."
VENV_DIR="$APP_DIR/.venv"
python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/pip" install --upgrade pip
"$VENV_DIR/bin/pip" install -r "$APP_DIR/deploy/requirements.txt" \
  || { echo "  ⚠️ requirements.txt 尚未解压，稍后手动执行：";
       echo "     cd $APP_DIR && .venv/bin/pip install -r deploy/requirements.txt"; }

# ----------------------------- 6. Nginx 基础配置 -----------------------------
echo "[6/7] Nginx 基础配置 ..."
cp "$APP_DIR/deploy/nginx-sox-dashboard.conf" \
   /etc/nginx/sites-available/sox-dashboard 2>/dev/null \
  || echo "  ⚠️ nginx 配置尚未上传，稍后手动："
echo "     cp $APP_DIR/deploy/nginx-sox-dashboard.conf /etc/nginx/sites-available/"
echo "     # 替换 YOUR_DOMAIN 后："
echo "     ln -s /etc/nginx/sites-available/sox-dashboard /etc/nginx/sites-enabled/"
echo "     nginx -t && systemctl reload nginx"

# ----------------------------- 7. Futu OpenD 下载 -----------------------------
OPEND_DIR="/opt/futu-opend"
mkdir -p "$OPEND_DIR"
if [[ ! -f "$OPEND_DIR/FutuOpenD" ]]; then
  echo "[7/8] 下载 Futu OpenD（Ubuntu x86_64）..."
  curl -fsSL -o "$OPEND_DIR/opend.tar.gz" \
    "https://www.futunn.com/download/fetch-lasted-link?name=opend-ubuntu" \
    || { echo "  ⚠️ 官方链接下载失败，手动去 https://www.futunn.com/download/openAPI 下载 Ubuntu 版，scp 到 $OPEND_DIR/opend.tar.gz"; }
  if [[ -f "$OPEND_DIR/opend.tar.gz" ]]; then
    cd "$OPEND_DIR"
    tar xzf opend.tar.gz && rm opend.tar.gz
    # 官方 tar 包通常再套一层版本目录，把运行所需文件提升到 OPEND_DIR。
    opend_bin="$(find "$OPEND_DIR" -type f -name FutuOpenD | head -n 1)"
    if [[ -n "$opend_bin" ]]; then
      opend_run_dir="$(dirname "$opend_bin")"
      cp -f "$opend_run_dir"/FutuOpenD "$opend_run_dir"/AppData.dat "$opend_run_dir"/FutuOpenD.xml "$OPEND_DIR"/ 2>/dev/null || true
      cp -f "$opend_run_dir"/lib*.so* "$OPEND_DIR"/ 2>/dev/null || true
      chmod +x "$OPEND_DIR/FutuOpenD"
    fi
  fi
fi
# 拷贝最小化配置模板（如果 deploy/ 已解压）
if [[ -f "$APP_DIR/deploy/FutuOpenD.xml" ]]; then
  cp "$APP_DIR/deploy/FutuOpenD.xml" "$OPEND_DIR/FutuOpenD.xml"
fi
if [[ -f "$APP_DIR/deploy/futu-opend.service" ]]; then
  cp "$APP_DIR/deploy/futu-opend.service" /etc/systemd/system/futu-opend.service
  systemctl daemon-reload || true
fi
echo "     → OpenD 目录：$OPEND_DIR"
echo "     → ⚠️ 首次交互式登录见 deploy/FUTU-OPEND.md 第四节"

# ----------------------------- 8. PM2 开机自启 -----------------------------
echo "[8/8] PM2 开机自启 ..."
if ! pm2 startup systemd -u root --hp /root 2>&1 | grep -q "already configured"; then
  pm2 startup systemd -u root --hp /root || true
fi
echo "     → 稍后上传制品后，pm2 start deploy/ecosystem.config.js && pm2 save"

# ----------------------------- 后续步骤 -----------------------------
cat <<'EOF'

============================================
 下一步（按顺序做）
============================================

 1. 在本地打包后端制品：
    Remove-Item sox-backend.zip -ErrorAction SilentlyContinue
    Compress-Archive -Path "server.js","index-closes.js","index-weights.js","index-constituents.js","etf-holdings.js","index-weights.json","listing-history.json","futu_*.py","constituents.json",
      "ndx_constituents.json","top10_constituents.json","ai_main_constituents.json",
      "public","public/chart-features.js","data","deploy" -DestinationPath "sox-backend.zip" -Force

 2. 上传 & 解压到云服务器：
    scp sox-backend.zip root@YOUR_SERVER_IP:/opt/
    ssh root@YOUR_SERVER_IP
    mkdir -p /opt/sox-dashboard && mv /opt/sox-backend.zip /opt/sox-dashboard/
    cd /opt/sox-dashboard && unzip -o sox-backend.zip && rm sox-backend.zip

 3. 执行本初始化脚本：
    cd /opt/sox-dashboard && bash deploy/init.sh

 4. Python 依赖（venv 已建）：
    cd /opt/sox-dashboard && .venv/bin/pip install -r deploy/requirements.txt

 5. Futu OpenD 首次交互式登录（唯一必须手动 TTY 的环节）：
    cd /opt/futu-opend && ./FutuOpenD -lang=chs
    用富途牛牛 App 扫码登录一次（会记住密码）
    详细步骤 + systemd 守护进程：deploy/FUTU-OPEND.md 第四节

 6. 启动 OpenD 守护进程：
    systemctl enable --now futu-opend
    systemctl status futu-opend     # 确认 active (running)

 7. 启动 Node：
    cd /opt/sox-dashboard && pm2 start deploy/ecosystem.config.js && pm2 save
    pm2 logs sox-dashboard         # 确认日志出现「看板已启动」。活跃时段约 1 秒刷新，夜盘 1.5 秒，休市 10 秒

 8. 域名 & HTTPS：
    # 先把 nginx-sox-dashboard.conf 里的 YOUR_DOMAIN 替换成真实域名
    cp deploy/nginx-sox-dashboard.conf /etc/nginx/sites-available/sox-dashboard
    ln -sf /etc/nginx/sites-available/sox-dashboard /etc/nginx/sites-enabled/
    nginx -t && systemctl reload nginx
    certbot --nginx -d YOUR_DOMAIN

 9. 小程序接口地址：
    wechat-miniprogram/config.js 的 productionApiBase 设为 "https://你的域名"
    微信开发者后台 → 开发设置 → request 合法域名 加 https://你的域名

 详细指引（含故障排查）见：deploy/FUTU-OPEND.md

EOF
