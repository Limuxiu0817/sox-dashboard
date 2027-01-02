# 零点波动 · 独立桌面客户端 v2 预览

这是「零点波动」的独立 Electron 桌面终端，只读取正式行情接口，不改动网站、小程序或云端服务。

默认数据源：`https://limuxiu.xyz`  
本地开发可在设置里改成：`http://127.0.0.1:8787`

## Windows 本地运行

```powershell
cd desktop
npm install
npm start
```

## 运行测试

```powershell
cd desktop
npm test
```

## 打包 Windows 便携版 / 安装包

```powershell
cd desktop
npm install
npm run build:win
```

产物在 `desktop/dist/`：

- `零点波动-2.0.0-preview-portable.exe`：免安装便携版
- `零点波动-2.0.0-preview-setup.exe`：NSIS 安装包

Linux / macOS 也可 `npm start` 运行同一套代码；当前安装包目标优先 Windows x64。

## 桌面能力

- 无边框标题栏、四榜单导航、指数 KPI、分时 / 多日曲线、可排序成分股表、右侧个股面板
- 系统托盘、迷你盯盘浮窗、全局快捷键
- 异动与到价提醒：价格上破/下破、涨跌幅阈值、短时急拉/急跌；本地持久化规则与触发日志，系统通知 + 应用内提示，带冷却时间
- 自选盯盘与板块热力图，成分股表和个股面板可一键星标
- 指数权重贡献排行：按 `indexWeight × 涨跌幅` 展示拉升 / 拖累
- 早晚盘 / 夜盘盯盘简报与深色行情分享卡片，可复制文字、复制图片或导出 PNG
- 设置保存在 Electron `userData`：接口地址、默认榜单、涨跌颜色、关闭到托盘、置顶、刷新间隔、窗口位置

## 快捷键

- `Ctrl+Shift+Z`：显示 / 隐藏主窗口
- `Ctrl+Shift+M`：切换迷你盯盘
- `Ctrl+R`：立即刷新
- `←` / `→`：切换四大榜单
- `F`：主走势图放大盯盘，`Esc` 退出
- 主图与个股图支持十字准星查价

## 休市口径

与网站 `public/app.js` 保持一致：

- 休市且查看默认「全天」时，主数值使用官方常规盘收盘价 `regularClose`，涨跌相对 `regularPreClose`
- 休市角标统一显示 `回放 MM/DD`；没有日期时显示 `休市回放`

## 说明

本客户端只做行情展示，不构成投资建议。
