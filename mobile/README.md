# 零点波动 · Android 移动端 v1

独立预览应用，只读取 `https://limuxiu.xyz` 的公开行情接口，不改网站、服务端或微信小程序。

默认口径与网站一致：

- 数据源：Android APK 直连 `https://limuxiu.xyz`；浏览器预览默认走同源 `/api`，由 `preview-server.mjs` 只读转发。线上接口目前带 `Access-Control-Allow-Origin: *`，同源失败时网页会回退直连。
- 四个榜单：SOX / NDX / AI 主线 / 市值前十五
- 休市且默认「全天」时，主值使用官方收盘价 `regularClose`，涨跌相对 `regularPreClose`
- 休市状态胶囊统一显示 `回放 MM/DD`，没有日期时显示 `休市回放`
- 涨跌颜色默认绿涨红跌，可切换红涨绿跌

## 功能

1. 手势看盘：左右滑切换榜单、指数卡片机械刻度时间滑动条回看分时、走线 / K线切换、盘前/盘中/盘后/夜盘/全天与多日线、横屏全屏
2. 到价与异动提醒：上破/下破、涨跌幅阈值、短时急拉急跌，本地持久化 + 冷却 + 本地通知
3. 自选盯盘 + 板块热力图
4. 指数权重贡献排行（拉升 / 拖累）
5. 早晚盘/夜盘简报与深色分享卡片

## 本地预览

```powershell
cd mobile
npm install
npm test
npm run dev
```

浏览器打开 `http://127.0.0.1:4173`。可用查询参数直达页面：`?tab=heat`、`?tab=contrib`、`?tab=alerts`、`?tab=brief`、`?landscape=1`。

同源预览（推荐手机扫码前的本地验证）：

```powershell
cd mobile
npm run build
npm run preview:server
```

打开 `http://127.0.0.1:4180`。该服务托管 `dist/`，并把 `GET /api/*` 只读转发到 `https://limuxiu.xyz/api/*`。

## 构建 Android APK

需要 JDK 17+ 与 Android SDK（`platforms;android-35`、`build-tools;35.0.0`）。

```powershell
cd mobile
npm install
npm run build
npx cap add android   # 仅首次
npx cap sync android
npm run android:apk
```

调试包路径：

`mobile/android/app/build/outputs/apk/debug/app-debug.apk`

应用名「零点波动」，包名 `xyz.limuxiu.zeropointwave`。已声明网络权限和 Android 13+ 通知权限。

如果本机没有 Android SDK，可用 `mobile/.github/workflows/android-apk.yml` 在 GitHub Actions 里编译同一份工程。仓库根目录的工作流需要单独放到 `.github/workflows/` 才会被 GitHub 执行；本目录内保留完整可复制的 workflow 文件。

## 测试

```powershell
cd mobile
npm test
```

覆盖接口归一化、休市 `回放 MM/DD`、权重贡献、提醒冷却、热力图布局和简报生成。
