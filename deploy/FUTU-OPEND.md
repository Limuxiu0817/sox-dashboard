# Futu OpenD · 云服务器完整部署指引

> Futu OpenD 是官方行情网关二进制程序（不是 pip 包），你本地 `futu-api` Python SDK 就是连它。
> 它监听本地 TCP 端口（默认 11111），server.js 里 `FUTU_HOST=127.0.0.1 FUTU_PORT=11111` 指向它。
> **关键点**：OpenD 首次启动必须**交互式登录一次**（输入富途账号 + 密码，选择"记住密码"），之后才能以 systemd/PM2 守护进程跑。

---

## 一、官方二进制 vs Rust 替代

| 维度 | 官方 Futu OpenD (C++) | futu-opend-rs (Rust 社区版) |
|---|---|---|
| 官网 | https://openapi.futunn.com | https://futuapi.com |
| 下载 | 从富途下载页自动重定向 | curl GitHub release |
| 稳定性 | 官方维护，跟随 SDK 版本 | 活跃维护，社区驱动 |
| 首次登录 | 必须交互式（账号密码 + 扫码） | 同左 |
| 与 futu-api 兼容 | ✅ 原生 | ✅ 协议层兼容 |
| 进程管理 | 自带守护进程，`-no_monitor=1` 关 | 需 systemd/pm2 |
| **推荐** | ⭐ **优先用这个** —— 官方，不出兼容坑 | 官方下载失败时的备用 |

本文默认走**官方二进制**路径，文末附 Rust 替代的一行命令。

---

## 二、下载（两条等价命令，任选其一）

> 链接是富途官方重定向，会指向最新版本的 tar.gz，版本号每次不同所以 `curl -L` 要带重定向。

```bash
# 路径 A：富途官方下载页给的一键链接（推荐，版本自动追最新）
mkdir -p /opt/futu-opend && cd /opt/futu-opend
curl -L -o opend.tar.gz "https://www.futunn.com/download/fetch-lasted-link?name=opend-ubuntu"

# 路径 B：去富途下载页手动点 Ubuntu 下载按钮，拿到 .tar.gz 后 scp 上来
# https://www.futunn.com/download/openAPI
```

下载后解压：
```bash
cd /opt/futu-opend
tar xzf opend.tar.gz
rm opend.tar.gz

# 解压后目录里应该有：
# FutuOpenD          (主程序)
# Appdata.dat        (行情数据包，不能丢)
# FutuOpenD.xml      (配置文件)
# fixrun.sh / 其他脚本
ls -la
```

给执行权限（有时候解压出来没带）：
```bash
chmod +x FutuOpenD
```

---

## 三、配置 FutuOpenD.xml（最简）

解压后 `FutuOpenD.xml` 里默认值就能跑，但 server.js 需要的就三个字段。下面是**最小化配置**，直接覆盖原文件：

```bash
cat > /opt/futu-opend/FutuOpenD.xml << 'EOF'
<?xml version="1.0" encoding="UTF-8" ?>
<futuOpenD>
    <ip>127.0.0.1</ip>
    <api_port>11111</api_port>
    <lang>chs</lang>
    <log_level>info</log_level>
    <auto_hold_quote_right>1</auto_hold_quote_right>
</futuOpenD>
EOF
```

字段说明：

| 字段 | 值 | 为什么 |
|---|---|---|
| `ip` | `127.0.0.1` | 只让本机 server.js 连接；**不要设 0.0.0.0**，否则交易接口被暴露 |
| `api_port` | `11111` | server.js 默认读这个端口，ecosystem.config.js 里 `FUTU_PORT=11111` |
| `lang` | `chs` | 日志中文，排错更方便 |
| `auto_hold_quote_right` | `1` | 行情权限被手机 App 踢走时自动抢回（OpenD 常驻服务器，你不会在手机上看行情） |

> 高级用户才需要关心：交易端口、WebSocket、RSA 加密、行情推送频率。本项目只用**行情接口**（`get_market_snapshot` / `get_subscribe` / `get_history_kline`），交易接口没用到，所以 **RSA 私钥完全不用配**。

---

## 四、首次交互式登录（⚠️ 必须在服务器 TTY 里做）

这步是整条链路唯一**不能脚本化**的环节——OpenD 需要你在服务器上实际打字输入账号密码，然后它会把凭据加密存到本地，下次才能 `-login_by_remember=1` 自动启动。

### 4.1 登录方式选择

| 方式 | 什么时候用 | 命令 |
|---|---|---|
| 富途牛牛账号 | 你在富途开户的那个账号 | 输入 8 位以上数字账号 |
| 手机号登录 | 国内常用 | 输入 `+86 你的手机号` |
| 富途 App 扫码 | 最安全，推荐 | 启动后显示二维码，用富途牛牛 App 扫码授权 |

### 4.2 开始登录

```bash
cd /opt/futu-opend
./FutuOpenD -lang=chs
```

启动后你会看到类似：
```
FutuOpenD v10.12.x  build xxxxx
==================================
请输入登录帐号（输入 Q 退出）:
> 
```

建议用**扫码登录**（最省事、不容易输错）：
1. 打开手机上的**富途牛牛** App
2. 底部"我的" → 右上角扫图标
3. 扫服务器屏幕上的二维码
4. App 上确认授权

登录成功后 OpenD 会打印：
```
登录成功
正在初始化行情权限...
API 服务已启动：127.0.0.1:11111
WebSocket 服务未启用
```

### 4.3 验证 server.js 能连上

新开一个 SSH 窗口，在服务器上测试端口：
```bash
nc -zv 127.0.0.1 11111
# 应该返回 "succeeded" 或 "open"
```

或者直接跑 server.js：
```bash
cd /opt/sox-dashboard
node server.js &
sleep 3
curl -s "http://127.0.0.1:8787/api/data?index=sox" | head -c 200
# 能看到 {"futuConnected":true,"stocks":[... 就对了
```

### 4.4 把 OpenD 变成守护进程（systemd）

Ctrl+C 停掉刚才手动跑的 OpenD，然后创建 systemd unit：

```bash
cat > /etc/systemd/system/futu-opend.service << 'EOF'
[Unit]
Description=Futu OpenD Market Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/futu-opend
ExecStart=/opt/futu-opend/FutuOpenD -login_by_remember=1 -lang=chs -no_monitor=1
Restart=on-failure
RestartSec=5
User=root
LimitNOFILE=8192

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable futu-opend     # 开机自启
systemctl start futu-opend     # 立即启动

# 查看状态
systemctl status futu-opend

# 查看日志（Ctrl+C 退出）
journalctl -u futu-opend -f
```

> **`-no_monitor=1`** 这个参数很关键——关掉 OpenD 自己的守护进程（默认会 fork 两次），让 systemd 管它，否则 systemd 会误判进程状态。

### 4.5 常见登录失败排查

| 现象 | 原因 | 解决 |
|---|---|---|
| "账号或密码错误" | 输错密码 / 有安全锁 | 富途 App → 设置 → 安全中心 → 解锁后重试 |
| "登录设备受限" | 新服务器 IP 被风控 | 富途 App 扫码登录最容易绕过 |
| "已在其他设备登录" | 你手机上的 App 正在用这个账号 | 手机 App 退出登录再重试，或接受"权限被抢后自动回抢"（xml 里配了 auto_hold_quote_right=1） |
| 启动后直接退出没日志 | FutuOpenD.xml 里 `api_port` 被别的程序占了 | `ss -tlnp | grep 11111` 查一下 |

---

## 五、（备选）futu-opend-rs Rust 版本

如果官方链接下载不下来、或二进制在服务器上跑崩（GLIBC 版本不兼容之类的），可以换这个 Rust 实现——API 协议层完全兼容，server.js + futu-api 不用改：

```bash
# 一行装（当前最新版 v1.8.7，去 https://futuapi.com 查更新）
mkdir -p /opt/futu-opend && cd /opt/futu-opend
curl -LO https://futuapi.com/releases/rs-v1.8.7/futu-opend-rs-1.8.7-linux-x86_64.tar.gz
curl -LO https://futuapi.com/releases/rs-v1.8.7/futu-opend-rs-1.8.7-linux-x86_64.tar.gz.sha256
sha256sum -c futu-opend-rs-*.sha256
tar xzf futu-opend-rs-*.tar.gz
chmod +x futu-opend
./futu-opend login   # 同样交互式登录一次
./futu-opend start   # 守护进程启动（自带 daemon）
```

Rust 版的 systemd unit 模板：
```bash
cat > /etc/systemd/system/futu-opend-rs.service << 'EOF'
[Unit]
Description=futu-opend-rs
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/futu-opend
ExecStart=/opt/futu-opend/futu-opend serve --listen 127.0.0.1:11111
Restart=on-failure
RestartSec=5
User=root

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now futu-opend-rs
```

---

## 六、整体启动顺序（服务器首次上线 checklist）

```
1. bash deploy/init.sh                  # 装 Node/PM2/Python venv/Nginx/Certbot
2. 下载 + 解压 OpenD（第二节）          # curl -L https://www.futunn.com/download/fetch-lasted-link?name=opend-ubuntu
3. 写 FutuOpenD.xml（第三节）          # ip=127.0.0.1, api_port=11111
4. ./FutuOpenD 首次交互式登录（第四节） # 用富途 App 扫码
5. systemctl enable --now futu-opend    # 变成守护进程
6. cd /opt/sox-dashboard && pm2 start deploy/ecosystem.config.js && pm2 save
7. pm2 logs sox-dashboard               # 观察是否 "SOX/NDX 看板已启动"
8. nginx + certbot（原 deploy/init.sh 步骤）
9. 小程序接口地址在 wechat-miniprogram/config.js 的 productionApiBase，设为 https://你的域名
10. 微信开发者后台 → request 合法域名 加 https://你的域名
```

---

## 七、运行时故障定位

| 现象 | 命令 | 看什么 |
|---|---|---|
| OpenD 挂了 | `systemctl status futu-opend` | active / failed |
| OpenD 连不上 Futu 服务器 | `journalctl -u futu-opend --since "10 min ago"` | 有没有 "network timeout" / "socket reset" |
| 服务器重启后 OpenD 没自动起来 | `systemctl is-enabled futu-opend` | 返回 enabled 才对 |
| server.js 报 futuConnected:false | `nc -zv 127.0.0.1 11111` + `systemctl status futu-opend` | 端口通了但 futuOpenD 没数据 → OpenD 被踢了 |
| 被踢行情权限 | 翻日志里有没有 "quote permission robbed" | `auto_hold_quote_right=1` 应该能自动抢回 |

---

## 八、更新 OpenD

富途 OpenD 每次有新版本（比如 futu-api SDK 升级要求）时：
```bash
systemctl stop futu-opend
cd /opt/futu-opend
curl -L -o opend-new.tar.gz "https://www.futunn.com/download/fetch-lasted-link?name=opend-ubuntu"
tar xzf opend-new.tar.gz
rm opend-new.tar.gz
# FutuOpenD.xml 是独立文件，不会被覆盖，不用重配置
# 如果版本差异大可能要重新交互式登录一次：
# ./FutuOpenD -lang=chs
systemctl start futu-opend
```
