# 零点波动

个人数据轨迹观察与折线图记录。正式地址：<https://limuxiu.xyz/>

## 功能

- 费城半导体指数 SOX：30 只成分股
- 纳斯达克100指数 NDX：101 只成分股
- 全美股实时总市值前十五
- 盘前、盘中、盘后、夜盘、全天分时段排序
- 活跃时段约 1 秒刷新，休市自动降频
- 指数与个股分钟走势、VWAP、高低点、市值和板块分类
- SOX / NDX 成分股每 6 小时自动同步
- 微信小程序：`wechat-miniprogram/`
- 品牌头像：`brand/zero-point-wave-avatar.png`

## 运行结构

- 云端 Node.js 服务：`server.js`
- 云端 Futu OpenD：提供盘前、盘中、盘后、夜盘和分钟数据
- Nginx + HTTPS：对外提供 `limuxiu.xyz`
- PM2：开机自动启动 `sox-dashboard`
- Python 脚本：富途取数及主进程异常时的独立回退

## 本地检查

```powershell
node --check server.js
node --check public/app.js
node server.js
```

本地服务默认监听 `http://127.0.0.1:8787`。正式环境的数据来自云端，本机不需要再启动 Futu OpenD 或本地看板。

## 主要文件

- `public/`：网页前端
- `wechat-miniprogram/`：当前正式微信小程序源码
- `deploy/`：云服务器、Nginx、OpenD 和部署文档
- `data/`：行情快照缓存
- `constituents.json`、`ndx_constituents.json`、`top10_constituents.json`：当前指数名单

## 桌面入口

Windows 计划任务和桌面看板快捷方式直接打开正式网址。行情服务不依赖本机是否运行 Codex、Node 或 Futu OpenD。
