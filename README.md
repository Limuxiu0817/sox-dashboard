# 零点波动

个人数据轨迹观察与折线图记录。正式地址：<https://limuxiu.xyz/>

## 功能

- 费城半导体指数 SOX、纳斯达克 100 指数 NDX 和 AI 主线
- 全美股实时总市值前十五
- 盘前、盘中、盘后、夜盘、全天分时段排序
- 活跃时段约 1 秒刷新，休市自动降频
- 指数与个股分钟走势、VWAP、高低点、市值和板块分类
- SOX / NDX 自动同步官方成分股与指数权重，四个榜单支持按占比排序
- 微信小程序：`wechat-miniprogram/`
- 品牌头像：`brand/zero-point-wave-avatar.png`

## 运行结构

- 云端 Node.js 服务：`server.js`
- 云端 Futu OpenD：提供盘前、盘中、盘后、夜盘和分钟数据
- Nginx + HTTPS：对外提供 `limuxiu.xyz`
- PM2：开机自动启动 `sox-dashboard`
- Python 脚本：富途取数及主进程异常时的独立回退

## 网站端成分股与占比

`/api/data?index=sox|ndx|ai|top10` 和手动刷新接口在 `stocks[]` 中提供 `indexWeight`（份额，0 到 1）与 `indexWeightPct`（百分数，0 到 100）。保留时间字段和 SOX / NDX 的 `weight`。接口不提前舍入，页面按原始值排序并显示两位小数，逐项显示值之和可能因舍入略偏离 100%。

- SOX 和 NDX 使用与指数撮合相同的全指数权重。表头提示权重来源和日期，纯估算时在表头标明。
- AI 主线在公开成分股中等权分配。
- 市值前十五按本榜单中有效美元市值之和计算。没有有效市值的股票两项均为 `null`，页面显示 `--`，升降序均排在最后。

`indexWeightMeta` 返回权重来源 `weightSource`、GIW 开盘权重交易日或 ETF 持仓日期 `weightDate`、名单来源 `constituentSource`、名单最近同步时间 `constituentsUpdatedAt`、最近检查时间 `lastCheckedAt`、成分数 `constituentCount` 与实际参与计算的数量 `weightedCount`。顶层 `constituentsSyncError` 仅记录名单同步错误。

### SOX / NDX 自动同步

启动时读取 `data/sox_official_weights.json` 和 `data/ndx_official_weights.json`，兼容旧权重缓存。服务在后台立即请求 Nasdaq Global Index Watch 的 `WeightingData` 开盘表（SOD）。通常每 4 小时检查一次，美东交易日 09:00 至 10:00 每 15 分钟检查一次，GIW 请求限时 1.8 秒。

名单校验要求代码合法且唯一、公司名完整、返回的总条数与实际一致。名单缩短时必须有总条数。SOX 允许 25 到 35 只，至少与当前名单重合 20 只。NDX 允许 95 到 108 只，至少重合 70 只。通过校验的名单立即生效，即使 GIW 只提供 `Name` 和 `Symbol`。

每个指数的名单和权重写入同一个临时文件后原子替换。没有有效 GIW 权重时先保存名单，随后写入通过校验的 ETF 权重。名单交易日、更新时间、权重生效日与持仓日期分别记录。名单、权重和快照异常按指数和类别分别限频，每 15 分钟最多告警一次。静态文件保留中文名称和行业等展示信息，新增股票采用官方英文名和 `US.<代码>`。调仓时立即刷新富途行情并清理受影响的合成曲线缓存，保留官方分时与收盘价。

### SOX / NDX 权重来源

指数分时和收盘数据优先使用官方行情。需要合成时，按以下顺序选取权重。

1. 优先使用 GIW 的完整开盘权重，要求各项为正、合计与 100% 相差不超过 0.1 个百分点，并排除全部相同的占位值。
2. GIW 权重缺失或无效时，同一轮请求 CompaniesMarketCap 的 [SOXQ](https://companiesmarketcap.com/invesco-phlx-semiconductor-etf/holdings/) 或 [QQQ](https://companiesmarketcap.com/invesco-qqq-trust/holdings/) 持仓页，限时 4 秒。按持仓日期和代码提取 `aria-valuenow`，缺失时读百分比文本。剔除现金等非成分项后，至少匹配 85% 的股票，匹配项原始合计须在 80% 到 105% 之间。调仓时把剩余份额按新增成分的总市值分配，未知市值取已知均值，全部未知则均分。没有剩余份额时每只先补 0.01 个百分点。最后整体归一化，来源注明新股估算补齐。
3. 取数失败时沿用与当前名单匹配的有效快照。每个指数最多保留 24 份，按生效交易日选择，权重日期不得超过目标日或早于目标日 7 个自然日以上。
4. 使用富途行情或本地快照中的 `marketCap` 估算修正市值权重。有效市值覆盖至少 90% 的静态权重时，用已知市值和对应份额估算少量缺失值。SOX 按排名执行 12%、10%、8% 和其余各 4% 的上限，按比例重新分配超额。TSM 的全球市值用跟踪基金的份额限制，降低存托凭证口径差异。NDX 先按公司检查单一公司 24% 和大于 4.5% 的公司合计 48% 两道门槛，触发时分别调整到 20% 和 40%。Alphabet 总市值只计一次，再按静态比例拆回 GOOGL 和 GOOG。证券层面应用年度 15% / 14% 和前五合计 40% / 38.5% 规则。估算缺少官方调整股数及完整的调仓历史，与实际每日权重会有偏差。
5. 市值不足时使用 `index-weights.json`。历史回放有对应的归档时，优先于当前市值选用交易日前最近的跟踪基金持仓。早于全部归档时用最早一份。新增股票暂用被替换股票的份额。跟踪基金持仓只作近似，不能当作 Nasdaq 官方发布的指数权重。

静态表取自 Invesco SOXQ 和 QQQ 的公开持仓，在以下归档的 `api/invesco/funds/{SOXQ,QQQ}/holdings/001.json` 中按网站名单提取 `Weight`，剔除现金等项目后分别归一化。日期是持仓收盘日，可核对同目录的 `meta.json`。

- [2026-11-25](https://github.com/daggerok/Invesco/tree/2c70fdba5d703b3c6f89ca301655848e51f7294c/api/invesco/funds)
- [2026-12-04](https://github.com/daggerok/Invesco/tree/caf7589f9f3c77cc816b2e68b2ce894670245d1e/api/invesco/funds)
- [2026-12-11](https://github.com/daggerok/Invesco/tree/7787e0866c2834529930e86435e29c1b36d7a1c7/api/invesco/funds)
- [2026-12-17](https://github.com/daggerok/Invesco/tree/413848be46731765f30ccd22ffd61c893b3b35d1/api/invesco/funds)

每个美股交易日从前一晚夜盘开始。快照和限流历史请求共用当日全指数权重，各自按首批有效成员锁定篮子。每只股票的收益率乘以它在篮子中的归一化权重，再求和。尚未报价时按基准价计，之后缺分钟沿用上一笔。盘后改用当日常规盘收盘价为基准。日篮子的成员和权重随分时快照保存。调仓或 GIW、ETF 权重更新时重建受影响的篮子。多日请求按权重优先取最多 12 只，`estimatedCoverage` 代表右端交易日实际篮子占全指数的份额，`estimatedCoverageByDate` 给出各日覆盖率。

运行 `node test/index-constituents.js` 检查调仓、快照恢复与异常响应，运行 `node test/etf-holdings.js` 检查仅有名单时的同步、ETF 解析及调仓补齐，运行 `node test/weight-column.js` 检查四个榜单的接口、格式和排序。运行 `node test/index-weights.js` 可检查权重、缓存、接口和历史跟踪误差。回放使用仓库内 2026-11-27 的分钟数据，仅用前一交易日指数收盘作基准，无目标日收盘校准。对相同股票和分钟比较等权、加权曲线与指数分时的平均绝对误差。样本只覆盖该日的一小段盘中行情。

## 个股上市以来高低价

富途快照高低有效时沿用原口径。快照无效时先查 OpenD 日 K，再尝试 Nasdaq 和 Yahoo。日 K 会带回实际覆盖日期。已知上市日期时，起点过晚的历史必须先补齐才能写入 `data/all_time_meta.json`。图表及日 K 缓存每 7 天重新检查，失败后等 10 分钟再试。启动及请求时均检查旧缓存，无需手动删除快照。

ASML 使用美元日内高低价，只调整拆合股。`listing-history.json` 汇总了 [1995-03-15 至 2021-07-19 的 6,633 根未复权日 K](https://github.com/josadark/django_bcoin/blob/acc3cf77c443a9532f8dbf440dc37a5c5c042085/static/images/Crypto/ASML.csv)。按 [拆合股记录](https://github.com/brandonchandler26/dmwp-research/blob/4362f2c1249ec6e9a173046bae5605d3f3d76f84/data/actions/ASML.json) 的生效日分段，核对 [2007、2012 年合股比例](https://github.com/jeffrey82221/twstock_api/blob/799c47dbad3d387a4886f70cf907609611685f94/app/us_price_events.csv)。每段从 `start` 当天到下一段开始前，记录 `Low` 最小值及日期、`High` 最大值和交易日数。`shares` 是当日生效的 [新股数, 旧股数]，只换算此前的价格。上市日最低价为 `19.50 / (2 × 2 × 3 × 8/9 × 77/100) ≈ 2.374188`。只看 2007-10-01 以来会得到 2008-11-20 的 `12.64 / 0.77 ≈ 16.416`。

LRCX 同样只按拆合股调整。Lam 于 1984-05-11 在 Nasdaq 上市，Yahoo 日线从 1984-05-04 开始。拆股为 1993-09-16 的 3:2、2000-03-17 的 3:1 和 2024-10-03 的 10:1。未复权分段最低价依次为 `3`、`8.375`、`6.63`、`56.32`，上市以来最低价为 `3 / (1.5 × 3 × 10) ≈ 0.066667`，出现在 1990-08-23。只看 OpenD 自 2006-12-14 起的日 K 会得到 `0.94`。Nasdaq 官方历史图从 1990-01-02 起，已包含该低点，但仍短于上市覆盖。

线上只读取分段汇总。OpenD 返回的日 K 不全或不可用时，可用与归档重叠的行情补齐近期数据。只有归档时保留实际截止日期，并继续重试。上市日期未知时，起点更晚的来源不能覆盖已缓存或归档中更早的历史区间，但仍可用更新的截止日期或新的最高/最低价扩展该区间。若再发生拆合股，需按上述方法更新归档及比例，保证外部图表回退也使用新的股本口径。运行 `node test/history-low.js` 和富途虚拟环境中的 `python -m unittest test.futu_history_range` 检查。

## 网站端指数分时和日收盘价

网站按美东交易日检查盘中分时。相邻五分钟内的价格跳变上限为 NDX 3.5%、SOX 5.5%，按最长连续片段向两端清洗。对昨收或已知收盘价的偏离上限分别为 8%、14%。东方财富回退数据还要核对交易日期、更新时间和独立的指数价位。旧的 `data/index_trend_snapshots.json.gz` 在加载和保存时都会清洗，无需删除快照。遇到异常开盘点时从首个可信分钟开始展示。

日收盘价优先取 Nasdaq GIW 的 `HistoryChartData`（3.5 秒超时）。按 UTC 零点读取交易日标签，保留原始收盘精度，只接纳美东常规盘已结束的交易日。最近 12 个已收盘交易日有缺口时，依次用东方财富日 K（2.5 秒）、新浪美股日 K、Yahoo、Nasdaq API（各 2.2 秒）补齐。东方财富的分时、快照和日 K 共用 SOX `251.SOX` 与纳斯达克 100 `100.NDX100`。网站不再调用富途 OpenD 的美股指数日 K。

启动时先读 `data/index_daily_closes.json`，每个指数最多保留 60 个交易日，更新时原子替换文件。缺失时 1 分钟后可重试。单个来源失败和全部尝试后仍有缺口时输出 `[指数日收盘价]` 告警，按指数和来源分别限频，每 5 分钟最多一次。图表可按成分股收益估算缺失值，估算值不会写入日收盘价缓存。

SOX / NDX 的规范多日曲线缓存在内存中，并原子写入 `data/index_canonical_multiday.json.gz`。启动时先加载该文件。缓存过期、美东日期切换或超过 30 分钟空闲后，`/api/index-kline` 先返回上一份可用曲线，再在后台用完整重试和较长上游超时重建。真正冷启动时前台最多等待约 1.5–2.5 秒，然后回退到已缓存的成分股历史或分钟快照。服务每分钟检查一次，在过期前预刷新 `full`、`pre`、`post`、`overnight` 和 `regular`。

运行 `node test/index-trend-quality.js`、`node test/index-daily-closes.js` 和 `node test/index-kline-cache.js` 可检查分时快照、回退、重启、多日校准和冷缓存快速返回。富途虚拟环境中可运行 `python -m unittest test.futu_index_daily` 检查 OpenD 调用参数。

## 本地检查

```powershell
node --check server.js
node --check index-closes.js
node --check index-constituents.js
node --check etf-holdings.js
node --check index-weights.js
node --check public/app.js
node server.js
```

本地服务默认监听 `http://127.0.0.1:8787`。正式环境的数据来自云端，本机不需要再启动 Futu OpenD 或本地看板。

## 主要文件

- `public/`：网页前端
- `wechat-miniprogram/`：当前正式微信小程序源码
- `deploy/`：云服务器、Nginx、OpenD 和部署文档
- `data/`：行情快照缓存
- `constituents.json`、`ndx_constituents.json` 提供基础名单和展示信息，`top10_constituents.json` 与 `ai_main_constituents.json` 保存市值榜和 AI 主线名单

## 桌面入口

Windows 计划任务和桌面看板快捷方式直接打开正式网址。行情服务不依赖本机是否运行 Codex、Node 或 Futu OpenD。
