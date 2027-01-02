const http = require('http');
const { createDailyCloses } = require('./index-closes');
const {
  lastSeedDate, fallbackWeights, adaptWeights, validatedWeights, modifiedWeights, boardWeights, rankedMembers, weightCoverage
} = require('./index-weights');
const {
  GIW_SOURCE, GIW_WEIGHT_SOURCE, parseGiw, mergeConstituents, loadSnapshot, saveSnapshot
} = require('./index-constituents');
const { fetchInvescoWeights, fetchEtfWeights } = require('./etf-holdings');
const fs = require('fs');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const stream = require('stream');
const { execFile, spawn, spawnSync } = require('child_process');
const { StringDecoder } = require('string_decoder');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshots.json');
const NDX_SNAPSHOT_FILE = path.join(DATA_DIR, 'ndx_snapshots.json');
const TOP10_SNAPSHOT_FILE = path.join(DATA_DIR, 'top10_snapshots.json');
const AI_SNAPSHOT_FILE = path.join(DATA_DIR, 'ai_snapshots.json');
const ALL_TIME_META_FILE = path.join(DATA_DIR, 'all_time_meta.json');
const MINUTE_SNAPSHOT_FILE =
  process.env.MINUTE_SNAPSHOT_FILE || path.join(DATA_DIR, 'minute_snapshots.json.gz');
const INDEX_TREND_SNAPSHOT_FILE =
  process.env.INDEX_TREND_SNAPSHOT_FILE || path.join(DATA_DIR, 'index_trend_snapshots.json.gz');
const INDEX_DAILY_CLOSE_FILE = process.env.INDEX_DAILY_CLOSE_FILE ||
  (process.env.SOX_SKIP_LISTEN === '1' ? null : path.join(DATA_DIR, 'index_daily_closes.json'));
const INDEX_CANONICAL_FILE = process.env.INDEX_CANONICAL_FILE ||
  (process.env.SOX_SKIP_LISTEN === '1' ? null : path.join(DATA_DIR, 'index_canonical_multiday.json.gz'));
const INDEX_PRECLOSE_FILE = path.join(DATA_DIR, 'index_previous_close.json');
const INDEX_YEAR_RANGE_FILE = path.join(DATA_DIR, 'index_year_range.json');
const CONSTITUENTS_FILE = path.join(ROOT, 'constituents.json');
const NDX_CONSTITUENTS_FILE = path.join(ROOT, 'ndx_constituents.json');
const TOP10_CONSTITUENTS_FILE = path.join(ROOT, 'top10_constituents.json');
const AI_CONSTITUENTS_FILE = path.join(ROOT, 'ai_main_constituents.json');
const FUTU_SCRIPT = path.join(ROOT, 'futu_fetch.py');
const FUTU_KLINE_SCRIPT = path.join(ROOT, 'futu_kline.py');
const FUTU_META_SCRIPT = path.join(ROOT, 'futu_meta.py');
const FUTU_TOP10_SCRIPT = path.join(ROOT, 'futu_top10.py');
const FUTU_SERVICE_SCRIPT = path.join(ROOT, 'futu_service.py');
// FUTU_PYTHON 查找优先级：
//   1. 环境变量（PM2 ecosystem 里注入，生产环境用这个）
//   2. 平台默认路径（Windows / Unix 分开）
//   3. 根目录 venv（本地开发时的 fallback）
function buildFutuPythonCandidates() {
  const env = process.env.FUTU_PYTHON;
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';
  const cands = [];
  if (env) cands.push(env);
  if (isWin) {
    cands.push('python');
    cands.push('python3');
    cands.push(path.join(ROOT, '.venv', 'Scripts', 'python.exe'));
    cands.push(path.join(ROOT, 'venv', 'Scripts', 'python.exe'));
  } else {
    // Linux / macOS
    cands.push('python3');
    cands.push('python');
    cands.push('/usr/bin/python3');
    cands.push('/usr/local/bin/python3');
    cands.push(path.join(ROOT, '.venv', 'bin', 'python'));
    cands.push(path.join(ROOT, 'venv', 'bin', 'python'));
  }
  // 在 Unix 上过滤掉 Windows 风格绝对路径（跨平台垃圾肯定不存在）；Windows 上保留 C:\ 路径
  const valid = cands.filter((c) => {
    if (!c) return false;
    if (!isWin && /^[A-Za-z]:/.test(c)) return false;
    return true;
  });
  return valid;
}
const FUTU_PYTHON_CANDIDATES = buildFutuPythonCandidates();
const FUTU_PYTHON =
  // 1) 环境变量无条件优先（PM2 生产注入，或本地手动设）
  process.env.FUTU_PYTHON ||
  // 2) 真实存在的绝对路径（如 /usr/bin/python3、或 .venv/bin/python）
  FUTU_PYTHON_CANDIDATES.find((c) => c.includes('/') && fs.existsSync(c)) ||
  FUTU_PYTHON_CANDIDATES.find((c) => c.includes('\\') && fs.existsSync(c)) ||
  // 3) PATH 命令名（python3 / python，让 spawn 自己解析）
  FUTU_PYTHON_CANDIDATES.find((c) => !c.includes('/') && !c.includes('\\')) ||
  // 4) 兜底第一个
  FUTU_PYTHON_CANDIDATES[0];

const PORT = Number(process.env.PORT || 8787);
const REFRESH_MS = Number(process.env.REFRESH_MS || 1000);
const REQUEST_TIMEOUT_MS = 12000;
const FUTU_HOST = process.env.FUTU_HOST || '127.0.0.1';
const FUTU_PORT = Number(process.env.FUTU_PORT || 11111);
const INDEX_CONSTITUENT_SYNC_MS = 4 * 60 * 60 * 1000;
const TOP_MARKET_CAP_LIMIT = 15;
const WEIGHT_TIMEOUT_MS = 1800;
const INDEX_WEIGHTING_URL = 'https://indexes.nasdaqomx.com/Index/WeightingData';
const FALLBACK_CONSTITUENTS = [
  ['NVDA', '英伟达'],
  ['AVGO', '博通'],
  ['MU', '美光科技'],
  ['ASML', '阿斯麦'],
  ['MRVL', '迈威尔科技'],
  ['AMAT', '应用材料'],
  ['TSM', '台积电'],
  ['LRCX', '泛林集团'],
  ['KLAC', '科磊'],
  ['AMD', '美国超微公司'],
  ['ADI', '亚德诺'],
  ['TXN', '德州仪器'],
  ['INTC', '英特尔'],
  ['QCOM', '高通'],
  ['MPWR', 'Monolithic Power Systems'],
  ['NXPI', '恩智浦'],
  ['TER', '泰瑞达'],
  ['COHR', 'Coherent'],
  ['ALAB', 'Astera Labs'],
  ['CRDO', 'Credo Technology'],
  ['MCHP', '微芯科技'],
  ['ARM', 'Arm Holdings'],
  ['ON', '安森美半导体'],
  ['GFS', 'GlobalFoundries'],
  ['ENTG', '英特格'],
  ['MTSI', 'MACOM Technology'],
  ['LSCC', '莱迪思半导体'],
  ['SITM', 'SiTime'],
  ['TSEM', 'Tower半导体'],
  ['Q', 'Qnity Electronics']
].map(([symbol, name]) => ({ symbol, name }));

const FALLBACK_NDX_CONSTITUENTS = [
  ['TER', '泰瑞达'],
  ['SPCX', 'SpaceX'],
  ['MPWR', 'Monolithic Power Systems'],
  ['ARM', 'Arm Holdings'],
  ['RKLB', 'Rocket Lab'],
  ['TSLA', '特斯拉'],
  ['NBIS', 'Nebius'],
  ['TXN', '德州仪器'],
  ['DASH', 'DoorDash'],
  ['LITE', 'Lumentum'],
  ['MCHP', '微芯科技'],
  ['CSCO', '思科'],
  ['AVGO', '博通'],
  ['KLAC', '科磊'],
  ['ASML', '阿斯麦'],
  ['ADI', '亚德诺'],
  ['AMD', '美国超微公司'],
  ['LRCX', '泛林集团'],
  ['LIN', '林德气体'],
  ['AMAT', '应用材料'],
  ['CSX', 'CSX运输'],
  ['MNST', '怪物饮料'],
  ['NXPI', '恩智浦'],
  ['PANW', 'Palo Alto Networks'],
  ['GOOG', '谷歌-C'],
  ['MRVL', '迈威尔科技'],
  ['GOOGL', '谷歌-A'],
  ['SHOP', 'Shopify'],
  ['QCOM', '高通'],
  ['CRWD', 'CrowdStrike'],
  ['NVDA', '英伟达'],
  ['ODFL', 'Old Dominion Freight'],
  ['AMZN', '亚马逊'],
  ['FER', 'Ferrovial SE'],
  ['FTNT', '飞塔信息'],
  ['ABNB', '爱彼迎'],
  ['XEL', '埃克西尔能源'],
  ['CRWV', 'CoreWeave'],
  ['TMUS', 'T-Mobile US'],
  ['MAR', '万豪酒店'],
  ['FAST', '快扣'],
  ['AAPL', '苹果'],
  ['MSFT', '微软'],
  ['MDLZ', '亿滋'],
  ['BKR', 'Baker Hughes'],
  ['MELI', 'Mercado Libre'],
  ['EXC', '埃克斯龙电力'],
  ['COST', '好市多'],
  ['GEHC', 'GE HealthCare Technologies'],
  ['HONA', 'Honeywell Aerospace'],
  ['ADSK', '欧特克'],
  ['META', 'Meta Platforms'],
  ['DDOG', 'Datadog'],
  ['CCEP', '可口可乐欧洲太平洋'],
  ['PEP', '百事可乐'],
  ['CDNS', '铿腾电子'],
  ['IDXX', '爱德士'],
  ['HON', '霍尼韦尔'],
  ['REGN', '再生元制药公司'],
  ['WMT', '沃尔玛'],
  ['MRNA', '莫德纳'],
  ['SNPS', '新思科技'],
  ['AEP', '美国电力'],
  ['ORLY', '奥莱利'],
  ['SBUX', '星巴克'],
  ['PCAR', '帕卡'],
  ['CPRT', 'Copart'],
  ['MSTR', 'Strategy'],
  ['WDAY', 'Workday'],
  ['VRTX', '福泰制药'],
  ['FANG', 'Diamondback Energy'],
  ['TTWO', 'Take-Two互动软件'],
  ['PYPL', 'PayPal'],
  ['CEG', 'Constellation Energy'],
  ['INTC', '英特尔'],
  ['CMCSA', '康卡斯特'],
  ['INTU', '财捷'],
  ['PLTR', 'Palantir'],
  ['BKNG', 'Booking Holdings'],
  ['DXCM', '德康医疗'],
  ['AMGN', '安进'],
  ['KDP', 'Keurig Dr Pepper'],
  ['NFLX', '奈飞'],
  ['CTAS', '信达思'],
  ['PDD', '拼多多'],
  ['ADBE', 'Adobe'],
  ['ALAB', 'Astera Labs'],
  ['TRI', '汤森路透'],
  ['GILD', '吉利德科学'],
  ['PAYX', '沛齐'],
  ['ROP', '儒博'],
  ['MU', '美光科技'],
  ['AXON', 'Axon Enterprise'],
  ['ISRG', '直觉外科公司'],
  ['ROST', '罗斯百货'],
  ['ADP', '自动数据处理'],
  ['SNDK', '闪迪'],
  ['APP', 'Applovin'],
  ['ALNY', '阿里拉姆制药'],
  ['STX', '希捷科技'],
  ['WDC', '西部数据']
].map(([symbol, name]) => ({ symbol, name }));

const FALLBACK_TOP10_CONSTITUENTS = [
  ['AAPL', '苹果'],
  ['MSFT', '微软'],
  ['NVDA', '英伟达'],
  ['GOOGL', '谷歌-A'],
  ['GOOG', '谷歌-C'],
  ['AMZN', '亚马逊'],
  ['SPCX', 'SpaceX'],
  ['TSM', '台积电'],
  ['AVGO', '博通'],
  ['META', 'Meta Platforms'],
  ['TSLA', '特斯拉'],
  ['ANT', 'Anthropic'],
  ['LLY', '礼来'],
  ['BRK.A', '伯克希尔-A'],
  ['BRK.B', '伯克希尔-B']
].map(([symbol, name]) => ({ symbol, name }));

function normalizeHongKongCode(value) {
  return String(value || '')
    .replace(/^HK\./i, '')
    .replace(/\.HK$/i, '')
    .replace(/\D/g, '')
    .padStart(5, '0');
}

function futuCodeForSymbol(symbol) {
  const raw = String(symbol || '').trim().toUpperCase();
  if (raw.startsWith('HK.')) return `HK.${normalizeHongKongCode(raw)}`;
  if (raw.endsWith('.HK') || /^\d{1,5}$/.test(raw)) {
    return `HK.${normalizeHongKongCode(raw)}`;
  }
  return `US.${raw.replace(/^US\./i, '')}`;
}

function marketForSymbol(symbol) {
  return futuCodeForSymbol(symbol).startsWith('HK.') ? 'HK' : 'US';
}

const AI_SECTOR_DEFS = [
  {
    key: 'compute',
    name: '算力芯片与半导体设备',
    symbols: ['NVDA', 'AMD', 'AVGO', 'ARM', 'TSM', 'AMAT', 'LRCX', 'KLAC']
  },
  {
    key: 'storage',
    name: '存储',
    symbols: ['MU', 'SNDK', 'WDC', 'STX', 'SKHY']
  },
  {
    key: 'optical',
    name: '光通信与网络互联',
    symbols: ['LITE', 'COHR', 'AAOI', 'MRVL', 'CRDO', 'ANET']
  },
  {
    key: 'infra',
    name: '算力基建与云服务',
    symbols: ['CRWV', 'IREN', 'NBIS', 'MSFT', 'AMZN', 'GOOGL', 'ORCL', 'SPCX']
  },
  {
    key: 'models',
    name: '大模型',
    symbols: ['ANT', '02513.HK', '00100.HK']
  }
];

const AI_PUBLIC_SYMBOLS = new Set(
  AI_SECTOR_DEFS.flatMap((sector) => sector.symbols)
);

const AI_COMPANY_NAMES = {
  NVDA: '英伟达',
  AMD: '美国超微公司',
  AVGO: '博通',
  ARM: 'Arm Holdings',
  TSM: '台积电',
  AMAT: '应用材料',
  LRCX: '泛林集团',
  KLAC: '科磊',
  MU: '美光科技',
  SNDK: '闪迪',
  WDC: '西部数据',
  STX: '希捷科技',
  SKHY: 'SK海力士',
  LITE: 'Lumentum',
  COHR: 'Coherent',
  AAOI: '应用光电',
  MRVL: '迈威尔科技',
  CRDO: 'Credo',
  ANET: 'Arista Networks',
  CRWV: 'CoreWeave',
  IREN: 'IREN',
  NBIS: 'Nebius',
  MSFT: '微软',
  AMZN: '亚马逊',
  GOOGL: '谷歌-A',
  ORCL: '甲骨文',
  SPCX: 'SpaceX',
  ANT: 'Anthropic',
  '02513.HK': '智谱',
  '00100.HK': 'MiniMax'
};

const FALLBACK_AI_CONSTITUENTS = AI_SECTOR_DEFS.flatMap((sector) =>
  sector.symbols.map((symbol) => ({
    symbol,
    name: AI_COMPANY_NAMES[symbol] || symbol,
    sector: sector.name,
    sectorKey: sector.key,
    category: sector.name,
    market: marketForSymbol(symbol),
    public: AI_PUBLIC_SYMBOLS.has(symbol)
  }))
);

const CATEGORY_BY_SYMBOL = {
  NVDA: 'GPU/AI芯片',
  AAPL: '消费电子',
  MSFT: '软件/云计算',
  GOOGL: '互联网/云计算',
  GOOG: '互联网/云计算',
  AMZN: '电商/云计算',
  META: '社交媒体/广告',
  SPCX: '航天/科技',
  ANT: '人工智能',
  TSLA: '汽车/新能源',
  LLY: '生物制药',
  'BRK.A': '综合控股',
  'BRK.B': '综合控股',
  WMT: '零售',
  JPM: '银行/金融',
  SKHY: '半导体存储',
  V: '支付/金融科技',
  MA: '支付/金融科技',
  ORCL: '软件/云计算',
  XOM: '能源',
  JNJ: '医疗健康',
  PG: '消费用品',
  HD: '家居零售',
  COST: '零售',
  NFLX: '流媒体',
  BAC: '银行/金融',
  AVGO: '通信/ASIC芯片',
  MU: '存储',
  ASML: '半导体设备',
  MRVL: '通信/存储芯片',
  AMAT: '半导体设备',
  TSM: '晶圆代工',
  LRCX: '半导体设备',
  KLAC: '半导体设备',
  AMD: 'CPU/GPU芯片',
  ADI: '模拟/电源芯片',
  TXN: '模拟芯片',
  INTC: 'CPU芯片',
  QCOM: '移动通信芯片',
  MPWR: '电源管理芯片',
  NXPI: '汽车/模拟芯片',
  TER: '半导体测试设备',
  COHR: '光模块',
  ALAB: '互联芯片',
  CRDO: '互联芯片',
  MCHP: '微控制器/模拟芯片',
  ARM: '芯片IP/设计',
  ON: '功率半导体',
  GFS: '晶圆代工',
  ENTG: '半导体材料',
  MTSI: '射频/模拟芯片',
  LSCC: 'FPGA芯片',
  SITM: '时钟/模拟芯片',
  TSEM: '晶圆代工',
  Q: '半导体其他',
  SPCX: '航天/卫星',
  RKLB: '航天/火箭',
  TSLA: '汽车/新能源',
  NBIS: 'AI云计算',
  DASH: '外卖配送',
  LITE: '光模块',
  CSCO: '通信/网络设备',
  LIN: '工业气体',
  CSX: '铁路运输',
  MNST: '饮料',
  PANW: '网络安全',
  GOOG: '互联网/云计算',
  GOOGL: '互联网/云计算',
  SHOP: '电商/软件',
  CRWD: '网络安全',
  ODFL: '物流运输',
  AMZN: '电商/云计算',
  FER: '基础设施/公路',
  FTNT: '网络安全',
  ABNB: '旅游/住宿',
  XEL: '公用事业',
  CRWV: 'AI云计算',
  TMUS: '通信运营商',
  MAR: '酒店旅游',
  FAST: '工业分销',
  AAPL: '消费电子',
  MSFT: '软件/云计算',
  MDLZ: '食品',
  BKR: '能源设备',
  MELI: '电商',
  EXC: '公用事业',
  COST: '零售',
  GEHC: '医疗器械',
  HONA: '航空/国防',
  ADSK: '工业软件',
  META: '社交媒体/广告',
  DDOG: '软件/AI基础设施',
  CCEP: '饮料',
  PEP: '食品饮料',
  CDNS: 'EDA软件',
  IDXX: '动物医疗',
  HON: '工业制造',
  REGN: '生物科技',
  WMT: '零售',
  WBD: '娱乐媒体',
  SNPS: 'EDA软件',
  AEP: '公用事业',
  ORLY: '汽车后市场零售',
  SBUX: '餐饮零售',
  PCAR: '汽车制造',
  CPRT: '汽车拍卖/电商',
  MSTR: '软件/比特币',
  WDAY: '企业软件',
  VRTX: '生物科技',
  FANG: '能源',
  TTWO: '游戏娱乐',
  PYPL: '支付/金融科技',
  CEG: '公用事业/核能',
  CMCSA: '通信/媒体',
  INTU: '财务软件',
  PLTR: '数据软件/国防',
  BKNG: '旅游预订',
  DXCM: '医疗器械',
  AMGN: '生物科技',
  KDP: '饮料',
  NFLX: '流媒体',
  CTAS: '企业服务',
  PDD: '电商',
  ADBE: '创意软件',
  TRI: '信息/专业服务',
  GILD: '生物科技',
  PAYX: '薪酬服务',
  ROP: '工业软件/制造',
  AXON: '公共安全/国防',
  ISRG: '医疗器械',
  ROST: '零售',
  ADP: '人力资源服务',
  SNDK: '存储',
  APP: '广告科技',
  ALNY: '生物科技',
  MRNA: '生物科技',
  STX: '存储',
  WDC: '存储',
  '02513.HK': '人工智能',
  '00100.HK': '人工智能'
};

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const INDEX_DEFS = {
  sox: {
    key: 'sox',
    label: 'SOX',
    title: '费城半导体',
    eyebrow: '零点波动 · PHLX Semiconductor Index',
    constituentsFile: CONSTITUENTS_FILE,
    snapshotFile: SNAPSHOT_FILE,
    fallback: FALLBACK_CONSTITUENTS,
    expectedLength: 30
  },
  ndx: {
    key: 'ndx',
    label: 'NDX',
    title: '纳斯达克100',
    eyebrow: '零点波动 · Nasdaq-100 Index',
    constituentsFile: NDX_CONSTITUENTS_FILE,
    snapshotFile: NDX_SNAPSHOT_FILE,
    fallback: FALLBACK_NDX_CONSTITUENTS,
    expectedLength: 101
  },
  top10: {
    key: 'top10',
    label: 'TOP15',
    title: '全美股 · 总市值前十五',
    eyebrow: '零点波动 · US Market Cap Leaders · Top 15',
    constituentsFile: TOP10_CONSTITUENTS_FILE,
    snapshotFile: TOP10_SNAPSHOT_FILE,
    fallback: FALLBACK_TOP10_CONSTITUENTS,
    expectedLength: TOP_MARKET_CAP_LIMIT
  },
  ai: {
    key: 'ai',
    label: 'AI MAIN',
    title: 'AI主线 · 五大板块与核心公司',
    eyebrow: '零点波动 · AI Mainline Index',
    constituentsFile: AI_CONSTITUENTS_FILE,
    snapshotFile: AI_SNAPSHOT_FILE,
    fallback: FALLBACK_AI_CONSTITUENTS,
    expectedLength: FALLBACK_AI_CONSTITUENTS.length
  }
};
const INDEX_KEYS = ['sox', 'ndx', 'top10', 'ai'];
const INDEX_MARKET_SECIDS = {
  sox: '251.SOX',
  ndx: '100.NDX100' // 东方财富的 NDX 是纳斯达克综合指数。
};

let contexts = null;

function ensureDirs() {
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function indexTitle(def, count) {
  return INDEX_MARKET_SECIDS[def.key] ? `${def.title} · ${count} 只成分股` : def.title;
}

function createInitialStatus(def) {
  return {
    index: def.key,
    indexLabel: def.label,
    indexTitle: indexTitle(def, def.expectedLength),
    indexEyebrow: def.eyebrow,
    source: '等待数据',
    lastUpdated: null,
    etTime: null,
    session: null,
    sessionLabel: null,
    marketOpen: false,
    nextRefreshIn: 0,
    error: null,
    futuConnected: false,
    constituentsUpdatedAt: null,
    constituentsSource: null,
    constituentsTradeDate: null,
    constituentsSyncError: null
  };
}

function loadConstituents(def) {
  try {
    if (fs.existsSync(def.constituentsFile)) {
      const parsed = JSON.parse(fs.readFileSync(def.constituentsFile, 'utf8'));
      if (Array.isArray(parsed) && parsed.length === def.expectedLength) {
        const updatedAt = parsed.find((item) => item && item._updatedAt)?._updatedAt || null;
        const list = parsed.map(({ _updatedAt, ...item }) => item);
        return { list, updatedAt, source: '本地名单' };
      }
    }
  } catch (err) {
    console.error(`读取 ${def.key} 成分股文件失败，使用内置清单。`, err.message);
  }
  return { list: def.fallback, updatedAt: null, source: '内置回退名单' };
}

function formatDateParts(parts) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function giwTradeDate() {
  const et = getEtParts(new Date(Date.now()));
  return isUsMarketTradingDay(et) ? formatDateParts(et) : mostRecentCompletedTradingDate();
}

async function fetchOfficialWeightings(indexKey, tradeDate, current) {
  const code = INDEX_DEFS[indexKey].label;
  const response = await fetch(INDEX_WEIGHTING_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: `https://indexes.nasdaqomx.com/Index/Weighting/${code}`,
      'User-Agent': 'SoxDashboard/1.0',
      'X-Requested-With': 'XMLHttpRequest'
    },
    body: new URLSearchParams({ id: code, tradeDate, timeOfDay: 'SOD' }),
    signal: AbortSignal.timeout(WEIGHT_TIMEOUT_MS)
  });
  if (!response.ok || response.status === 206) throw new Error(`GIW HTTP ${response.status}`);
  return parseGiw(indexKey, await response.json(), current, tradeDate);
}

function warnSync(ctx, key, message, scope = '成分股') {
  const now = Date.now();
  ctx.nextSyncWarning ??= {};
  if (now < (ctx.nextSyncWarning[scope] || 0)) return;
  ctx.nextSyncWarning[scope] = now + 15 * 60000;
  console.warn(`${INDEX_DEFS[key].label} ${scope}同步异常，${message}`);
}

function readOfficialWeights(file, members) {
  try {
    const saved = loadSnapshot(file, null, members, giwTradeDate());
    if (!saved) return new Map();
    if (saved.list) {
      const symbols = new Set(members.map(m => m.symbol));
      if (saved.list.length !== symbols.size || saved.list.some(m => !symbols.has(m.symbol))) return new Map();
    }
    return new Map([...saved.history].map(([date, entry]) => [date, entry.weights]));
  } catch {
    return new Map();
  }
}

function activeStore(list, store) {
  return Object.fromEntries(list.map(({ symbol, name, category }) => {
    const stock = store[symbol] || { symbol };
    stock.name = name;
    stock.category = category || CATEGORY_BY_SYMBOL[symbol] || stock.category || '其他';
    return [symbol, stock];
  }));
}

function sameWeights(a, b) {
  return a && b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(symbol => Math.abs(a[symbol] - b[symbol]) < 1e-12);
}

function usableWeightDate(weightDate, date) {
  return weightDate <= date && Date.parse(date) - Date.parse(weightDate) <= 7 * 86400000;
}

function syncedSelection(ctx, date) {
  const latest = [...(ctx.weightHistory?.keys() || [])].filter(d => d <= date).sort().at(-1);
  const entry = ctx.weightHistory?.get(latest);
  // 七天有效期只约束新下载。已验证的历史篮子在下一次成功同步前持续有效。
  if (entry && entry.weightDate <= date) return entry;
}

// A valid GIW list is committed before any ETF request. The second commit
// changes only the weights and preserves the original GIW timestamp.
async function publishIndexUpdate(indexKey, ctx, tradeDate, { rows, selection }) {
  const list = rows ? mergeConstituents(rows, ctx.localConstituents || ctx.constituents) : ctx.constituents;
  const previous = new Set(ctx.constituents.map(m => m.symbol));
  const current = new Set(list.map(m => m.symbol));
  const added = [...current].filter(symbol => !previous.has(symbol));
  const removed = [...previous].filter(symbol => !current.has(symbol));
  const changed = added.length > 0 || removed.length > 0;
  const history = changed ? new Map() : new Map(ctx.weightHistory);
  const old = syncedSelection(ctx, tradeDate);
  // GIW 有新名单却无权重时，先保留旧组合，用原有的换股规则补齐新成员。
  if (changed && !selection && old) {
    const suffix = '（名单调整估算）';
    selection = {
      weightDate: old.weightDate,
      weightSource: old.weightSource.endsWith(suffix) ? old.weightSource : old.weightSource + suffix,
      weights: adaptWeights(old.weights, rows)
    };
  }
  const weightsChanged = Boolean(selection && (selection.weightSource !== old?.weightSource ||
    selection.weightDate !== old?.weightDate || !sameWeights(old?.weights, selection.weights)));
  if (weightsChanged) rememberBoundedCache(history, tradeDate, selection, 24);
  if (!rows && !weightsChanged) return { indexKey, changed, weightsChanged, added, removed };

  const updatedAt = rows ? new Date(Date.now()).toISOString() : ctx.constituentsUpdatedAt;
  const listDate = rows ? tradeDate : ctx.constituentSync?.tradeDate ?? null;
  if (ctx.weightsFile) {
    try {
      await saveSnapshot(ctx.weightsFile, indexKey, list, listDate, updatedAt, history);
    } catch (err) {
      warnSync(ctx, indexKey, '磁盘缓存写入失败，仅在内存中更新。' + err.message, '快照');
    }
  }
  ctx.weightHistory = history;
  if (rows) {
    ctx.constituents = list;
    ctx.constituentsUpdatedAt = updatedAt;
    ctx.constituentSync = { source: GIW_SOURCE, tradeDate, error: null, lastCheckedAt: updatedAt };
  }
  if (changed) {
    ctx.store = activeStore(list, ctx.store);
    ctx.pendingQuotes = new Set(added);
    futuQuoteCache = {};
    ctx.indexDays?.clear();
    console.log(
      `${INDEX_DEFS[indexKey].label} ${tradeDate} 成分股新增 ${added.join(',') || '无'}，移出 ${removed.join(',') || '无'}`
    );
  }
  if (changed || weightsChanged) {
    ctx.capWeights = null;
    for (const date of ctx.indexDays?.keys() || []) {
      if (date >= tradeDate) ctx.indexDays.delete(date);
    }
    invalidateCompositeCaches(indexKey);
    if (process.env.SOX_SKIP_LISTEN !== '1') scheduleBasketSave();
  }
  return { indexKey, changed, weightsChanged, added, removed };
}

async function updateIndexConstituent(indexKey, ctx, onChange) {
  const tradeDate = giwTradeDate();
  const latest = [...(ctx.weightHistory?.keys() || [])].sort().at(-1);
  const backwards = tradeDate < ctx.constituentSync?.tradeDate || tradeDate < latest;
  let result;
  try {
    if (backwards) throw new Error('拒绝回退到更早的交易日');
    const { rows, weights } = await fetchOfficialWeightings(indexKey, tradeDate, ctx.constituents);
    const official = weights && { weights, weightSource: GIW_WEIGHT_SOURCE, weightDate: tradeDate };
    result = await publishIndexUpdate(indexKey, ctx, tradeDate, { rows, selection: official });
    if (result.changed) onChange?.(indexKey, result.added);
    if (official) return result;
  } catch (err) {
    ctx.constituentSync = {
      ...ctx.constituentSync, error: err.message, lastCheckedAt: new Date(Date.now()).toISOString()
    };
    warnSync(ctx, indexKey, '保留原名单。' + err.message);
    result = { indexKey, changed: false, weightsChanged: false, error: err.message };
    if (backwards) return result;
  }

  const errors = [];
  const old = syncedSelection(ctx, tradeDate);
  for (const fetchWeights of [fetchInvescoWeights, fetchEtfWeights]) {
    let etf;
    try {
      etf = await fetchWeights(indexKey, ctx.constituents, ctx.store);
      if (!usableWeightDate(etf.weightDate, tradeDate) || (old && etf.weightDate < old.weightDate)) {
        throw new Error('ETF 持仓日期超出有效范围或早于快照');
      }
    } catch (err) {
      errors.push(err.message);
      continue;
    }
    if (old?.weightDate === etf.weightDate && (old.weightSource === GIW_WEIGHT_SOURCE ||
        (fetchWeights === fetchEtfWeights && old.weightSource.startsWith('Invesco ')))) return result;
    const update = await publishIndexUpdate(indexKey, ctx, tradeDate, { selection: etf });
    result.weightsChanged ||= update.weightsChanged;
    return result;
  }
  result.weightError = errors.join('；');
  warnSync(ctx, indexKey, '优先沿用已同步快照。' + result.weightError, '权重');
  return result;
}

function syncIndexConstituent(indexKey, onChange) {
  const ctx = contexts[indexKey];
  ctx.syncInFlight ??= updateIndexConstituent(indexKey, ctx, onChange)
    .finally(() => { ctx.syncInFlight = null; });
  return ctx.syncInFlight;
}

function refreshNewMembers(key, added) {
  refreshData(key).then(async () => {
    // Quote snapshots normally carry the historical high/low. Populate the
    // details cache sequentially to avoid flooding the K-line workers.
    if (contexts[key].status.futuConnected) {
      for (const symbol of added) {
        if (contexts[key].store[symbol]) await fetchFutuMeta(symbol, { futuOnly: true });
      }
    }
  }).catch(err => console.error(`${key} 成分股切换后刷新失败。`, err.message));
}

function syncAndRefreshConstituents() {
  for (const key of Object.keys(INDEX_MARKET_SECIDS)) {
    syncIndexConstituent(key, refreshNewMembers).catch(err => console.error(`${key} 同步失败。`, err.message));
  }
}

function syncDue(last, now) {
  if (now - last >= INDEX_CONSTITUENT_SYNC_MS) return true;
  const et = getEtParts(new Date(now));
  return isUsMarketTradingDay(et) && et.minutes >= 9 * 60 && et.minutes <= 10 * 60 &&
    now - last >= 15 * 60000;
}

function loadStore(file) {
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const stock of Object.values(parsed)) sanitizeStoredHistory(stock);
        return parsed;
      }
    }
  } catch (err) {
    console.error('读取历史快照失败，将使用空数据。', err.message);
  }
  return {};
}

let minuteSnapshotLoaded = false;
let minuteSnapshot = { indexes: {} };
let minutePersistTimestamp = 0;
const MINUTE_PERSIST_MS = Number(process.env.MINUTE_PERSIST_MS || 120000);
let minutePersistInFlight = false;
const MINUTE_PERIODS = ['pre', 'regular', 'post', 'overnight'];
// 多日线最多 10 个交易日，再留 2 个交易日缓冲，覆盖周末和假日回放。
const MINUTE_HISTORY_KEEP_DATES = 12;
const MINUTE_HISTORY_KEEP_MS = 20 * 86400000;
const MINUTE_PERIOD_CAP = {
  pre: 360,
  regular: 420,
  post: 280,
  overnight: 520
};

function compactMinutePoint(point) {
  const timestamp = Number(point?.timestamp);
  const price = Number(point?.price);
  if (!Number.isFinite(timestamp) || !Number.isFinite(price)) return null;
  const changePct = Number(point?.changePct);
  return {
    timestamp,
    price,
    changePct: Number.isFinite(changePct) ? changePct : null
  };
}

function isPackedMinuteSeries(series) {
  return Boolean(
    series &&
      !Array.isArray(series) &&
      Number.isFinite(series.n) &&
      series.timestamp &&
      series.price
  );
}

function unpackMinuteSeries(series) {
  if (!series) return [];
  if (Array.isArray(series)) return series;
  if (!isPackedMinuteSeries(series)) return [];
  const out = new Array(series.n);
  for (let index = 0; index < series.n; index += 1) {
    const changePct = series.changePct ? series.changePct[index] : NaN;
    out[index] = {
      timestamp: series.timestamp[index],
      price: series.price[index],
      changePct: Number.isFinite(changePct) ? changePct : null
    };
  }
  return out;
}

function packMinuteSeries(series) {
  const points = Array.isArray(series) ? series : unpackMinuteSeries(series);
  const timestamp = new Float64Array(points.length);
  const price = new Float64Array(points.length);
  const changePct = new Float32Array(points.length);
  for (let index = 0; index < points.length; index += 1) {
    timestamp[index] = points[index].timestamp;
    price[index] = points[index].price;
    changePct[index] = Number.isFinite(points[index].changePct) ? points[index].changePct : NaN;
  }
  return { n: points.length, timestamp, price, changePct };
}

function compactMinuteSeries(series, period) {
  const source = unpackMinuteSeries(series);
  if (!source.length) return [];
  const clean = [];
  let lastMinute = null;
  let sorted = true;
  for (const point of source) {
    const compact = compactMinutePoint(point);
    if (!compact) continue;
    const minute = Math.floor(compact.timestamp / 60000);
    if (lastMinute !== null && minute < lastMinute) {
      sorted = false;
      break;
    }
    if (minute === lastMinute) clean[clean.length - 1] = compact;
    else clean.push(compact);
    lastMinute = minute;
  }
  const normalized = sorted
    ? clean
    : (() => {
        const byMinute = new Map();
        for (const point of source) {
          const compact = compactMinutePoint(point);
          if (!compact) continue;
          byMinute.set(Math.floor(compact.timestamp / 60000), compact);
        }
        return [...byMinute.values()].sort((a, b) => a.timestamp - b.timestamp);
      })();
  const cap = MINUTE_PERIOD_CAP[period] || 1000;
  return normalized.length > cap ? normalized.slice(-cap) : normalized;
}

function packMinuteBucket(bucket) {
  const cleaned = cleanMinuteBucket(bucket);
  if (!cleaned) return null;
  const packed = {};
  for (const period of MINUTE_PERIODS) {
    if (cleaned[period]?.length) packed[period] = packMinuteSeries(cleaned[period]);
  }
  return Object.keys(packed).length ? packed : null;
}

function persistMinutePoint(point) {
  const compact = compactMinutePoint(point);
  if (!compact) return null;
  return {
    timestamp: compact.timestamp,
    time: point?.time || new Date(compact.timestamp).toISOString(),
    price: compact.price,
    changePct: compact.changePct
  };
}

function pruneMinuteHistory(minuteHistory, keepDates = MINUTE_HISTORY_KEEP_DATES, now = Date.now()) {
  if (!minuteHistory || typeof minuteHistory !== 'object') return {};
  const cutoff = now - MINUTE_HISTORY_KEEP_MS;
  const kept = {};
  const dates = Object.keys(minuteHistory)
    .filter((tradeDate) => /^\d{4}-\d{2}-\d{2}$/.test(tradeDate))
    .sort();
  for (const tradeDate of dates) {
    const dayTs = Date.parse(`${tradeDate}T00:00:00Z`);
    if (Number.isFinite(dayTs) && dayTs < cutoff) continue;
    const bucket = minuteHistory[tradeDate];
    const packed =
      bucket && MINUTE_PERIODS.some((period) => isPackedMinuteSeries(bucket[period]))
        ? bucket
        : packMinuteBucket(bucket);
    if (packed) kept[tradeDate] = packed;
  }
  const keptDates = Object.keys(kept).sort();
  while (keptDates.length > keepDates) {
    delete kept[keptDates.shift()];
  }
  return kept;
}

function pruneStockMinuteSeries(stock, now = Date.now()) {
  if (!stock || typeof stock !== 'object') return stock;
  if (stock.minutes) {
    stock.minutes = cleanMinuteBucket(stock.minutes) || {
      pre: [],
      regular: [],
      post: [],
      overnight: []
    };
  }
  if (stock.minuteHistory) {
    const pruned = pruneMinuteHistory(stock.minuteHistory, MINUTE_HISTORY_KEEP_DATES, now);
    stock.minuteHistory = Object.keys(pruned).length ? pruned : undefined;
  }
  return stock;
}

function compactMinuteSnapshotEntry(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return null;
  const minutes = packMinuteBucket(entry.minutes);
  const minuteHistory = pruneMinuteHistory(entry.minuteHistory, MINUTE_HISTORY_KEEP_DATES, now);
  if (!minutes && !Object.keys(minuteHistory).length) return null;
  return {
    tradeDate: entry.tradeDate || null,
    minutes: minutes || undefined,
    minuteHistory: Object.keys(minuteHistory).length ? minuteHistory : undefined
  };
}

function parseMinuteSnapshotEntryText(text, now = Date.now()) {
  let index = 0;
  const skipWs = () => {
    while (index < text.length && (text[index] === ' ' || text[index] === '\n' || text[index] === '\r' || text[index] === '\t')) {
      index += 1;
    }
  };
  const parseString = () => {
    if (text[index] !== '"') throw new Error('invalid string');
    const start = index;
    index += 1;
    let escaped = false;
    while (index < text.length) {
      const ch = text[index];
      index += 1;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') return JSON.parse(text.slice(start, index));
    }
    throw new Error('unterminated string');
  };
  const parseNumber = () => {
    const start = index;
    if (text[index] === '-') index += 1;
    while (index < text.length && /[0-9.eE+-]/.test(text[index])) index += 1;
    return Number(text.slice(start, index));
  };
  const skipValue = () => {
    skipWs();
    const ch = text[index];
    if (ch === '"') {
      parseString();
      return;
    }
    if (ch === '{') {
      index += 1;
      skipWs();
      if (text[index] === '}') {
        index += 1;
        return;
      }
      while (index < text.length) {
        skipWs();
        parseString();
        skipWs();
        if (text[index] !== ':') throw new Error('invalid object');
        index += 1;
        skipValue();
        skipWs();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        if (text[index] === '}') {
          index += 1;
          return;
        }
        throw new Error('invalid object');
      }
      throw new Error('unterminated object');
    }
    if (ch === '[') {
      index += 1;
      skipWs();
      if (text[index] === ']') {
        index += 1;
        return;
      }
      while (index < text.length) {
        skipValue();
        skipWs();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        if (text[index] === ']') {
          index += 1;
          return;
        }
        throw new Error('invalid array');
      }
      throw new Error('unterminated array');
    }
    if (ch === 't') index += 4;
    else if (ch === 'f') index += 5;
    else if (ch === 'n') index += 4;
    else parseNumber();
  };
  const parsePointArray = (period) => {
    skipWs();
    if (text[index] !== '[') {
      skipValue();
      return null;
    }
    index += 1;
    const timestamps = [];
    const prices = [];
    const changePcts = [];
    skipWs();
    if (text[index] === ']') {
      index += 1;
      return null;
    }
    while (index < text.length) {
      skipWs();
      if (text[index] !== '{') {
        skipValue();
      } else {
        index += 1;
        let timestamp = null;
        let price = null;
        let changePct = null;
        skipWs();
        if (text[index] !== '}') {
          while (index < text.length) {
            skipWs();
            const key = parseString();
            skipWs();
            if (text[index] !== ':') throw new Error('invalid point');
            index += 1;
            skipWs();
            if (key === 'timestamp' || key === 'price' || key === 'changePct') {
              const value = text[index] === '"' ? Number(parseString()) : parseNumber();
              if (key === 'timestamp') timestamp = value;
              else if (key === 'price') price = value;
              else changePct = value;
            } else {
              skipValue();
            }
            skipWs();
            if (text[index] === ',') {
              index += 1;
              continue;
            }
            if (text[index] === '}') {
              index += 1;
              break;
            }
            throw new Error('invalid point');
          }
        } else {
          index += 1;
        }
        if (Number.isFinite(timestamp) && Number.isFinite(price)) {
          timestamps.push(timestamp);
          prices.push(price);
          changePcts.push(Number.isFinite(changePct) ? changePct : NaN);
        }
      }
      skipWs();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === ']') {
        index += 1;
        break;
      }
      throw new Error('invalid point array');
    }
    if (!timestamps.length) return null;
    const order = timestamps
      .map((timestamp, pointIndex) => pointIndex)
      .sort((a, b) => timestamps[a] - timestamps[b]);
    const byMinute = new Map();
    for (const pointIndex of order) {
      byMinute.set(Math.floor(timestamps[pointIndex] / 60000), pointIndex);
    }
    const kept = [...byMinute.values()];
    const cap = MINUTE_PERIOD_CAP[period] || 1000;
    const sliced = kept.length > cap ? kept.slice(-cap) : kept;
    const packed = {
      n: sliced.length,
      timestamp: new Float64Array(sliced.length),
      price: new Float64Array(sliced.length),
      changePct: new Float32Array(sliced.length)
    };
    for (let i = 0; i < sliced.length; i += 1) {
      const pointIndex = sliced[i];
      packed.timestamp[i] = timestamps[pointIndex];
      packed.price[i] = prices[pointIndex];
      packed.changePct[i] = changePcts[pointIndex];
    }
    return packed;
  };
  const parseBucket = () => {
    skipWs();
    if (text[index] !== '{') {
      skipValue();
      return null;
    }
    index += 1;
    const bucket = {};
    skipWs();
    if (text[index] === '}') {
      index += 1;
      return null;
    }
    while (index < text.length) {
      skipWs();
      const key = parseString();
      skipWs();
      if (text[index] !== ':') throw new Error('invalid bucket');
      index += 1;
      if (MINUTE_PERIODS.includes(key)) {
        const series = parsePointArray(key);
        if (series?.n) bucket[key] = series;
      } else {
        skipValue();
      }
      skipWs();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === '}') {
        index += 1;
        break;
      }
      throw new Error('invalid bucket');
    }
    return Object.keys(bucket).length ? bucket : null;
  };

  skipWs();
  if (text[index] !== '{') throw new Error('invalid entry');
  index += 1;
  let tradeDate = null;
  let minutes = null;
  let minuteHistory = {};
  skipWs();
  if (text[index] !== '}') {
    while (index < text.length) {
      skipWs();
      const key = parseString();
      skipWs();
      if (text[index] !== ':') throw new Error('invalid entry');
      index += 1;
      if (key === 'tradeDate') {
        skipWs();
        tradeDate = text[index] === '"' ? parseString() : null;
        if (tradeDate == null) skipValue();
      } else if (key === 'minutes') {
        minutes = parseBucket();
      } else if (key === 'minuteHistory') {
        skipWs();
        if (text[index] !== '{') skipValue();
        else {
          index += 1;
          skipWs();
          if (text[index] !== '}') {
            while (index < text.length) {
              skipWs();
              const dateKey = parseString();
              skipWs();
              if (text[index] !== ':') throw new Error('invalid history');
              index += 1;
              const bucket = parseBucket();
              if (bucket) minuteHistory[dateKey] = bucket;
              skipWs();
              if (text[index] === ',') {
                index += 1;
                continue;
              }
              if (text[index] === '}') {
                index += 1;
                break;
              }
              throw new Error('invalid history');
            }
          } else {
            index += 1;
          }
        }
      } else {
        skipValue();
      }
      skipWs();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === '}') {
        index += 1;
        break;
      }
      throw new Error('invalid entry');
    }
  }
  const prunedHistory = pruneMinuteHistory(minuteHistory, MINUTE_HISTORY_KEEP_DATES, now);
  if (!minutes && !Object.keys(prunedHistory).length) return null;
  return {
    tradeDate: tradeDate || null,
    minutes: minutes || undefined,
    minuteHistory: Object.keys(prunedHistory).length ? prunedHistory : undefined
  };
}

function createMinuteSnapshotParser(now = Date.now()) {
  const indexes = {};
  let mode = 'seekIndexes';
  let seek = '';
  let currentIndex = null;
  let currentKey = '';
  let tokenParts = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let collecting = null;

  const takeToken = () => {
    const text = tokenParts.join('');
    tokenParts = [];
    return text;
  };

  const finishSymbol = () => {
    const token = takeToken();
    if (!currentIndex || !currentKey) {
      collecting = null;
      return;
    }
    try {
      const compacted = parseMinuteSnapshotEntryText(token, now);
      if (compacted) {
        indexes[currentIndex] = indexes[currentIndex] || {};
        indexes[currentIndex][currentKey] = compacted;
      }
    } catch (err) {
      console.error('解析分钟线缓存标的失败。', currentKey, err.message);
    }
    currentKey = '';
    collecting = null;
  };

  const feedChar = (ch) => {
    if (mode === 'seekIndexes') {
      seek = (seek + ch).slice(-16);
      if (seek.includes('"indexes"')) mode = 'seekIndexesColon';
      return;
    }
    if (mode === 'seekIndexesColon') {
      if (ch === ':') mode = 'seekIndexesBrace';
      return;
    }
    if (mode === 'seekIndexesBrace') {
      if (ch === '{') mode = 'indexes';
      return;
    }
    if (mode === 'done') return;

    if (collecting === 'key') {
      tokenParts.push(ch);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') {
          inString = false;
          currentKey = JSON.parse(takeToken());
          collecting = 'colon';
        }
      } else if (ch === '"') {
        inString = true;
      }
      return;
    }
    if (collecting === 'colon') {
      if (ch === ':') collecting = 'valueStart';
      return;
    }
    if (collecting === 'valueStart') {
      if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') return;
      if (mode === 'indexes' && ch === '{') {
        currentIndex = currentKey;
        indexes[currentIndex] = indexes[currentIndex] || {};
        currentKey = '';
        collecting = null;
        mode = 'symbols';
        return;
      }
      tokenParts = [ch];
      collecting = 'value';
      inString = ch === '"';
      escaped = false;
      depth = ch === '{' || ch === '[' ? 1 : 0;
      if (depth === 0 && ch !== '"') collecting = 'primitive';
      return;
    }
    if (collecting === 'primitive') {
      if (ch === ',' || ch === '}' || ch === ']' || ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
        if (mode === 'symbols') finishSymbol();
        else tokenParts = [];
        collecting = null;
        if (ch === '}') {
          if (mode === 'symbols') {
            mode = 'indexes';
            currentIndex = null;
          } else if (mode === 'indexes') {
            mode = 'done';
          }
        }
        return;
      }
      tokenParts.push(ch);
      return;
    }
    if (collecting === 'value') {
      tokenParts.push(ch);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        return;
      }
      if (ch === '"') {
        inString = true;
        return;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) finishSymbol();
      }
      return;
    }

    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === ',') return;
    if (ch === '}') {
      if (mode === 'symbols') {
        mode = 'indexes';
        currentIndex = null;
      } else if (mode === 'indexes') {
        mode = 'done';
      }
      return;
    }
    if (ch === '"') {
      tokenParts = ['"'];
      collecting = 'key';
      inString = true;
      escaped = false;
    }
  };

  return {
    indexes,
    feed(text) {
      let index = 0;
      while (index < text.length) {
        if (collecting === 'value' && !inString && depth > 0) {
          const start = index;
          while (index < text.length) {
            const ch = text[index];
            index += 1;
            if (inString) {
              if (escaped) escaped = false;
              else if (ch === '\\') escaped = true;
              else if (ch === '"') inString = false;
              continue;
            }
            if (ch === '"') {
              inString = true;
              continue;
            }
            if (ch === '{' || ch === '[') depth += 1;
            else if (ch === '}' || ch === ']') {
              depth -= 1;
              if (depth === 0) {
                tokenParts.push(text.slice(start, index));
                finishSymbol();
                break;
              }
            }
          }
          if (depth > 0) tokenParts.push(text.slice(start, index));
          continue;
        }
        feedChar(text[index]);
        index += 1;
      }
    }
  };
}

async function readMinuteSnapshotStreaming(filePath, now = Date.now()) {
  if (!fs.existsSync(filePath)) return {};
  const input = fs.createReadStream(filePath);
  const gunzip = zlib.createGunzip();
  input.pipe(gunzip);
  const parser = createMinuteSnapshotParser(now);
  const decoder = new StringDecoder('utf8');
  try {
    for await (const chunk of gunzip) parser.feed(decoder.write(chunk));
    parser.feed(decoder.end());
  } finally {
    input.destroy();
    gunzip.destroy();
  }
  return parser.indexes;
}

function cleanupMinuteTemps() {
  for (const suffix of ['.json.tmp', '.tmp', '.stream.tmp']) {
    try {
      fs.unlinkSync(MINUTE_SNAPSHOT_FILE + suffix);
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('清理分钟线临时文件失败。', err.message);
    }
  }
}

async function loadMinuteSnapshots() {
  if (minuteSnapshotLoaded) return;
  minuteSnapshotLoaded = true;
  cleanupMinuteTemps();
  try {
    minuteSnapshot = { indexes: await readMinuteSnapshotStreaming(MINUTE_SNAPSHOT_FILE) };
  } catch (err) {
    minuteSnapshot = { indexes: {} };
    console.error('读取分钟线缓存失败。', err.message);
  }
}

function hydrateStoreMinutes(indexKey, store) {
  const indexData = minuteSnapshot.indexes?.[indexKey];
  if (!indexData) return;
  for (const [symbol, entry] of Object.entries(indexData)) {
    const stock = store[symbol] || (store[symbol] = { symbol });
    if (entry?.minuteHistory && typeof entry.minuteHistory === 'object') {
      stock.minuteHistory = pruneMinuteHistory({
        ...(stock.minuteHistory || {}),
        ...entry.minuteHistory
      });
    }
    if (!entry?.minutes) {
      pruneStockMinuteSeries(stock);
      continue;
    }
    const sameTradeDate =
      !stock.tradeDate || !entry.tradeDate || stock.tradeDate === entry.tradeDate;
    if (sameTradeDate) {
      stock.minutes = cleanMinuteBucket(entry.minutes);
    } else if (entry.tradeDate) {
      stock.minuteHistory = stock.minuteHistory || {};
      stock.minuteHistory[entry.tradeDate] = packMinuteBucket(entry.minutes) || entry.minutes;
    }
    pruneStockMinuteSeries(stock);
  }
  // 已经合并进 store，释放这份解析结果，避免它和 store 里被淘汰的旧日期一起常驻内存。
  delete minuteSnapshot.indexes[indexKey];
}

function cleanMinuteBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const minutes = {};
  let pointCount = 0;
  for (const period of MINUTE_PERIODS) {
    const clean = compactMinuteSeries(bucket[period], period);
    if (clean.length) {
      minutes[period] = clean;
      pointCount += clean.length;
    }
  }
  return pointCount ? minutes : null;
}

function persistMinuteBucket(bucket) {
  const cleaned = cleanMinuteBucket(bucket);
  if (!cleaned) return null;
  const minutes = {};
  for (const period of MINUTE_PERIODS) {
    if (!cleaned[period]?.length) continue;
    minutes[period] = cleaned[period].map(persistMinutePoint).filter(Boolean);
  }
  return Object.keys(minutes).length ? minutes : null;
}

function buildMinuteSnapshot() {
  const payload = {
    version: 2,
    updatedAt: new Date().toISOString(),
    indexes: {}
  };
  for (const indexKey of INDEX_KEYS) {
    const source = contexts[indexKey]?.store || {};
    const indexData = {};
    for (const [symbol, stock] of Object.entries(source)) {
      const minutes = persistMinuteBucket(stock?.minutes);
      const minuteHistory = {};
      for (const [tradeDate, bucket] of Object.entries(stock?.minuteHistory || {})) {
        const cleaned = persistMinuteBucket(bucket);
        if (cleaned) minuteHistory[tradeDate] = cleaned;
      }
      if (!minutes && !Object.keys(minuteHistory).length) continue;
      indexData[symbol] = {
        tradeDate: stock.tradeDate || null,
        minutes: minutes || undefined,
        minuteHistory: Object.keys(minuteHistory).length ? minuteHistory : undefined
      };
    }
    payload.indexes[indexKey] = indexData;
  }
  return payload;
}

// 逐个标的生成 JSON 分片并流式压缩写盘，避免一次性拼出 100MB+ 的字符串和 Buffer。
function* minuteSnapshotChunks() {
  yield `{"version":2,"updatedAt":${JSON.stringify(new Date().toISOString())},"indexes":{`;
  let firstIndex = true;
  for (const indexKey of INDEX_KEYS) {
    const source = contexts[indexKey]?.store || {};
    yield `${firstIndex ? '' : ','}${JSON.stringify(indexKey)}:{`;
    firstIndex = false;
    let firstSymbol = true;
    for (const [symbol, stock] of Object.entries(source)) {
      const minutes = persistMinuteBucket(stock?.minutes);
      const minuteHistory = {};
      for (const [tradeDate, bucket] of Object.entries(stock?.minuteHistory || {})) {
        const cleaned = persistMinuteBucket(bucket);
        if (cleaned) minuteHistory[tradeDate] = cleaned;
      }
      if (!minutes && !Object.keys(minuteHistory).length) continue;
      const entry = {
        tradeDate: stock.tradeDate || null,
        minutes: minutes || undefined,
        minuteHistory: Object.keys(minuteHistory).length ? minuteHistory : undefined
      };
      yield `${firstSymbol ? '' : ','}${JSON.stringify(symbol)}:${JSON.stringify(entry)}`;
      firstSymbol = false;
    }
    yield '}';
  }
  yield '}}';
}

function persistMinuteSnapshots() {
  if (shuttingDown || minutePersistInFlight || !contexts) return;
  const now = Date.now();
  if (now - minutePersistTimestamp < MINUTE_PERSIST_MS) return;
  minutePersistTimestamp = now;
  minutePersistInFlight = true;
  try {
    ensureDirs();
  } catch (err) {
    minutePersistInFlight = false;
    console.error('生成分钟线缓存失败。', err.message);
    return;
  }
  const tempFile = MINUTE_SNAPSHOT_FILE + '.stream.tmp';
  stream.pipeline(
    stream.Readable.from(minuteSnapshotChunks()),
    zlib.createGzip({ level: 6 }),
    fs.createWriteStream(tempFile),
    (err) => {
      if (err) {
        minutePersistInFlight = false;
        console.error('写入分钟线缓存失败。', err.message);
        return;
      }
      if (shuttingDown) return;
      fs.rename(tempFile, MINUTE_SNAPSHOT_FILE, (renameError) => {
        minutePersistInFlight = false;
        if (renameError) console.error('替换分钟线缓存失败。', renameError.message);
      });
    }
  );
}

function writeMinuteSnapshotJsonSync(targetFile) {
  const fd = fs.openSync(targetFile, 'w');
  try {
    for (const chunk of minuteSnapshotChunks()) fs.writeSync(fd, chunk);
  } finally {
    fs.closeSync(fd);
  }
}

function persistMinuteSnapshotsSync() {
  if (!contexts) return;
  const tempJson = `${MINUTE_SNAPSHOT_FILE}.json.tmp`;
  const tempFile = `${MINUTE_SNAPSHOT_FILE}.tmp`;
  try {
    ensureDirs();
    writeMinuteSnapshotJsonSync(tempJson);
    const fd = fs.openSync(tempFile, 'w');
    try {
      const result = spawnSync('gzip', ['-c', '-6', tempJson], {
        stdio: ['ignore', fd, 'pipe']
      });
      if (result.error) throw result.error;
      if (result.status !== 0 || !fs.fstatSync(fd).size) {
        throw new Error(result.stderr?.toString().trim() || 'gzip 未成功完成');
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempFile, MINUTE_SNAPSHOT_FILE);
  } catch (err) {
    console.error('退出前保存分钟线缓存失败。', err.message);
  } finally {
    cleanupMinuteTemps();
  }
}

function sessionReferenceClose(stock, period) {
  const previousClose = num(stock?.prevClose);
  const regularClose = num(stock?.regular?.price);
  if (period !== 'regular' && regularClose > 0) return regularClose;
  return previousClose > 0 ? previousClose : regularClose;
}

function currentIndexDate() {
  return multiDaySessionDateKey(Date.now(), 'US') || mostRecentCompletedTradingDate();
}

// Only the first usable basket locks a session. Looking up candidates during
// cold-start backfill must not lock in a partial set or prevent a GIW refresh.
function indexWeightsForDate(indexKey, date = currentIndexDate()) {
  return indexWeightSelection(indexKey, date).weights;
}

function indexWeightSelection(indexKey, date) {
  const ctx = contexts[indexKey];
  const frozen = ctx.indexDays?.get(date);
  if (frozen) return frozen;
  const synced = syncedSelection(ctx, date);
  if (synced) return synced;
  // A current market-cap snapshot must not overwrite a dated historical basket.
  if (date <= lastSeedDate && date < currentIndexDate()) {
    return { weights: fallbackWeights(indexKey, ctx.constituents, date), weightSource: '跟踪基金持仓估算' };
  }
  if (!ctx.capWeights || Date.now() >= ctx.capWeights.expires || ctx.capWeights.date !== date) {
    const seed = fallbackWeights(indexKey, ctx.constituents, date);
    const dynamic = modifiedWeights(indexKey, ctx.constituents, ctx.store, seed);
    ctx.capWeights = {
      date, weights: dynamic || seed, expires: Date.now() + (dynamic ? 60000 : 5000),
      weightSource: dynamic ? '修正市值估算' : '跟踪基金持仓估算'
    };
  }
  return ctx.capWeights;
}

// Imported history can have its own, older constituent list.
function weightsForMembers(indexKey, date, members) {
  const weights = indexWeightsForDate(indexKey, date);
  return members.some(item => weights[item.symbol] > 0)
    ? weights : fallbackWeights(indexKey, members);
}

function makeBasket(weights, available) {
  const selected = available.filter(item => weights[item.symbol] > 0);
  // The dated weights already sum to one. Unobserved names contribute zero.
  return {
    coverage: weightCoverage(weights, selected),
    members: selected.map(({ symbol }) => ({ symbol, weight: weights[symbol] }))
  };
}

// History is rate-limited; snapshots can cover the entire index. Both use
// the same trading-date weights, with a fixed denominator per data source.
// Retain only weights and the last observation, never arrays of minute bars.
function dailyBasket(indexKey, date, available, scope, universe = available) {
  const ctx = contexts[indexKey];
  ctx.indexDays ??= new Map();
  let day = ctx.indexDays.get(date);
  const existing = day?.[scope];
  if (existing) {
    // Let late quotes join at their original weights. Keep each previously
    // observed name's base and last price across partial updates.
    const known = new Set(existing.members.map(m => m.symbol));
    const additions = available.filter(m => day.weights[m.symbol] > 0 && !known.has(m.symbol));
    if (additions.length) {
      existing.members.push(...makeBasket(day.weights, additions).members);
      existing.coverage = weightCoverage(day.weights, existing.members);
      if (process.env.SOX_SKIP_LISTEN !== '1') scheduleBasketSave();
    }
    return existing;
  }
  const selection = day || indexWeightSelection(indexKey, date);
  const { weights } = selection;
  // Imported history with an unrelated universe must never freeze the
  // live table's trading-day weights.
  if (!available.some(item => weights[item.symbol] > 0)) {
    return makeBasket(fallbackWeights(indexKey, universe, date), available);
  }
  const basket = makeBasket(weights, available);
  if (basket.members.length) {
    if (!day) {
      day = { weights, weightDate: selection.weightDate, weightSource: selection.weightSource };
      rememberBoundedCache(ctx.indexDays, date, day, 24);
    }
    day[scope] = basket;
    if (process.env.SOX_SKIP_LISTEN !== '1') scheduleBasketSave();
  }
  return basket;
}

function indexCandidateWeight(indexKey, item, stock) {
  if (INDEX_MARKET_SECIDS[indexKey]) return indexWeightsForDate(indexKey)[item.symbol];
  if (indexKey === 'ai') {
    const sector = AI_SECTOR_DEFS.find((entry) => entry.key === item.sectorKey);
    const publicCount = sector
      ? sector.symbols.filter((symbol) => AI_PUBLIC_SYMBOLS.has(symbol)).length
      : 1;
    return 1 / Math.max(1, publicCount);
  }
  return num(stock?.marketCap) || 1;
}

const persistTimestamps = new Map();
const persistInFlight = new Set();

// 异步落盘：不阻塞事件循环，30 秒节流，同一文件不并发写入。
function persistStore(file, data) {
  if (persistInFlight.has(file)) return;
  try {
    ensureDirs();
    const now = Date.now();
    if (now - (persistTimestamps.get(file) || 0) < 30000) return;
    persistTimestamps.set(file, now);
    const snapshot = {};
    for (const [symbol, stock] of Object.entries(data)) {
      const { minutes, minuteHistory, ...rest } = stock;
      snapshot[symbol] = rest;
    }
    const json = JSON.stringify(snapshot);
    persistInFlight.add(file);
    fs.writeFile(file, json, 'utf8', (err) => {
      persistInFlight.delete(file);
      if (err) console.error('写入历史快照失败。', err.message);
    });
  } catch (err) {
    console.error('写入历史快照失败。', err.message);
  }
}

function persistStoresSync() {
  if (!contexts) return;
  for (const key of INDEX_KEYS) {
    const ctx = contexts[key];
    try {
      const snapshot = {};
      for (const [symbol, stock] of Object.entries(ctx.store)) {
        const { minutes, minuteHistory, ...rest } = stock;
        snapshot[symbol] = rest;
      }
      const tempFile = `${ctx.def.snapshotFile}.tmp`;
      fs.writeFileSync(tempFile, JSON.stringify(snapshot), 'utf8');
      fs.renameSync(tempFile, ctx.def.snapshotFile);
    } catch (err) {
      console.error(`${key} 退出前保存快照失败。`, err.message);
    }
  }
}

function buildContext(def, dataDir = DATA_DIR) {
  const loaded = loadConstituents(def);
  const store = loadStore(def.snapshotFile);
  hydrateStoreMinutes(def.key, store);
  const weightsFile = INDEX_MARKET_SECIDS[def.key]
    ? path.join(dataDir, def.key + '_official_weights.json') : null;
  const ctx = { def, weightsFile, status: createInitialStatus(def) };
  let saved;
  if (weightsFile) {
    try {
      saved = loadSnapshot(weightsFile, def.key, loaded.list, giwTradeDate());
    } catch (err) {
      warnSync(ctx, def.key, '忽略损坏的快照。' + err.message);
    }
  }
  const list = saved?.list || loaded.list;
  return {
    ...ctx,
    localConstituents: loaded.list,
    weightHistory: saved?.history || new Map(),
    constituents: list,
    constituentsUpdatedAt: saved?.updatedAt || loaded.updatedAt,
    constituentSync: {
      source: saved?.list ? GIW_SOURCE : loaded.source,
      tradeDate: saved?.tradeDate || null,
      error: null,
      lastCheckedAt: saved?.updatedAt || null
    },
    pendingQuotes: saved?.list
      ? new Set(list.filter(item => !store[item.symbol]?.regular?.price).map(item => item.symbol))
      : null,
    store: weightsFile ? activeStore(list, store) : store
  };
}

function initContexts() {
  contexts = Object.fromEntries(INDEX_KEYS.map((key) => [key, buildContext(INDEX_DEFS[key])]));
  restoreDailyBaskets(savedBaskets);
  savedBaskets = null;
}

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function pct(base, value) {
  if (!base || !value) return null;
  return ((value - base) / base) * 100;
}

function parseMarketNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value == null || value === '') return null;
  const parsed = Number(String(value).replace(/[$,\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function positivePrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function validHistoryRange(high, low) {
  const highValue = positivePrice(Number(high));
  const lowValue = positivePrice(Number(low));
  if (highValue == null || lowValue == null || highValue < lowValue) return null;
  return { high: highValue, low: lowValue };
}

function sanitizeStoredHistory(stock) {
  if (!stock || typeof stock !== 'object') return stock;
  if (!positivePrice(Number(stock.historyHigh))) delete stock.historyHigh;
  if (!positivePrice(Number(stock.historyLow))) delete stock.historyLow;
  return stock;
}

function stockPriceRanges(stock, symbol) {
  const history = symbol && !historyQuoteRange(symbol, stock)
    ? restoredHistory(symbol, stock) : null;
  return {
    historyHigh: history?.high ?? positivePrice(round(stock.historyHigh, 3)),
    historyLow: history?.low ?? positivePrice(round(stock.historyLow, 3)),
    week52High: positivePrice(stock.week52High),
    week52Low: positivePrice(stock.week52Low)
  };
}

function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

function sessionValue(
  price = null,
  changePct = null,
  time = null,
  label = null,
  high = null,
  low = null
) {
  return {
    price: round(price, 3),
    changePct: round(changePct, 2),
    high: round(high, 3),
    low: round(low, 3),
    time,
    label
  };
}

const ET_CLOCK_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

function getEtParts(date = new Date()) {
  const parts = Object.fromEntries(
    ET_CLOCK_FORMATTER.formatToParts(date).map((p) => [p.type, p.value])
  );
  const weekday = WEEKDAYS[parts.weekday] ?? 0;
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday,
    hour,
    minute,
    minutes: hour * 60 + minute
  };
}

const usMarketHolidayCache = new Map();

function nthWeekdayOfMonth(year, monthIndex, weekday, nth) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const firstWeekday = first.getUTCDay();
  return 1 + ((weekday - firstWeekday + 7) % 7) + (nth - 1) * 7;
}

function lastWeekdayOfMonth(year, monthIndex, weekday) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0));
  return last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
}

function observedFixedHoliday(year, month, day, skipSaturday = false) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCDay() === 6) {
    if (skipSaturday) return null;
    date.setUTCDate(date.getUTCDate() - 1);
  } else if (date.getUTCDay() === 0) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return date;
}

function gregorianEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month, day));
}

function usMarketHolidays(year) {
  const cached = usMarketHolidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set();
  const add = (date) => {
    if (date instanceof Date) holidays.add(date.toISOString().slice(0, 10));
  };
  add(observedFixedHoliday(year, 1, 1, true));
  add(
    new Date(
      Date.UTC(year, 0, nthWeekdayOfMonth(year, 0, 1, 3))
    )
  );
  add(
    new Date(
      Date.UTC(year, 1, nthWeekdayOfMonth(year, 1, 1, 3))
    )
  );
  const goodFriday = gregorianEasterSunday(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  add(goodFriday);
  add(
    new Date(
      Date.UTC(year, 4, lastWeekdayOfMonth(year, 4, 1))
    )
  );
  add(observedFixedHoliday(year, 6, 19));
  add(observedFixedHoliday(year, 7, 4));
  add(
    new Date(
      Date.UTC(year, 8, nthWeekdayOfMonth(year, 8, 1, 1))
    )
  );
  add(
    new Date(
      Date.UTC(year, 10, nthWeekdayOfMonth(year, 10, 4, 4))
    )
  );
  add(observedFixedHoliday(year, 12, 25));
  usMarketHolidayCache.set(year, holidays);
  return holidays;
}

function isUsMarketTradingDay(parts) {
  if (!parts || parts.weekday < 1 || parts.weekday > 5) return false;
  return !usMarketHolidays(parts.year).has(formatDateParts(parts));
}

function isUsMarketEarlyClose(parts) {
  if (!isUsMarketTradingDay(parts)) return false;
  const dateKey = formatDateParts(parts);
  const thanksgiving = new Date(
    Date.UTC(parts.year, 10, nthWeekdayOfMonth(parts.year, 10, 4, 4))
  );
  const dayAfterThanksgiving = new Date(thanksgiving);
  dayAfterThanksgiving.setUTCDate(dayAfterThanksgiving.getUTCDate() + 1);
  if (dateKey === dayAfterThanksgiving.toISOString().slice(0, 10)) return true;
  if (parts.month === 12 && parts.day === 24) return true;
  if (parts.month === 7 && parts.day === 3) return true;
  return false;
}

function usSessionClock(parts) {
  const earlyClose = isUsMarketEarlyClose(parts);
  return {
    earlyClose,
    regularEnd: earlyClose ? 13 * 60 : 16 * 60,
    postStart: earlyClose ? 13 * 60 : 16 * 60,
    postEnd: earlyClose ? 17 * 60 : 20 * 60
  };
}

function shiftEtCalendarDay(parts, offset) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay()
  };
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

const etOffsetCache = new Map();

// 美东时间相对 UTC 的偏移（分钟，夏令时为 -240，冬令时为 -300），按小时缓存。
function etOffsetMinutes(timestamp) {
  const bucket = Math.floor(timestamp / 3600000);
  const cached = etOffsetCache.get(bucket);
  if (cached !== undefined) return cached;
  const wholeSecond = Math.floor(timestamp / 1000) * 1000;
  const parts = Object.fromEntries(
    ET_CLOCK_FORMATTER.formatToParts(new Date(wholeSecond)).map((p) => [p.type, p.value])
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second)
  );
  const offset = (asUtc - wholeSecond) / 60000;
  if (etOffsetCache.size > 5000) etOffsetCache.clear();
  etOffsetCache.set(bucket, offset);
  return offset;
}

// 把美东当地壁钟时间转成 epoch 毫秒，自动处理夏令时。
function etWallToEpoch(year, month, day, hour, minute) {
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const firstPass = wallClock - etOffsetMinutes(wallClock) * 60000;
  return wallClock - etOffsetMinutes(firstPass) * 60000;
}

function parseEtTimestamp(value) {
  const raw = String(value || '');
  if (!raw) return null;
  if (/Z|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const utc = Date.parse(raw);
    return Number.isFinite(utc) ? utc : null;
  }
  const shortMatch = raw.match(
    /^(\d{1,2})\/(\d{1,2})(?:[ T]+)(\d{1,2}):(\d{2})(?::(\d{2}))?/
  );
  if (shortMatch) {
    const now = Date.now();
    const currentYear = getEtParts(new Date(now)).year;
    let timestamp = etWallToEpoch(
      currentYear,
      Number(shortMatch[1]),
      Number(shortMatch[2]),
      Number(shortMatch[3]),
      Number(shortMatch[4])
    );
    if (timestamp > now + 2 * 86400000) {
      timestamp = etWallToEpoch(
        currentYear - 1,
        Number(shortMatch[1]),
        Number(shortMatch[2]),
        Number(shortMatch[3]),
        Number(shortMatch[4])
      );
    }
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return etWallToEpoch(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5])
  );
}

function etDateString(timestamp) {
  const parts = getEtParts(new Date(timestamp));
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

// 夜盘横跨自然日（20:00~次日 04:00），午夜后仍归属开始那一晚，避免 0 点清空已累积的夜盘分时。
function sessionTradeDate(session, timestamp) {
  const parts = getEtParts(new Date(timestamp));
  if (session === 'overnight' && parts.hour < 4) {
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
    return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
      shifted.getUTCDate()
    )}`;
  }
  return etDateString(timestamp);
}

// 返回某个时段在给定参考时间下的时间边界（epoch 毫秒）。
function sessionBounds(period, referenceTimestamp) {
  const parts = getEtParts(new Date(referenceTimestamp));
  const clock = usSessionClock(parts);
  const shiftDay = (offset) => {
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset));
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate()
    };
  };
  const at = (dayParts, hour, minute) =>
    etWallToEpoch(dayParts.year, dayParts.month, dayParts.day, hour, minute);
  const today = shiftDay(0);
  // 04:00 是夜盘结束点，必须仍归属前一晚，否则最后一个点会被下一日的边界过滤掉。
  // 盘后结束前展示最近一次已完成的夜盘；盘后结束后才切换为当晚夜盘。
  const overnightStart = parts.minutes < clock.postEnd ? shiftDay(-1) : today;
  const overnightEnd = parts.minutes < clock.postEnd ? today : shiftDay(1);
  if (period === 'full') {
    // 盘后结束后只有次日仍是交易日才切到“当晚夜盘”窗口；周五、节前或周末晚上没有夜盘，
    // 继续展示刚收盘的完整交易日，否则窗口落在周末空档，只剩一个 20:00 起点。
    let fullEnd = parts.minutes >= 1200 ? shiftEtCalendarDay(parts, 1) : parts;
    while (!isUsMarketTradingDay(fullEnd)) fullEnd = shiftEtCalendarDay(fullEnd, -1);
    return {
      start: at(shiftEtCalendarDay(fullEnd, -1), 20, 0),
      end: at(fullEnd, 20, 0)
    };
  }
  if (period === 'pre') return { start: at(today, 4, 0), end: at(today, 9, 30) };
  if (period === 'post') {
    return {
      start: at(today, Math.floor(clock.postStart / 60), clock.postStart % 60),
      end: at(today, Math.floor(clock.postEnd / 60), clock.postEnd % 60)
    };
  }
  if (period === 'overnight') {
    return {
      start: at(
        overnightStart,
        Math.floor(clock.postEnd / 60),
        clock.postEnd % 60
      ),
      end: at(overnightEnd, 4, 0)
    };
  }
  return {
    start: at(today, 9, 30),
    end: at(today, Math.floor(clock.regularEnd / 60), clock.regularEnd % 60)
  };
}

function subSessionBounds(fullBounds, period) {
  if (!fullBounds || !Number.isFinite(fullBounds.end) || period === 'full') return fullBounds;
  // 提前收盘日的 19:59 已过盘后结束，按全天左端定位前一晚的夜盘。
  if (period === 'overnight' && Number.isFinite(fullBounds.start)) {
    const overnight = sessionBounds('overnight', fullBounds.start + 60000);
    return { start: fullBounds.start, end: overnight.end };
  }
  return sessionBounds(period, fullBounds.end - 60000);
}

function isIndexPeriodTrading(period, referenceTimestamp = Date.now()) {
  if (period === 'full') {
    return isUsMarketTradingDay(getEtParts(new Date(referenceTimestamp)));
  }
  if (period === 'overnight') {
    const parts = getEtParts(new Date(referenceTimestamp));
    const bounds = sessionBounds('overnight', referenceTimestamp);
    return (
      isClockInPeriod(parts, 'overnight') &&
      isUsMarketTradingDay(getEtParts(new Date(bounds.end - 60000)))
    );
  }
  const parts = getEtParts(new Date(referenceTimestamp));
  if (!isUsMarketTradingDay(parts)) return false;
  if (period === 'regular') {
    const clock = usSessionClock(parts);
    return parts.minutes >= 570 && parts.minutes < clock.regularEnd;
  }
  return isClockInPeriod(parts, period);
}

function isClockInPeriod(parts, period) {
  const clock = usSessionClock(parts);
  if (period === 'overnight') {
    return parts.minutes < 240 || parts.minutes >= clock.postEnd;
  }
  if (period === 'pre') return parts.minutes >= 240 && parts.minutes < 570;
  if (period === 'regular') {
    return parts.minutes >= 570 && parts.minutes < clock.regularEnd;
  }
  if (period === 'post') {
    return parts.minutes >= clock.postStart && parts.minutes < clock.postEnd;
  }
  return false;
}

function previousTradingDayReference(timestamp) {
  const parts = getEtParts(new Date(timestamp));
  for (let offset = 1; offset <= 14; offset += 1) {
    const candidate = shiftEtCalendarDay(parts, -offset);
    if (!isUsMarketTradingDay(candidate)) continue;
    return etWallToEpoch(
      candidate.year,
      candidate.month,
      candidate.day,
      parts.hour,
      parts.minute
    );
  }
  return timestamp;
}

function mostRecentCompletedIndexPeriodReference(period, timestamp) {
  const bounds = sessionBounds(period, timestamp);
  if (
    Number.isFinite(bounds?.end) &&
    bounds.end <= timestamp &&
    isUsMarketTradingDay(getEtParts(new Date(bounds.end - 60000)))
  ) {
    return timestamp;
  }
  if (period === 'overnight') {
    // On a closed weekend evening, Friday at the same hour points into Saturday.
    const date = mostRecentCompletedTradingDate(timestamp);
    return parseEtTimestamp(date + ' 12:00:00');
  }
  return previousTradingDayReference(timestamp);
}

// 休市日的钟点落在盘前、盘中、盘后或夜盘时，重放最近一个已完成交易日的真实分时。
// 不用当前价铺一条横线。
function indexSessionIsLive(period, timestamp = Date.now()) {
  return isIndexPeriodTrading(period, timestamp);
}

function mostRecentCompletedTradingDate(referenceTimestamp = Date.now()) {
  const parts = getEtParts(new Date(referenceTimestamp));
  const clock = usSessionClock(parts);
  const startOffset =
    isUsMarketTradingDay(parts) && parts.minutes >= clock.regularEnd ? 0 : 1;
  for (let offset = startOffset; offset <= 15; offset += 1) {
    const candidate = shiftEtCalendarDay(parts, -offset);
    if (isUsMarketTradingDay(candidate)) return formatDateParts(candidate);
  }
  return null;
}

function getSession(etParts = getEtParts()) {
  const { minutes } = etParts;
  const clock = usSessionClock(etParts);
  const todayTrading = isUsMarketTradingDay(etParts);
  const nextTrading = isUsMarketTradingDay(shiftEtCalendarDay(etParts, 1));
  const overnight =
    (minutes < 240 && todayTrading) ||
    (minutes >= clock.postEnd && nextTrading);
  if (overnight) return 'overnight';
  if (!todayTrading) return 'closed';
  if (minutes >= 240 && minutes < 570) return 'pre';
  if (minutes >= 570 && minutes < clock.regularEnd) return 'regular';
  if (minutes >= clock.postStart && minutes < clock.postEnd) return 'post';
  return 'closed';
}

function formatEt(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);
}

function formatBeijing(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);
}

const SESSION_LABELS = {
  overnight: '夜盘',
  pre: '盘前',
  regular: '盘中',
  post: '盘后',
  closed: '休市'
};

// 自适应刷新间隔：活跃时段 1s，夜盘 1.5s，休市低频更新。
const REFRESH_TARGET_MS = {
  pre: 1000,
  regular: 1000,
  post: 1000,
  overnight: 1500,
  closed: 10000
};

function refreshTargetMs(session) {
  return Math.max(REFRESH_TARGET_MS[session] || REFRESH_TARGET_MS.closed, REFRESH_MS);
}

function resetForNewDay(stock, prevClose) {
  if (stock.prevClose !== null && stock.prevClose !== undefined && prevClose) {
    if (Math.abs(stock.prevClose - prevClose) > 0.0001) {
      stock.pre = sessionValue();
      stock.regular = sessionValue();
      stock.post = sessionValue();
      stock.overnight = sessionValue();
      stock.full = sessionValue();
    }
  }
  if (prevClose) stock.prevClose = round(prevClose, 3);
}

// 交易日切换时保留已经走过的分时，而不是整段丢掉。全天图要能把这段历史和后来的切片拼回去。
function rolloverMinuteSeries(stock, nextTradeDate) {
  if (!stock || !nextTradeDate) return;
  if (!stock.tradeDate || stock.tradeDate === nextTradeDate) return;
  if (stock.minutes) {
    stock.minuteHistory = stock.minuteHistory || {};
    stock.minuteHistory[stock.tradeDate] = cleanMinuteBucket(stock.minutes) || stock.minutes;
    stock.minuteHistory = pruneMinuteHistory(stock.minuteHistory);
  }
  stock.minutes = null;
}

function collectStockMinutePoints(stock, period, start = -Infinity, end = Infinity) {
  const series = [];
  const push = points => {
    // Avoid expanding days of packed history on every single-session poll.
    if (isPackedMinuteSeries(points) &&
        (points.timestamp[points.n - 1] < start || points.timestamp[0] > end)) return;
    for (const point of unpackMinuteSeries(points)) series.push(point);
  };
  push(stock?.minutes?.[period]);
  const history = stock?.minuteHistory;
  if (history && typeof history === 'object') {
    for (const bucket of Object.values(history)) push(bucket?.[period]);
  }
  return series;
}

function appendMinutePoint(stock, period, price, changePct, timestamp) {
  if (price === null || price === undefined || !Number.isFinite(price)) return;
  stock.minutes = stock.minutes || { pre: [], regular: [], post: [], overnight: [] };
  const series = stock.minutes[period] || (stock.minutes[period] = []);
  const now = Number.isFinite(timestamp) ? timestamp : Date.now();
  const last = series[series.length - 1];
  if (last && now < last.timestamp) return;
  // 与真实分钟线一致，按 1 分钟粒度累积备用分时；否则 8 小时夜盘会在点数上限处丢掉前半夜。
  if (last && now - last.timestamp < 60000) {
    // 只刷新这一分钟的最新价，时间戳保持不变，否则时间窗口一直滑动、永远攒不出第二个点。
    last.price = round(price, 3);
    last.changePct = round(changePct, 2);
    return;
  }
  if (
    last &&
    Math.abs(Number(last.price) - Number(price)) < 0.0001 &&
    Math.abs(Number(last.changePct) - Number(changePct)) < 0.0001
  ) {
    // 数据源在没有成交时仍会重复推送同一价格，不把重复值延长成一条假横线。
    return;
  }
  series.push({
    timestamp: now,
    price: round(price, 3),
    changePct: round(changePct, 2)
  });
  const cap = MINUTE_PERIOD_CAP[period] || 1000;
  if (series.length > cap) series.splice(0, series.length - cap);
}

// Keep source provenance out of the stock/minute snapshots used for index calculations.
// In particular, sessionBase can be a live price masquerading as prevClose.
const quoteInputs = new WeakMap();
const reportedAfterRates = new WeakMap();

function mergeFutu(stock, row, session, etLabel, list, now) {
  const nowTs = now.getTime();
  const market = String(row.market || marketForSymbol(stock.symbol)).toUpperCase() === 'HK' ? 'HK' : 'US';
  const priorClose = num(row.prevClose);
  const lastPrice = num(row.lastPrice);
  quoteInputs.set(stock, { priorClose, lastPrice, session });
  const sessionBase = priorClose || lastPrice;
  const marketCap = num(row.marketCap);
  const prePrice = num(row.prePrice);
  const afterPrice = num(row.afterPrice);
  const overnightPrice = num(row.overnightPrice);
  const regularHigh = num(row.highPrice);
  const regularLow = num(row.lowPrice);
  const preHigh = num(row.preHighPrice);
  const preLow = num(row.preLowPrice);
  const afterHigh = num(row.afterHighPrice);
  const afterLow = num(row.afterLowPrice);
  const overnightHigh = num(row.overnightHighPrice);
  const overnightLow = num(row.overnightLowPrice);
  const historyHigh = num(row.historyHighPrice);
  const historyLow = num(row.historyLowPrice);
  const regularChangeRate = num(row.regularChangeRate);
  const regularChangePct = regularChangeRate ?? pct(priorClose, lastPrice);
  const validExtendedPrice = (value) => {
    if (!value || !sessionBase) return false;
    const move = Math.abs(pct(sessionBase, value) ?? 0);
    return !(move > 65 && Math.abs(regularChangeRate ?? 0) < 30);
  };
  const validPrePrice = validExtendedPrice(prePrice);
  const validAfterPrice = validExtendedPrice(afterPrice);
  const validOvernightPrice = validExtendedPrice(overnightPrice);
  resetForNewDay(stock, sessionBase);
  stock.name = list.find((c) => c.symbol === stock.symbol)?.name || stock.name;
  stock.category = stock.category || CATEGORY_BY_SYMBOL[stock.symbol] || '其他';
  stock.market = market;
  stock.marketCapCurrency = market === 'HK' ? 'HKD' : 'USD';
  const hkTradeDate =
    market === 'HK' && /^\d{4}-\d{2}-\d{2}/.test(String(row.updateTime || ''))
      ? String(row.updateTime).slice(0, 10)
      : null;
  const tradeDate = String(row.tradeDate || hkTradeDate || sessionTradeDate(session, nowTs)).slice(
    0,
    10
  );
  rolloverMinuteSeries(stock, tradeDate);
  stock.tradeDate = tradeDate;
  stock.prevClose = round(sessionBase, 3);
  if (marketCap) stock.marketCap = round(marketCap, 0);
  const listingDate = knownListingDate(row.listingDate) || knownListingDate(stock.listingDate);
  if (listingDate) stock.listingDate = listingDate;
  else delete stock.listingDate;
  if (positivePrice(historyHigh)) stock.historyHigh = round(historyHigh, 3);
  if (positivePrice(historyLow)) {
    stock.historyLow = round(historyLow, 3);
  } else if (!positivePrice(stock.historyLow)) {
    delete stock.historyLow;
  }
  stock.historyQuoteValid = Boolean(positivePrice(historyHigh) && positivePrice(historyLow));

  stock.regular = sessionValue(
    lastPrice,
    regularChangePct,
    row.updateTime,
    etLabel,
    regularHigh,
    regularLow
  );

  // 港股没有美股盘前、盘后和夜盘。保留空值，避免把不存在的时段伪装成 0%。
  if (market === 'HK') {
    stock.pre = sessionValue();
    stock.post = sessionValue();
    stock.overnight = sessionValue();
    stock._hasFutuOvernight = false;
    stock.full = sessionValue(
      lastPrice,
      regularChangePct,
      row.updateTime,
      etLabel,
      regularHigh,
      regularLow
    );
    appendMinutePoint(stock, 'regular', lastPrice, regularChangePct, nowTs);
    return;
  }

  if (session === 'pre' && validPrePrice) {
    stock.pre = sessionValue(
      prePrice,
      num(row.preChangeRate) ?? pct(sessionBase, prePrice),
      row.preTime || row.updateTime,
      etLabel,
      preHigh,
      preLow
    );
    appendMinutePoint(
      stock,
      'pre',
      prePrice,
      num(row.preChangeRate) ?? pct(sessionBase, prePrice),
      nowTs
    );
  } else if (prePrice && !validPrePrice) {
    stock.pre = sessionValue();
  }
  if (validAfterPrice) {
    stock.post = sessionValue(
      afterPrice,
      num(row.afterChangeRate) ?? pct(sessionBase, afterPrice),
      row.afterTime || row.updateTime,
      etLabel,
      afterHigh,
      afterLow
    );
    if (session !== 'post' && !row.afterTime && num(row.afterChangeRate) !== null) {
      reportedAfterRates.set(stock.post, num(row.afterChangeRate));
    }
    if (session === 'post') {
      appendMinutePoint(
        stock,
        'post',
        afterPrice,
        num(row.afterChangeRate) ?? pct(sessionBase, afterPrice),
        nowTs
      );
    }
  } else if (afterPrice && !validAfterPrice) {
    stock.post = sessionValue();
  }
  if (session === 'overnight' && validOvernightPrice) {
    stock.overnight = sessionValue(
      overnightPrice,
      num(row.overnightChangeRate) ?? pct(sessionBase, overnightPrice),
      row.overnightTime || row.updateTime,
      etLabel,
      overnightHigh,
      overnightLow
    );
    appendMinutePoint(
      stock,
      'overnight',
      overnightPrice,
      num(row.overnightChangeRate) ?? pct(sessionBase, overnightPrice),
      nowTs
    );
  } else if (overnightPrice && !validOvernightPrice) {
    stock.overnight = sessionValue();
  }
  if (session === 'regular') {
    appendMinutePoint(
      stock,
      'regular',
      lastPrice,
      regularChangePct,
      nowTs
    );
  }

  if (!stock.pre || stock.pre.price === null || stock.pre.price === undefined) {
    stock.pre = sessionValue(sessionBase, 0, row.updateTime, '暂无盘前价');
  }
  if (!stock.post || stock.post.price === null || stock.post.price === undefined) {
    stock.post = sessionValue(sessionBase, 0, row.updateTime, '上一交易日收盘');
  }
  if (!stock.overnight || stock.overnight.price === null || stock.overnight.price === undefined) {
    stock.overnight = sessionValue(sessionBase, 0, row.updateTime, '上一交易日收盘');
  }
  stock._hasFutuOvernight = true;

  let fullPrice = lastPrice;
  if (session === 'pre' && validPrePrice) fullPrice = prePrice;
  if (session === 'post' && validAfterPrice) fullPrice = afterPrice;
  if (session === 'overnight' && validOvernightPrice) fullPrice = overnightPrice;
  const fullHighs = [stock.pre?.high, stock.regular?.high, stock.post?.high, stock.overnight?.high].filter(
    Number.isFinite
  );
  const fullLows = [stock.pre?.low, stock.regular?.low, stock.post?.low, stock.overnight?.low].filter(
    Number.isFinite
  );
  stock.full = sessionValue(
    fullPrice,
    pct(sessionBase, fullPrice),
    row.updateTime,
    etLabel,
    fullHighs.length ? Math.max(...fullHighs) : null,
    fullLows.length ? Math.min(...fullLows) : null
  );
}

function parseSina(text) {
  const result = {};
  const re = /hq_str_gb_([a-z]+)="([^"]*)"/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const symbol = match[1].toUpperCase();
    const fields = match[2].split(',');
    result[symbol] = {
      name: fields[0] || '',
      regularPrice: num(fields[1]),
      regularChangePct: num(fields[2]),
      regularTime: fields[3] || '',
      regularChange: num(fields[4]),
      open: num(fields[5]),
      high: num(fields[6]),
      low: num(fields[7]),
      extPrice: num(fields[21]),
      extChangePct: num(fields[22]),
      extChange: num(fields[23]),
      extTime: fields[24] || '',
      regularCloseTime: fields[25] || '',
      prevClose: num(fields[26]),
      marketCap: num(fields[12])
    };
  }
  return result;
}

function mergeSina(stock, quote, session, nowIso, etLabel, list, now) {
  const nowTs = now.getTime();
  const lastPrice = quote.regularPrice;
  const priorPriorClose = quote.prevClose;
  quoteInputs.set(stock, { priorClose: priorPriorClose, lastPrice, session });
  const sessionBase = priorPriorClose || lastPrice;
  const extPrice = quote.extPrice;
  resetForNewDay(stock, sessionBase);
  stock.name = list.find((c) => c.symbol === stock.symbol)?.name || quote.name || stock.name;
  stock.category = stock.category || CATEGORY_BY_SYMBOL[stock.symbol] || '其他';
  stock.market = 'US';
  stock.marketCapCurrency = 'USD';
  const tradeDate = sessionTradeDate(session, nowTs);
  rolloverMinuteSeries(stock, tradeDate);
  stock.tradeDate = tradeDate;
  stock.prevClose = round(sessionBase, 3);
  if (quote.marketCap) stock.marketCap = round(quote.marketCap, 0);
  stock._hasFutuOvernight = false;

  if (lastPrice && priorPriorClose) {
    stock.regular = sessionValue(lastPrice, pct(priorPriorClose, lastPrice), nowIso, etLabel);
    if (session === 'regular') {
      appendMinutePoint(stock, 'regular', lastPrice, pct(priorPriorClose, lastPrice), nowTs);
    }
  }
  if (session === 'pre' && extPrice && sessionBase) {
    const change = quote.extChangePct ?? pct(sessionBase, extPrice);
    stock.pre = sessionValue(extPrice, change, nowIso, etLabel);
    appendMinutePoint(stock, 'pre', extPrice, change, nowTs);
  } else if (session === 'post' && extPrice && sessionBase) {
    const change = quote.extChangePct ?? pct(sessionBase, extPrice);
    stock.post = sessionValue(extPrice, change, nowIso, etLabel);
    appendMinutePoint(stock, 'post', extPrice, change, nowTs);
  }

  if (!stock.pre || stock.pre.price === null || stock.pre.price === undefined) {
    stock.pre = sessionValue(sessionBase, 0, nowIso, '暂无盘前价');
  }
  if (!stock.post || stock.post.price === null || stock.post.price === undefined) {
    stock.post = sessionValue(sessionBase, 0, nowIso, '上一交易日收盘');
  }
  if (!stock.overnight || stock.overnight.price === null || stock.overnight.price === undefined) {
    stock.overnight = sessionValue(sessionBase, 0, nowIso, '上一交易日收盘');
  }

  let fullPrice = lastPrice;
  if ((session === 'pre' || session === 'post') && extPrice) fullPrice = extPrice;
  stock.full = sessionValue(fullPrice, pct(sessionBase, fullPrice), nowIso, etLabel);
}

async function fetchSina(list) {
  const symbols = list
    .filter((item) => marketForSymbol(item.symbol) === 'US')
    .map((c) => `gb_${c.symbol.toLowerCase()}`)
    .join(',');
  if (!symbols) return {};
  const url = `https://hq.sinajs.cn/list=${symbols}`;
  const response = await fetch(url, {
    headers: {
      Referer: 'https://finance.sina.com.cn',
      'User-Agent': 'Mozilla/5.0'
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`新浪接口 HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buffer);
  const parsed = parseSina(text);
  return parsed;
}

async function fetchSinaMinute(symbol, signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)) {
  if (marketForSymbol(symbol) !== 'US') return [];
  const url = `https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20x=/US_MinKService.getMinK?symbol=${encodeURIComponent(
    symbol.toLowerCase()
  )}&type=1`;
  const response = await fetch(url, {
    headers: {
      Referer: 'https://finance.sina.com.cn',
      'User-Agent': 'Mozilla/5.0'
    },
    signal
  });
  if (!response.ok) throw new Error(`分钟接口 HTTP ${response.status}`);
  const text = await response.text();
  const match = text.match(/=\(([\s\S]*)\)/);
  if (!match) throw new Error('分钟接口返回格式异常');
  const parsed = JSON.parse(match[1]);
  if (!Array.isArray(parsed)) throw new Error('分钟接口未返回数组');
  return parsed.map((row) => ({
    time: row.d || '',
    open: num(row.o),
    high: num(row.h),
    low: num(row.l),
    close: num(row.c),
    volume: num(row.v)
  }));
}

const indexTrendCache = new Map();
const indexSessionSeriesCache = new Map();
const indexTrendFailureUntil = new Map();
const indexGiwFailureUntil = new Map();
const indexFutuWebFailureUntil = new Map();
const indexQuoteCache = new Map();
const indexFeedInFlight = new Map();
const FUTU_INDEX_QUOTE = '富途 OpenD 指数快照';
const indexFeeds = { openDReady: isOpenDListening, trend: fetchIndexTrend, quote: fetchIndexQuote };

// Share each upstream request across fast polls, full/regular views and manual
// refreshes. A slow trend provider must never hold up a live snapshot.
function refreshIndexFeed(indexKey, kind) {
  const key = indexKey + ':' + kind;
  if (!indexFeedInFlight.has(key)) {
    const task = Promise.resolve().then(() => indexFeeds[kind](indexKey))
      .finally(() => indexFeedInFlight.delete(key));
    indexFeedInFlight.set(key, task);
  }
  return indexFeedInFlight.get(key);
}

const indexPreviousCloseCache = new Map();
let indexPreviousCloseLoaded = false;
const indexYearRangeCache = new Map();
const indexYearRangeInFlight = new Map();
let indexYearRangeLoaded = false;
const INDEX_YEAR_RANGE_TTL_MS = 6 * 60 * 60 * 1000;
let indexTrendSnapshotLoaded = false;
let indexTrendPersistTimestamp = 0;
let indexTrendPersistInFlight = false;

let savedBaskets = null;
let basketSaveTimer = null;

function scheduleBasketSave() {
  if (basketSaveTimer) return;
  // Coalesce the trading dates of a multi-day build into the usual trend snapshot.
  basketSaveTimer = setTimeout(() => {
    basketSaveTimer = null;
    persistIndexTrendSnapshots();
  }, 31000).unref();
}

function indexTrendSnapshotPayload() {
  const baskets = {};
  const indexes = {};
  for (const key of Object.keys(INDEX_MARKET_SECIDS)) {
    const trend = cleanIndexTrend(key, indexTrendCache.get(key));
    if (trend) indexes[key] = trend;
    baskets[key] = Array.from(contexts?.[key]?.indexDays || [], ([date, day]) => ({
      date, weights: day.weights, weightSource: day.weightSource, weightDate: day.weightDate,
      snapshot: day.snapshot?.members.map(m => m.symbol),
      history: day.history?.members.map(m => m.symbol)
    }));
  }
  return {
    version: 3,
    updatedAt: new Date().toISOString(),
    indexes,
    sessions: Object.fromEntries(cleanSnapshotSessions(indexSessionSeriesCache)),
    baskets
  };
}

function* cleanSnapshotSessions(entries) {
  for (const [key, value] of entries) {
    if (!Array.isArray(value?.rows) || value.rows.length < 2) continue;
    const [indexKey, ...suffix] = key.split(':');
    const rows = cleanSessionMinutes(indexKey, suffix.at(-2), mergeIndexSeries([value.rows], null));
    if (rows.length >= 2) yield [key, {
      rows, updatedAt: Number(value.updatedAt) || Date.parse(value.updatedAt || '') || Date.now()
    }];
  }
}

function restoreDailyBaskets(baskets) {
  for (const key of Object.keys(INDEX_MARKET_SECIDS)) {
    const ctx = contexts[key];
    if (!ctx || !Array.isArray(baskets?.[key])) continue;
    for (const entry of baskets[key].slice(-24)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry?.date)) continue;
      const rows = Object.entries(entry.weights || {}).map(([symbol, weight]) => ({symbol, weight}));
      const weights = validatedWeights(rows, ctx.constituents);
      // A crash may leave an older curve beside a new GIW or ETF snapshot.
      const synced = syncedSelection(ctx, entry.date);
      if (!weights || (synced && !sameWeights(weights, synced.weights))) {
        invalidateCompositeCaches(key);
        continue;
      }
      ctx.indexDays ??= new Map();
      const day = synced ? { ...synced } : { weights, weightSource: entry.weightSource, weightDate: entry.weightDate };
      for (const scope of ['snapshot', 'history']) {
        if (!Array.isArray(entry[scope])) continue;
        const symbols = new Set(entry[scope]);
        const members = ctx.constituents.filter(m => symbols.has(m.symbol));
        if (members.length) day[scope] = makeBasket(day.weights, members);
      }
      ctx.indexDays.set(entry.date, day);
    }
  }
}

function loadIndexTrendSnapshots() {
  if (indexTrendSnapshotLoaded) return;
  indexTrendSnapshotLoaded = true;
  try {
    if (!fs.existsSync(INDEX_TREND_SNAPSHOT_FILE)) return;
    const parsed = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(INDEX_TREND_SNAPSHOT_FILE)).toString('utf8')
    );
    savedBaskets = parsed?.baskets;
    for (const [indexKey, value] of Object.entries(parsed?.indexes || {})) {
      const clean = cleanIndexTrend(indexKey, value);
      if (clean) indexTrendCache.set(indexKey, { ...clean, stale: true });
    }
    for (const [key, value] of cleanSnapshotSessions(Object.entries(parsed?.sessions || {}))) {
      indexSessionSeriesCache.set(key, value);
    }
  } catch (err) {
    console.error('读取指数分时缓存失败。', err.message);
  }
}

function persistIndexTrendSnapshots() {
  if (indexTrendPersistInFlight) return;
  const now = Date.now();
  if (now - indexTrendPersistTimestamp < 30000) return;
  indexTrendPersistTimestamp = now;
  indexTrendPersistInFlight = true;
  try {
    const payload = indexTrendSnapshotPayload();
    zlib.gzip(Buffer.from(JSON.stringify(payload)), { level: 6 }, (err, compressed) => {
      if (err) {
        indexTrendPersistInFlight = false;
        console.error('压缩指数分时缓存失败。', err.message);
        return;
      }
      const tempFile = `${INDEX_TREND_SNAPSHOT_FILE}.tmp`;
      fs.writeFile(tempFile, compressed, (writeError) => {
        if (writeError) {
          indexTrendPersistInFlight = false;
          console.error('写入指数分时缓存失败。', writeError.message);
          return;
        }
        fs.rename(tempFile, INDEX_TREND_SNAPSHOT_FILE, (renameError) => {
          indexTrendPersistInFlight = false;
          if (renameError) console.error('替换指数分时缓存失败。', renameError.message);
        });
      });
    });
  } catch (err) {
    indexTrendPersistInFlight = false;
    console.error('生成指数分时缓存失败。', err.message);
  }
}

function persistIndexTrendSnapshotsSync() {
  try {
    ensureDirs();
    const payload = indexTrendSnapshotPayload();
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 });
    const tempFile = `${INDEX_TREND_SNAPSHOT_FILE}.tmp`;
    fs.writeFileSync(tempFile, compressed);
    fs.renameSync(tempFile, INDEX_TREND_SNAPSHOT_FILE);
  } catch (err) {
    console.error('退出前保存指数分时缓存失败。', err.message);
  }
}

function loadIndexPreviousCloseCache() {
  if (indexPreviousCloseLoaded) return;
  indexPreviousCloseLoaded = true;
  try {
    if (!fs.existsSync(INDEX_PRECLOSE_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(INDEX_PRECLOSE_FILE, 'utf8'));
    for (const [indexKey, value] of Object.entries(parsed || {})) {
      const price = Number(value?.price);
      if (positivePrice(price) && !String(value.source).includes('东方财富')) {
        indexPreviousCloseCache.set(indexKey, {
          price, date: value.date,
          source: value.source || '历史昨收缓存',
          updatedAt: value.updatedAt || null
        });
      }
    }
  } catch (err) {
    console.error('读取指数昨收缓存失败。', err.message);
  }
}

function rememberIndexPreviousClose(indexKey, value, source, date = previousIndexDate(latestRegularDate())) {
  const price = Number(value);
  if (!Number.isFinite(price) || price <= 0) return;
  const existing = indexPreviousCloseCache.get(indexKey);
  const closeCalibration = String(source || '').includes('收盘校准');
  if (
    String(existing?.source || '').includes('Nasdaq') &&
    !String(source || '').includes('Nasdaq') &&
    !closeCalibration
  ) {
    return;
  }
  indexPreviousCloseCache.set(indexKey, {
    price, date,
    source,
    updatedAt: new Date().toISOString()
  });
  try {
    ensureDirs();
    const payload = Object.fromEntries([...indexPreviousCloseCache.entries()].sort());
    const tempFile = `${INDEX_PRECLOSE_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(payload), 'utf8');
    fs.renameSync(tempFile, INDEX_PRECLOSE_FILE);
  } catch (err) {
    console.error('写入指数昨收缓存失败。', err.message);
  }
}

function calibratePreviousCloseFromTrend(indexKey) {
  const trend = indexTrendCache.get(indexKey);
  const rows = (trend?.rows || []).filter(
    (row) => Number.isFinite(row.close) && Number.isFinite(row.ts)
  );
  if (!rows.length) return false;
  const targetDate = mostRecentCompletedTradingDate();
  if (!targetDate) return false;
  const last = rows[rows.length - 1];
  if (trend.source === '东方财富指数行情' || etDateString(last.ts) !== targetDate ||
      last.ts < periodSessionEndTs(targetDate, 'regular') - 60000) return false;
  const current = indexPreviousCloseCache.get(indexKey);
  if (
    Number.isFinite(current?.price) &&
    Math.abs(current.price - last.close) < 0.0001
  ) {
    return false;
  }
  rememberIndexPreviousClose(indexKey, last.close, '最近交易日收盘校准', targetDate);
  return true;
}

function loadIndexYearRangeCache() {
  if (indexYearRangeLoaded) return;
  indexYearRangeLoaded = true;
  try {
    if (!fs.existsSync(INDEX_YEAR_RANGE_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(INDEX_YEAR_RANGE_FILE, 'utf8'));
    for (const [indexKey, value] of Object.entries(parsed || {})) {
      const high = Number(value?.high);
      const low = Number(value?.low);
      if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
      indexYearRangeCache.set(indexKey, {
        high,
        low,
        source: value.source || 'Nasdaq 官方历史日线',
        updatedAt: value.updatedAt || null
      });
    }
  } catch (err) {
    console.error('读取指数近一年高低缓存失败。', err.message);
  }
}

function persistIndexYearRangeCache() {
  try {
    ensureDirs();
    const payload = Object.fromEntries([...indexYearRangeCache.entries()].sort());
    const tempFile = `${INDEX_YEAR_RANGE_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(payload), 'utf8');
    fs.renameSync(tempFile, INDEX_YEAR_RANGE_FILE);
  } catch (err) {
    console.error('写入指数近一年高低缓存失败。', err.message);
  }
}

function getCachedIndexYearRange(indexKey) {
  loadIndexYearRangeCache();
  return indexYearRangeCache.get(indexKey) || null;
}

function marketNumber(value) {
  const parsed = Number(String(value ?? '').replace(/[$,%\s,]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function fetchIndexYearRange(indexKey) {
  const existing = indexYearRangeInFlight.get(indexKey);
  if (existing) return existing;
  const task = fetchIndexYearRangeUncached(indexKey).finally(() => {
    if (indexYearRangeInFlight.get(indexKey) === task) {
      indexYearRangeInFlight.delete(indexKey);
    }
  });
  indexYearRangeInFlight.set(indexKey, task);
  return task;
}

async function fetchIndexYearRangeUncached(indexKey) {
  loadIndexYearRangeCache();
  const cached = indexYearRangeCache.get(indexKey);
  const cachedAt = Date.parse(cached?.updatedAt || '');
  if (cached && Number.isFinite(cachedAt) && Date.now() - cachedAt < INDEX_YEAR_RANGE_TTL_MS) {
    return cached;
  }
  const symbol = indexKey === 'sox' ? 'SOX' : indexKey === 'ndx' ? 'NDX' : null;
  if (!symbol) return null;
  const today = new Date();
  const week52Start = new Date(today);
  week52Start.setUTCDate(week52Start.getUTCDate() - 364);
  const formatDate = (date) => date.toISOString().slice(0, 10);
  const url = new URL(`https://api.nasdaq.com/api/quote/${symbol}/historical`);
  url.searchParams.set('assetclass', 'index');
  url.searchParams.set('fromdate', formatDate(week52Start));
  url.searchParams.set('todate', formatDate(today));
  url.searchParams.set('limit', '9999');
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0',
        Referer: `https://www.nasdaq.com/market-activity/index/${symbol.toLowerCase()}`
      },
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error(`Nasdaq 历史日线 HTTP ${response.status}`);
    const payload = await response.json();
    const rows = payload?.data?.tradesTable?.rows;
    if (!Array.isArray(rows) || !rows.length) throw new Error('Nasdaq 历史日线暂无数据');
    const highs = [];
    const lows = [];
    for (const row of rows) {
      const high = marketNumber(row.high);
      const low = marketNumber(row.low);
      if (Number.isFinite(high)) highs.push(high);
      if (Number.isFinite(low)) lows.push(low);
    }
    if (!highs.length || !lows.length) throw new Error('Nasdaq 历史日线高低值无效');
    const result = {
      high: Math.max(...highs),
      low: Math.min(...lows),
      source: 'Nasdaq 官方历史日线',
      updatedAt: new Date().toISOString()
    };
    indexYearRangeCache.set(indexKey, result);
    persistIndexYearRangeCache();
    return result;
  } catch (err) {
    if (cached) return { ...cached, stale: true, error: err.message };
    console.error(`读取 ${indexKey.toUpperCase()} 近一年高低失败。`, err.message);
    return null;
  }
}

function formatEtTimestamp(timestamp) {
  const parts = getEtParts(new Date(timestamp));
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(
    parts.minute
  )}:00`;
}

function getHkParts(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  };
}

function hkWallToEpoch(year, month, day, hour, minute) {
  return Date.UTC(year, month - 1, day, hour, minute) - 8 * 60 * 60 * 1000;
}

// HKEX 年度休市表（仅列工作日），半日市按连续交易结束时刻封口。
const HK_HOLIDAYS = new Set([
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03', '2026-04-06',
  '2026-04-07', '2026-05-01', '2026-05-25', '2026-06-19', '2026-07-01', '2026-10-01',
  '2026-10-19', '2026-12-25',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-03-29', '2027-04-05',
  '2027-05-13', '2027-06-09', '2027-07-01', '2027-09-16', '2027-10-01', '2027-10-08',
  '2027-12-27'
]);
const HK_HALF_DAYS = new Set([
  '2026-02-16', '2026-12-24', '2026-12-31', '2027-02-05', '2027-12-24', '2027-12-31'
]);

function hongKongSessionBounds(period, referenceTimestamp = Date.now()) {
  const parts = getHkParts(new Date(referenceTimestamp));
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6 ||
         HK_HOLIDAYS.has(day.toISOString().slice(0, 10))) {
    day.setUTCDate(day.getUTCDate() - 1);
  }
  const date = {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate()
  };
  const start = hkWallToEpoch(date.year, date.month, date.day, 9, 30);
  const end = hkWallToEpoch(date.year, date.month, date.day,
    HK_HALF_DAYS.has(formatDateParts(date)) ? 12 : 16, 0);
  return { start, end };
}

function marketSessionBounds(period, market, referenceTimestamp = Date.now()) {
  return market === 'HK'
    ? hongKongSessionBounds(period, referenceTimestamp)
    : sessionBounds(period, referenceTimestamp);
}

function parseMarketTimestamp(value, market = 'US') {
  if (market !== 'HK') return parseEtTimestamp(value);
  const raw = String(value || '');
  if (!raw) return null;
  if (/Z|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return hkWallToEpoch(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5])
  );
}

function formatMarketTimestamp(timestamp, market = 'US') {
  if (market !== 'HK') return formatEtTimestamp(timestamp);
  const parts = getHkParts(new Date(timestamp));
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(
    parts.minute
  )}:00`;
}

function isHongKongMarketOpen(timestamp = Date.now()) {
  const { start, end } = hongKongSessionBounds('regular', timestamp);
  return timestamp >= start && timestamp < end;
}

// 东方财富的美股分钟时间使用北京时间，统一转成美东壁钟时间供图表直接展示。
function eastmoneyUsTimeToEt(value) {
  const match = String(value || '').match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/
  );
  if (!match) return String(value || '');
  const beijingAsUtc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]) - 8,
    Number(match[5]),
    Number(match[6] || 0)
  );
  return formatEtTimestamp(beijingAsUtc);
}

function fetchNasdaqGiWIntraday(indexKey) {
  const symbol = indexKey === 'sox' ? 'SOX' : indexKey === 'ndx' ? 'NDX' : null;
  if (!symbol) return Promise.reject(new Error('不支持的指数'));
  const args = [
    '-sS',
    '--max-time',
    '12',
    '-A',
    'Mozilla/5.0',
    '-e',
    `https://indexes.nasdaqomx.com/Index/History/${symbol}`,
    '-X',
    'POST',
    '-d',
    `id=${symbol}`,
    'https://indexes.nasdaqomx.com/Index/IntradayChartData'
  ];
  return new Promise((resolve, reject) => {
    execFile(
      'curl',
      args,
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '[]'));
          if (!Array.isArray(parsed) || !parsed.length) {
            throw new Error('Nasdaq 官方指数分时暂无数据');
          }
          const rows = parsed
            .map((point) => {
              const value = num(point.y);
              const rawTimestamp = num(point.x);
              if (!Number.isFinite(value) || !Number.isFinite(rawTimestamp)) return null;
              // Nasdaq GIW 把美东壁钟写入 UTC 字段，需要还原成真实 ET 时间。
              const wall = new Date(rawTimestamp);
              const ts = etWallToEpoch(
                wall.getUTCFullYear(),
                wall.getUTCMonth() + 1,
                wall.getUTCDate(),
                wall.getUTCHours(),
                wall.getUTCMinutes()
              );
              return {
                time: formatEtTimestamp(ts),
                ts,
                open: value,
                high: value,
                low: value,
                close: value,
                volume: null
              };
            })
            .filter(Boolean)
            .sort((a, b) => a.ts - b.ts);
          if (!rows.length) throw new Error('Nasdaq 官方指数分时无有效点');
          const latest = parsed[parsed.length - 1];
          const previousRegularClose =
            num(latest.PrevClose) ?? num(parsed[0].PrevClose);
          resolve({
            timestamp: Date.now(),
            name: symbol,
            preClose: previousRegularClose,
            previousRegularClose,
            source: 'Nasdaq 官方指数分时',
            rows
          });
        } catch (parseError) {
          reject(parseError);
        }
      }
    );
  });
}

function extractInitialState(html) {
  const marker = 'window.__INITIAL_STATE__=';
  const start = html.indexOf(marker);
  if (start < 0) throw new Error('富途网页缺少行情初始数据');
  const jsonStart = start + marker.length;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = jsonStart; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(html.slice(jsonStart, index + 1));
      }
    }
  }
  throw new Error('富途网页行情数据不完整');
}

function fetchFutuWebIndexTrend(indexKey) {
  const symbol = indexKey === 'sox' ? '.SOX' : indexKey === 'ndx' ? '.NDX' : null;
  if (!symbol) return Promise.reject(new Error('不支持的指数'));
  const url = `https://www.futunn.com/index/${encodeURIComponent(symbol)}-US`;
  return new Promise((resolve, reject) => {
    execFile(
      'curl',
      ['-sS', '-L', '--max-time', '20', '-A', 'Mozilla/5.0', url],
      { timeout: 22000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }
        try {
          const state = extractInitialState(String(stdout || ''));
          const chart = state?.stock_charts_data?.minuteChartsData;
          if (!chart || !Array.isArray(chart.list) || chart.list.length < 2) {
            throw new Error('富途网页暂无指数分钟线');
          }
          const rows = chart.list
            .map((point) => {
              const price = num(point.cc_price);
              const seconds = num(point.time);
              if (!Number.isFinite(price) || !Number.isFinite(seconds)) return null;
              const ts = seconds * 1000;
              return {
                time: formatEtTimestamp(ts),
                ts,
                open: price,
                high: price,
                low: price,
                close: price,
                volume: num(point.volume)
              };
            })
            .filter(Boolean)
            .sort((a, b) => a.ts - b.ts);
          if (rows.length < 2) throw new Error('富途网页指数分钟线不足');
          const previousRegularClose = num(state?.stock_info?.priceLastClose);
          resolve({
            timestamp: Date.now(),
            name: state?.stock_info?.enName || symbol,
            preClose: previousRegularClose,
            previousRegularClose,
            source: '富途网页历史分时',
            rows
          });
        } catch (parseError) {
          reject(parseError);
        }
      }
    );
  });
}

function latestRegularDate(now = Date.now()) {
  return indexSessionIsLive('regular', now) ? etDateString(now) : mostRecentCompletedTradingDate(now);
}

function outsidePriceBand(price, reference, limit) {
  return reference > 0 && Math.abs(price / reference - 1) > limit;
}

function indexPriceReferences(indexKey, date) {
  const daily = dailyIndexCache.get(indexKey)?.closes || {};
  const prior = previousIndexDate(date);
  const cache = indexPreviousCloseCache.get(indexKey);
  const trend = indexTrendCache.get(indexKey);
  const last = trend?.source === '东方财富指数行情' ? null : trend?.rows?.at(-1);
  const sameDay = last && etDateString(last.ts) === date;
  return {
    previous: daily[prior] || (cache?.date === prior && cache.price) ||
      (sameDay && (trend.previousRegularClose || trend.preClose)) || null,
    close: daily[date] || (cache?.date === date && cache.price) || null,
    latest: sameDay ? last : null
  };
}

// Rows are sorted and from one ET regular session. Start with the longest
// continuous run, so a bad first minute cannot make every later price look bad.
function cleanRegularMinutes(indexKey, rows, previous, close, estimated = false) {
  const dayLimit = indexKey === 'ndx' ? 0.08 : 0.14;
  const minuteLimit = estimated ? dayLimit : indexKey === 'ndx' ? 0.035 : 0.055;
  const candidates = rows.filter(row => positivePrice(row.close));
  if (!candidates.length) return [];
  const anchor = previous || close || candidates.at(-1).close;
  const jump = (a, b) => outsidePriceBand(a.close, b.close,
    Math.abs(a.ts - b.ts) <= 5 * 60000 ? minuteLimit : dayLimit);
  let start = 0;
  let best = 0;
  let length = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (i && jump(candidates[i], candidates[i - 1])) start = i;
    const size = i - start + 1;
    if (size > length || (size === length &&
        Math.abs(candidates[start].close - anchor) < Math.abs(candidates[best].close - anchor))) {
      best = start;
      length = size;
    }
  }
  const kept = [];
  let neighbor = candidates[best];
  for (let i = best - 1; i >= 0; i--) {
    if (jump(candidates[i], neighbor)) continue;
    neighbor = candidates[i];
    kept.push(neighbor);
  }
  kept.reverse();
  neighbor = candidates[best];
  for (let i = best; i < candidates.length; i++) {
    if (jump(candidates[i], neighbor)) continue;
    neighbor = candidates[i];
    kept.push(neighbor);
  }
  // Check the level after continuity. A stale previous close must not select
  // a lone bad opening minute over an entire coherent session.
  const anchors = [previous, close].filter(positivePrice);
  const valid = kept.filter(row => !anchors.length ||
    anchors.some(price => !outsidePriceBand(row.close, price, dayLimit)));
  for (const row of valid) {
    for (const field of ['open', 'high', 'low']) {
      if (!positivePrice(row[field]) || outsidePriceBand(row[field], row.close, minuteLimit)) {
        row[field] = row.close;
      }
    }
  }
  return valid;
}

function cleanIndexTrend(indexKey, trend, { fresh = false, days = 8 } = {}) {
  if (!INDEX_MARKET_SECIDS[indexKey] || !Array.isArray(trend?.rows)) return null;
  const now = Date.now();
  const rows = mergeIndexSeries([trend.rows], { start: now - days * 86400000, end: now });
  if (!rows.length) return null;
  const date = etDateString(rows.at(-1).ts);
  const eastmoney = trend.source === '东方财富指数行情';
  if (fresh && date !== latestRegularDate(now)) return null;
  const refs = indexPriceReferences(indexKey, date);
  const reported = positivePrice(trend.previousRegularClose) || positivePrice(trend.preClose);
  const daily = dailyIndexCache.get(indexKey)?.closes || {};
  const previous = daily[previousIndexDate(date)] || reported || refs.previous;
  if (fresh && reported && outsidePriceBand(reported, daily[previousIndexDate(date)], 0.02)) return null;
  if (eastmoney) {
    // A stale feed may agree perfectly with its own stale previous close.
    if (!reported || !(refs.previous || refs.close || refs.latest) ||
        outsidePriceBand(reported, refs.previous, 0.015)) return null;
  }
  const groups = new Map();
  let bounds;
  for (const row of rows) {
    if (!bounds || row.ts > bounds.end) {
      const parts = getEtParts(new Date(row.ts));
      if (!isUsMarketTradingDay(parts)) continue;
      bounds = { ...sessionBounds('regular', row.ts), date: formatDateParts(parts) };
    }
    if (row.ts < bounds.start || row.ts > bounds.end) continue;
    if (!groups.has(bounds.date)) groups.set(bounds.date, []);
    groups.get(bounds.date).push(row);
  }
  const cleaned = [];
  for (const [key, group] of groups) {
    const base = key === date ? previous : daily[previousIndexDate(key)];
    const end = daily[key];
    if (eastmoney && key !== date && !end && !base) continue;
    const minutes = cleanRegularMinutes(indexKey, group, base, end);
    const last = minutes.at(-1);
    if (!last) continue;
    const expected = Math.min(now, periodSessionEndTs(key, 'regular'));
    if (fresh && key === date && expected - last.ts > 20 * 60000) return null;
    if (eastmoney) {
      const reference = key === date ? refs.close : end;
      if (outsidePriceBand(last.close, reference, 0.02)) continue;
      if (key === date && outsidePriceBand(last.close, refs.latest?.close, 0.035)) continue;
    }
    cleaned.push(...minutes);
  }
  if (!cleaned.length || etDateString(cleaned.at(-1).ts) !== date) return null;
  return { ...trend, preClose: previous, previousRegularClose: previous, rows: cleaned };
}

function adoptIndexTrend(indexKey, incoming) {
  const valid = cleanIndexTrend(indexKey, incoming, { fresh: true });
  if (!valid) throw new Error('指数分时日期或价位异常');
  const previous = indexTrendCache.get(indexKey);
  const fallback = valid.source === '东方财富指数行情';
  // An inferior source may fill a gap but never replace a trusted minute.
  const series = fallback ? [valid.rows, previous?.rows] : [previous?.rows, valid.rows];
  const next = cleanIndexTrend(indexKey, { ...valid, rows: series.flat(), timestamp: Date.now() });
  if (!next) throw new Error('指数合并后无有效分时');
  indexTrendCache.set(indexKey, next);
  if (process.env.SOX_SKIP_LISTEN !== '1') persistIndexTrendSnapshots();
  return next;
}

function freshIndexTrend(cached, now = Date.now()) {
  const last = cached?.rows?.at(-1);
  if (!last || cached.stale || !Number.isFinite(last.ts) || last.ts > now) return false;
  const date = latestRegularDate(now);
  if (etDateString(last.ts) !== date || last.ts < periodSessionEndTs(date, 'pre')) return false;
  const live = indexSessionIsLive('regular', now);
  const expected = live ? now : periodSessionEndTs(date, 'regular');
  return expected - last.ts <= 2 * 60000 && now - cached.timestamp < (live ? 5000 : 60000);
}

async function fetchIndexTrend(indexKey) {
  const secid = INDEX_MARKET_SECIDS[indexKey];
  if (!secid) throw new Error('不支持的指数');
  const cached = indexTrendCache.get(indexKey);
  if (freshIndexTrend(cached)) return cached;
  if (indexSessionIsLive('regular') && await indexFeeds.openDReady()) {
    try {
      const symbol = '.' + indexKey.toUpperCase();
      const rows = await fetchFutuKline(symbol, 'regular', true, 6000);
      const preClose = cachedIndexQuote(indexKey)?.prevClose;
      return adoptIndexTrend(indexKey, { source: '富途 OpenD 指数分时', rows, preClose });
    } catch {
      // OpenD may be connected without index minute permissions.
    }
  }
  if ((indexGiwFailureUntil.get(indexKey) || 0) <= Date.now()) {
    try {
      const giw = adoptIndexTrend(indexKey, await fetchNasdaqGiWIntraday(indexKey));
      indexTrendFailureUntil.delete(indexKey);
      indexGiwFailureUntil.delete(indexKey);
      rememberIndexPreviousClose(
        indexKey,
        giw.previousRegularClose,
        'Nasdaq 官方指数分时'
      );
      calibratePreviousCloseFromTrend(indexKey);
      return giw;
    } catch (err) {
      indexGiwFailureUntil.set(indexKey, Date.now() + 15000);
      console.error(
        `${indexKey.toUpperCase()} Nasdaq 官方指数分时读取失败，尝试备用源。`,
        err.message
      );
    }
  }
  if ((indexFutuWebFailureUntil.get(indexKey) || 0) <= Date.now()) {
    try {
      const futuWeb = adoptIndexTrend(indexKey, await fetchFutuWebIndexTrend(indexKey));
      indexFutuWebFailureUntil.delete(indexKey);
      rememberIndexPreviousClose(
        indexKey,
        futuWeb.previousRegularClose,
        '富途网页历史分时'
      );
      calibratePreviousCloseFromTrend(indexKey);
      return futuWeb;
    } catch (err) {
      indexFutuWebFailureUntil.set(indexKey, Date.now() + 5 * 60000);
      console.error(
        `${indexKey.toUpperCase()} 富途网页指数分时读取失败，继续尝试备用源。`,
        err.message
      );
    }
  }
  if ((indexTrendFailureUntil.get(indexKey) || 0) > Date.now()) {
    if (cached?.rows?.length) {
      return {
        ...cached,
        stale: true,
        refreshError: '指数主源暂时不可用'
      };
    }
    throw new Error('指数主源暂时不可用');
  }
  try {
    const trend = adoptIndexTrend(indexKey, await fetchEastmoneyTrend(indexKey, 2));
    indexTrendFailureUntil.delete(indexKey);
    return trend;
  } catch (err) {
    indexTrendFailureUntil.set(indexKey, Date.now() + 30000);
    if (cached?.rows?.length) return { ...cached, stale: true, refreshError: err.message };
    throw err;
  }
}

async function fetchEastmoneyTrend(indexKey, days) {
  const secid = INDEX_MARKET_SECIDS[indexKey];
  if (!secid) throw new Error('不支持的指数');
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${encodeURIComponent(
      secid
    )}&ut=fa5fd1943c7b386f172d6893dbfba10b&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13` +
    `&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=${Math.max(2, days)}&iscr=0&iscca=0`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://quote.eastmoney.com/'
    },
    signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw new Error(`多日指数接口 HTTP ${response.status}`);
  const payload = await response.json();
  const data = payload?.data;
  if (!data || !Array.isArray(data.trends)) throw new Error('多日指数接口没有数据');
  if (data.code && data.code !== secid.split('.')[1]) throw new Error('指数代码不匹配');
  const rows = data.trends
    .map((line) => {
      const fields = String(line).split(',');
      const time = eastmoneyUsTimeToEt(fields[0]);
      return {
        time,
        ts: parseEtTimestamp(time),
        open: num(fields[1]),
        close: num(fields[2]),
        high: num(fields[3]),
        low: num(fields[4]),
        volume: num(fields[5])
      };
    })
    .filter((row) => Number.isFinite(row.ts) && Number.isFinite(row.close))
    .sort((a, b) => a.ts - b.ts);
  return {
    rows,
    preClose: num(data.preClose),
    previousRegularClose: num(data.preClose),
    source: '东方财富指数行情'
  };
}

async function fetchIndexTrendWindow(indexKey, days) {
  const result = cleanIndexTrend(indexKey, await fetchEastmoneyTrend(indexKey, days),
    { fresh: true, days: 21 });
  if (!result) throw new Error('备用指数分时日期或价位异常');
  return result;
}

function validIndexQuote(indexKey, quote) {
  const now = Date.now();
  if (!positivePrice(quote?.price) || !positivePrice(quote.prevClose) ||
      !positivePrice(quote.ts) || quote.ts > now) return false;
  const date = latestRegularDate(now);
  const expected = Math.min(now, periodSessionEndTs(date, 'regular'));
  if (etDateString(quote.ts) !== date || Math.abs(expected - quote.ts) > 20 * 60000 ||
      quote.ts < periodSessionEndTs(date, 'pre') || quote.ts > periodSessionEndTs(date, 'regular') ||
      (quote.highPrice != null && quote.highPrice < quote.price) ||
      (quote.lowPrice != null && quote.lowPrice > quote.price)) return false;
  const refs = indexPriceReferences(indexKey, date);
  if (quote.source === '东方财富指数快照' && !refs.previous && !refs.close && !refs.latest) return false;
  const limit = indexKey === 'ndx' ? 0.08 : 0.14;
  return !outsidePriceBand(quote.prevClose, refs.previous, 0.015) &&
    !outsidePriceBand(quote.price, refs.close, 0.02) &&
    !outsidePriceBand(quote.price, refs.latest?.close, 0.035) &&
    (quote.amplitude == null || (quote.amplitude >= 0 && quote.amplitude <= 200 * limit)) &&
    [quote.price, quote.openPrice, quote.highPrice, quote.lowPrice, quote.averagePrice]
      .every(p => p == null || (p > 0 && !outsidePriceBand(p, quote.prevClose, limit)));
}

function cachedIndexQuote(indexKey) {
  const cached = indexQuoteCache.get(indexKey);
  return validIndexQuote(indexKey, cached) ? cached : null;
}

function freshIndexQuote(quote, now = Date.now()) {
  return quote && !quote.stale && now - quote.timestamp < (indexSessionIsLive('regular', now) ? 3000 : 60000);
}

async function fetchIndexQuote(indexKey) {
  const cached = cachedIndexQuote(indexKey);
  if (freshIndexQuote(cached)) return cached;
  if (await indexFeeds.openDReady()) {
    const symbol = '.' + indexKey.toUpperCase();
    const rows = await fetchFutuQuotes([{ symbol }]).catch(() => null);
    const row = rows?.find(item => item.symbol === symbol);
    if (row) {
      const quote = {
        price: positivePrice(row.lastPrice),
        prevClose: positivePrice(row.prevClose) || indexPriceReferences(indexKey, latestRegularDate()).previous,
        highPrice: positivePrice(row.highPrice), lowPrice: positivePrice(row.lowPrice),
        ts: parseEtTimestamp(row.updateTime), timestamp: Date.now(), source: FUTU_INDEX_QUOTE
      };
      if (validIndexQuote(indexKey, quote) &&
          (cached?.source !== FUTU_INDEX_QUOTE || quote.ts >= cached.ts)) {
        indexQuoteCache.set(indexKey, quote);
        return quote;
      }
    }
  }
  if (cached?.source === FUTU_INDEX_QUOTE) return cached;
  return fetchIndexQuoteFallback(indexKey);
}

async function fetchEastmoneyIndexQuote(indexKey) {
  const secid = INDEX_MARKET_SECIDS[indexKey];
  if (!secid) throw new Error('不支持的指数');
  const response = await fetch(
    `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(
      secid
    )}&fields=f43,f44,f45,f46,f57,f58,f60,f71,f86,f169,f170,f171`,
    {
      headers: {
        Referer: 'https://quote.eastmoney.com/',
        'User-Agent': 'Mozilla/5.0'
      },
      signal: AbortSignal.timeout(3000)
    }
  );
  if (!response.ok) throw new Error(`指数快照 HTTP ${response.status}`);
  const payload = await response.json();
  const data = payload?.data;
  const price = num(data?.f43) === null ? null : num(data.f43) / 100;
  const prevClose = num(data?.f60) === null ? null : num(data.f60) / 100;
  const openPrice = num(data?.f46) === null ? null : num(data.f46) / 100;
  const highPrice = num(data?.f44) === null ? null : num(data.f44) / 100;
  const lowPrice = num(data?.f45) === null ? null : num(data.f45) / 100;
  const averagePrice = num(data?.f71) === null ? null : num(data.f71) / 100;
  const amplitude = num(data?.f171) === null ? null : num(data.f171) / 100;
  const changeValue = num(data?.f169) === null ? null : num(data.f169) / 100;
  const changePct = num(data?.f170) === null ? null : num(data.f170) / 100;
  if (!Number.isFinite(price) || !Number.isFinite(prevClose)) {
    throw new Error('指数快照没有有效价格');
  }
  const result = {
    price,
    prevClose,
    ts: num(data.f86) * 1000,
    openPrice,
    highPrice,
    lowPrice,
    averagePrice,
    amplitude,
    changePct,
    changeValue,
    source: '东方财富指数快照'
  };
  if ((data.f57 && data.f57 !== secid.split('.')[1]) || !validIndexQuote(indexKey, result)) {
    throw new Error('东方财富指数快照日期或价位异常');
  }
  indexQuoteCache.set(indexKey, { ...result, timestamp: Date.now() });
  return result;
}

async function fetchSinaIndexQuote(indexKey) {
  const symbol = indexKey === 'sox' ? 'gb_sox' : indexKey === 'ndx' ? 'gb_ndx' : null;
  if (!symbol) throw new Error('不支持的指数');
  const response = await fetch(`https://hq.sinajs.cn/list=${symbol}`, {
    headers: {
      Referer: 'https://finance.sina.com.cn',
      'User-Agent': 'Mozilla/5.0'
    },
    signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw new Error(`指数基准 HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buffer);
  const match = text.match(/="([^"]*)"/);
  if (!match) throw new Error('指数基准返回格式异常');
  const fields = match[1].split(',');
  const price = num(fields[1]);
  const changePct = num(fields[2]);
  const changeValue = num(fields[4]);
  const prevClose =
    price !== null && changeValue !== null ? price - changeValue : null;
  if (!Number.isFinite(price) || !Number.isFinite(prevClose)) {
    throw new Error('指数基准没有有效价格');
  }
  const result = {
    price,
    prevClose,
    changePct,
    changeValue,
    ts: parseEtTimestamp(fields[3]),
    source: '新浪指数快照'
  };
  if (!validIndexQuote(indexKey, result)) throw new Error('新浪指数快照日期或价位异常');
  indexQuoteCache.set(indexKey, { ...result, timestamp: Date.now() });
  return result;
}

const indexQuoteFailures = new Map();

async function fetchIndexQuoteFallback(indexKey) {
  const failure = indexQuoteFailures.get(indexKey);
  if (failure?.until > Date.now()) {
    const cached = cachedIndexQuote(indexKey);
    if (cached) return { ...cached, stale: true };
    throw new Error(failure.message);
  }
  const errors = [];
  for (const fetcher of [fetchEastmoneyIndexQuote, fetchSinaIndexQuote]) {
    try {
      const quote = await fetcher(indexKey);
      indexQuoteFailures.delete(indexKey);
      return quote;
    } catch (err) {
      errors.push(err.message);
    }
  }
  indexQuoteFailures.set(indexKey, {
    until: Date.now() + 90000, message: errors.join('；') || '指数快照暂不可用'
  });
  const cached = cachedIndexQuote(indexKey);
  if (cached) {
    console.error(`${indexKey.toUpperCase()} 指数快照刷新失败，沿用上一份缓存。`, errors.join('；'));
    return { ...cached, stale: true };
  }
  throw new Error(errors.join('；') || '指数快照暂不可用');
}

function buildFallbackShape(indexKey, bounds) {
  const trend = indexTrendCache.get(indexKey);
  const allRows = (trend?.rows || []).filter((row) => Number.isFinite(row.close));
  let activeEnd = allRows.length - 1;
  while (
    activeEnd > 0 &&
    Math.abs(allRows[activeEnd].close - allRows[activeEnd - 1].close) < 1e-9
  ) {
    activeEnd -= 1;
  }
  const rows = allRows.slice(0, activeEnd + 1);
  if (rows.length < 4 || !bounds || bounds.end <= bounds.start) return null;
  const first = rows[0].close;
  const last = rows[rows.length - 1].close;
  const delta = last - first;
  const stride = Math.max(1, Math.ceil((rows.length - 1) / 179));
  const selected = rows.filter(
    (_, index) => index % stride === 0 || index === rows.length - 1
  );
  const duration = Math.min(Date.now(), bounds.end) - bounds.start;
  if (duration <= 0 || selected.length < 4) return null;
  return selected.map((row, index) => {
    const ratio =
      index === 0
        ? 0
        : index === selected.length - 1
          ? 1
          : Math.abs(delta) > 1e-9
            ? Math.max(-0.75, Math.min(1.75, (row.close - first) / delta))
            : index / (selected.length - 1);
    return {
      timestamp: bounds.start + (duration * index) / (selected.length - 1),
      ratio
    };
  });
}

function estimatePeriodPrice(indexKey, period, baseline, date = currentIndexDate(), stats = {}, postBase = null) {
  if (!INDEX_MARKET_SECIDS[indexKey] || !(baseline > 0)) return null;
  const ctx = contexts[indexKey];
  const changes = new Map();
  for (const { symbol } of ctx.constituents) {
    const stock = ctx.store[symbol];
    const value = stock?.[period];
    if (!value || /暂无|上一交易日收盘/.test(value.label)) continue;
    if (stock.tradeDate && stock.tradeDate !== date && period !== 'overnight' && period !== 'full') continue;
    const change = postBase
      ? pct(stock.regular?.price, value.price)
      : pct(stock.prevClose, value.price) ?? num(value.changePct);
    if (Number.isFinite(change)) changes.set(symbol, change);
  }
  if (!changes.size) return null;
  const available = ctx.constituents.filter(item => changes.has(item.symbol));
  const basket = dailyBasket(indexKey, date, available, 'snapshot');
  stats.coverage = basket.coverage;
  let weighted = 0;
  for (const member of basket.members) {
    const change = changes.get(member.symbol);
    if (change != null) member.quote = { period, change };
    weighted += member.weight * (member.quote?.period === period ? member.quote.change : 0);
  }
  return (postBase || baseline) * (1 + weighted / 100);
}

function buildSyntheticIndexSeries(
  indexKey,
  period,
  preClose,
  relativeToFirst = false,
  sectorKey = null,
  bounds = null,
  options = null
) {
  // 指数图只保留成分股分钟涨跌幅。快照涨跌幅若用另一套昨收，接到线尾会垂直掉下去。
  const preserveMinutePath = Boolean(options?.preserveMinutePath);
  const ctx = contexts?.[indexKey];
  if (!ctx?.constituents) return [];
  const nowTs = Date.now();
  const explicitBounds =
    bounds &&
    Number.isFinite(bounds.start) &&
    Number.isFinite(bounds.end) &&
    bounds.end > bounds.start
      ? bounds
      : null;
  const realIndex = Boolean(INDEX_MARKET_SECIDS[indexKey]);
  if (preserveMinutePath && realIndex &&
      !relativeToFirst && !sectorKey) {
    const reference = indexSessionIsLive(period, nowTs)
      ? nowTs : mostRecentCompletedIndexPeriodReference(period, nowTs);
    const window = explicitBounds || sessionBounds(period, reference);
    const date = etDateString(window.end - 60000);
    const closes = {
      ...trendCloses(indexKey, options?.trend, options?.quote),
      ...dailyIndexCache.get(indexKey)?.closes
    };
    const previous = previousIndexDate(date);
    if (!closes[previous] && preClose > 0) closes[previous] = preClose;
    return calibratedIndexRows(indexKey, snapshotIndexHistory(indexKey, date),
      period, 1, closes, date, options.stats).filter(row => row.ts >= window.start && row.ts <= window.end);
  }
  const boundsCoverNow = Boolean(
    explicitBounds && nowTs >= explicitBounds.start && nowTs <= explicitBounds.end
  );
  const livePeriod = explicitBounds
    ? boundsCoverNow && period === getSession(getEtParts(new Date(nowTs)))
    : period === getSession(getEtParts(new Date(nowTs)));
  const liveBounds = livePeriod ? explicitBounds || sessionBounds(period, nowTs) : null;
  const fallbackShape = liveBounds ? buildFallbackShape(indexKey, liveBounds) : null;
  let candidates = [];
  for (const item of ctx.constituents) {
    if (item.public === false) continue;
    if (sectorKey && item.sectorKey !== sectorKey) continue;
    const stock = ctx.store[item.symbol];
    const basePrice = realIndex ? num(stock?.prevClose) : sessionReferenceClose(stock, period);
    let points = collectStockMinutePoints(stock, period)
      .filter(
        (point) =>
          Number.isFinite(point.timestamp) &&
          (Number.isFinite(point.changePct) ||
            (Number.isFinite(point.price) && Number.isFinite(basePrice)))
      )
      .sort((a, b) => a.timestamp - b.timestamp);
    let lastKeptPoint = null;
    points = points.filter((point) => {
      if (
        lastKeptPoint &&
        Math.abs(Number(lastKeptPoint.price) - Number(point.price)) < 0.0001 &&
        Math.abs(Number(lastKeptPoint.changePct) - Number(point.changePct)) < 0.0001
      ) {
        return false;
      }
      lastKeptPoint = point;
      return true;
    });
    const snapshot = stock?.[period];
    const snapshotPrice = num(snapshot?.price);
    const parsedSnapshotTime =
      parseEtTimestamp(snapshot?.label) ?? parseEtTimestamp(snapshot?.time);
    const snapshotTime = Number.isFinite(parsedSnapshotTime)
      ? parsedSnapshotTime
      : Date.now();
    const snapshotBounds =
      explicitBounds ||
      sessionBounds(period, livePeriod ? nowTs : snapshotTime);
    const rightOpen = indexKey === 'ai' && ['pre', 'post', 'overnight'].includes(period);
    const inBounds = ts => ts >= snapshotBounds.start &&
      (rightOpen ? ts < snapshotBounds.end : ts <= snapshotBounds.end);
    const snapshotInBounds = inBounds(snapshotTime);
    const snapshotChangePct = realIndex
      ? (pct(basePrice, snapshotPrice) ?? num(snapshot?.changePct))
      : rightOpen && snapshotTime >= snapshotBounds.end ? null : num(snapshot?.changePct);
    const pointsInBounds = points.filter(point => inBounds(point.timestamp));
    points = pointsInBounds;
    const pointChanges = points.map((point) => num(point.changePct)).filter(Number.isFinite);
    const pointSpread = pointChanges.length
      ? Math.max(...pointChanges) - Math.min(...pointChanges)
      : 0;
    const shouldRebuildFromSnapshot =
      !preserveMinutePath &&
      livePeriod &&
      Number.isFinite(snapshotChangePct) &&
      (points.length === 0 ||
        pointsInBounds.length === 0 ||
        (pointSpread < 0.001 && Math.abs(snapshotChangePct) > 0.001) ||
        (points.length < 3 && !snapshotInBounds));
    if (shouldRebuildFromSnapshot) {
      const observationTs = Math.min(Date.now(), snapshotBounds.end);
      const duration = Math.max(0, observationTs - snapshotBounds.start);
      const steps = Math.max(1, Math.min(180, Math.ceil(duration / 300000)));
      const samples =
        fallbackShape ||
        Array.from({ length: steps + 1 }, (_, index) => ({
          timestamp: snapshotBounds.start + (duration * index) / steps,
          ratio: index / steps
        }));
      points = samples.map((sample, index) => {
        const ratio =
          index === 0
            ? 0
            : index === samples.length - 1
              ? 1
              : sample.ratio;
        const changePct = snapshotChangePct * ratio;
        return {
          timestamp: sample.timestamp,
          changePct,
          price: Number.isFinite(basePrice)
            ? basePrice * (1 + changePct / 100)
            : ratio === 1
              ? snapshotPrice
              : null,
          syntheticBaseline: index === 0
        };
      });
    } else if (
      !preserveMinutePath &&
      livePeriod &&
      points.length &&
      Number.isFinite(snapshotChangePct)
    ) {
      const lastPoint = points[points.length - 1];
      const lastChange = num(lastPoint.changePct);
      if (!Number.isFinite(lastChange) || Math.abs(lastChange - snapshotChangePct) > 0.001) {
        if (snapshotTime > lastPoint.timestamp + 30000) {
          points.push({
            timestamp: snapshotTime,
            changePct: snapshotChangePct,
            price:
              Number.isFinite(snapshotPrice)
                ? snapshotPrice
                : Number.isFinite(basePrice)
                  ? basePrice * (1 + snapshotChangePct / 100)
                  : null
          });
        } else {
          points[points.length - 1] = {
            ...lastPoint,
            changePct: snapshotChangePct,
            price:
              Number.isFinite(snapshotPrice) ? snapshotPrice : lastPoint.price
          };
        }
      }
    }
    if (
      !preserveMinutePath &&
      livePeriod &&
      !shouldRebuildFromSnapshot &&
      points.length === 0 &&
      Number.isFinite(snapshotChangePct)
    ) {
      const latestTs = Math.min(
        Math.max(snapshotTime, snapshotBounds.start),
        snapshotBounds.end
      );
      points.push({
        timestamp: snapshotBounds.start,
        changePct: 0,
        price: Number.isFinite(basePrice) ? basePrice : snapshotPrice,
        syntheticBaseline: true
      });
      if (latestTs > snapshotBounds.start) {
        points.push({
          timestamp: latestTs,
          changePct: snapshotChangePct,
          price:
            Number.isFinite(snapshotPrice)
              ? snapshotPrice
              : Number.isFinite(basePrice)
                ? basePrice * (1 + snapshotChangePct / 100)
                : null
        });
      }
    }
    // 实时补点也要在合并前过滤，避免下一时段开盘价覆盖前一段末值。
    if (rightOpen) points = points.filter(point => inBounds(point.timestamp));
    if (relativeToFirst) {
      const firstPrice = points.find((point) => Number.isFinite(point.price))?.price;
      if (Number.isFinite(firstPrice) && firstPrice > 0) {
        points = points.map((point) => ({
          ...point,
          changePct: Number.isFinite(point.price)
            ? pct(firstPrice, point.price)
            : point.changePct
        }));
      }
    }
    if ((realIndex || (explicitBounds && !boundsCoverNow)) && !points.length) continue;
    const firstPoint = points[0] || null;
    const fallbackChangePct =
      (firstPoint
        ? num(firstPoint.changePct) ??
          (Number.isFinite(firstPoint.price) && Number.isFinite(basePrice)
            ? pct(basePrice, firstPoint.price)
            : null)
        : null) ?? 0;
    candidates.push({
      symbol: item.symbol,
      weight: realIndex ? null : indexCandidateWeight(indexKey, item, stock),
      basePrice,
      points,
      fallbackChangePct: realIndex ? 0 : fallbackChangePct
    });
  }
  if (!candidates.length || !preClose) return [];
  if (realIndex) {
    const date = explicitBounds ? etDateString(explicitBounds.end - 60000) : currentIndexDate();
    const basket = dailyBasket(indexKey, date, candidates, 'snapshot');
    if (options?.stats) options.stats.coverage = basket.coverage;
    const bySymbol = new Map(candidates.map(item => [item.symbol, item]));
    candidates = basket.members.map(member => {
      const candidate = bySymbol.get(member.symbol);
      member.base ??= candidate?.basePrice;
      const points = candidate?.points || [];
      const last = member[period];
      if (last && (!points.length || last.timestamp < points[0].timestamp)) points.unshift(last);
      if (points.length) member[period] = points.at(-1);
      return { ...candidate, points, fallbackChangePct: 0, weight: member.weight,
        basePrice: member.base };
    });
  }
  const allTimes = [...new Set(candidates.flatMap((item) => item.points.map((point) => point.timestamp)))]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const sampled = [];
  let lastSample = 0;
  for (const timestamp of allTimes) {
    if (!lastSample || timestamp - lastSample >= 60000) {
      sampled.push(timestamp);
      lastSample = timestamp;
    }
  }
  if (allTimes.length && sampled[sampled.length - 1] !== allTimes[allTimes.length - 1]) {
    sampled.push(allTimes[allTimes.length - 1]);
  }
  return sampled.map((timestamp) => {
    let weighted = 0;
    let totalWeight = 0;
    for (const item of candidates) {
      let point = null;
      for (const candidate of item.points) {
        if (candidate.timestamp > timestamp) break;
        point = candidate;
      }
      const changePct = realIndex && !relativeToFirst
        ? pct(item.basePrice, point?.price) ?? num(point?.changePct) ?? 0
        : num(point?.changePct) ?? pct(item.basePrice, point?.price) ?? item.fallbackChangePct;
      weighted += changePct * item.weight;
      totalWeight += item.weight;
    }
    if (!totalWeight) return null;
    const changePct = realIndex ? weighted : weighted / totalWeight;
    const close = preClose * (1 + changePct / 100);
    return {
      time: formatEtTimestamp(timestamp),
      ts: timestamp,
      open: close,
      high: close,
      low: close,
      close,
      volume: null
    };
  }).filter(Boolean);
}

const indexMinuteHydration = new Map();
const indexMinuteHydrationAttempts = new Map();

function indexMinuteCoverage(indexKey, period, timestamps, targetCandidates, referenceTs) {
  if (!timestamps.length) return { needsHydration: true };
  const now = Date.now();
  const currentSession = getSession(getEtParts(new Date(now)));
  const bounds = sessionBounds(period, referenceTs);
  const sessionTimes = timestamps.filter(
    (timestamp) => timestamp >= bounds.start && timestamp <= bounds.end
  );
  if (!sessionTimes.length) return { needsHydration: true };
  const expectedEnd =
    period === currentSession ? Math.min(now, bounds.end) : bounds.end;
  const duration = Math.max(60000, expectedEnd - bounds.start);
  const first = sessionTimes[0];
  const last = sessionTimes[sessionTimes.length - 1];
  const startGap = Math.max(0, first - bounds.start);
  const coveredStart = Math.max(bounds.start, first);
  const coveredEnd = Math.min(expectedEnd, last + 60000);
  const coverageRatio = Math.max(0, coveredEnd - coveredStart) / duration;
  const ctx = contexts[indexKey];
  const weights = INDEX_MARKET_SECIDS[indexKey]
    ? indexWeightsForDate(indexKey, etDateString(bounds.end - 60000)) : null;
  const covered = ctx.constituents.filter(item =>
    unpackMinuteSeries(ctx.store[item.symbol]?.minutes?.[period])
      .filter(point => point.timestamp >= bounds.start && point.timestamp <= bounds.end).length > 1
  );
  const memberCoverage = weights
    ? weightCoverage(weights, covered) : covered.length / ctx.constituents.length;
  const targetShare = weights
    ? weightCoverage(weights, rankedMembers(ctx.constituents, weights, targetCandidates))
    : targetCandidates / ctx.constituents.length;
  const targetCoverage = Math.min(0.6, targetShare * 0.9);
  let largestGap = 0;
  for (let index = 1; index < sessionTimes.length; index += 1) {
    largestGap = Math.max(largestGap, sessionTimes[index] - sessionTimes[index - 1]);
  }
  const startTolerance = Math.min(10 * 60000, Math.max(60000, duration * 0.2));
  return {
    needsHydration:
      sessionTimes.length < 2 ||
      startGap > startTolerance ||
      largestGap > 6 * 60000 ||
      coverageRatio < 0.72 ||
      memberCoverage < targetCoverage,
    startGap,
    largestGap,
    coverageRatio,
    memberCoverage,
    targetCoverage
  };
}

async function hydrateIndexMinuteSeries(indexKey, period, limit = 8, referenceTs = null) {
  const ctx = contexts[indexKey];
  if (!ctx || !['pre', 'regular', 'post', 'overnight'].includes(period)) return;
  if (Number.isFinite(referenceTs)) {
    const targetBounds = sessionBounds(period, referenceTs);
    if (periodHasWalkedMinutes(indexKey, period, targetBounds)) return;
  }
  const currentTimes = new Set();
  for (const item of ctx.constituents) {
    const points = unpackMinuteSeries(ctx.store[item.symbol]?.minutes?.[period]);
    for (const point of points) {
      if (Number.isFinite(point.timestamp)) currentTimes.add(point.timestamp);
    }
  }
  const timestamps = [...currentTimes].sort((a, b) => a - b);
  const targetTs = referenceTs ?? (indexSessionIsLive(period)
    ? Date.now() : mostRecentCompletedIndexPeriodReference(period, Date.now()));
  if (!indexMinuteCoverage(indexKey, period, timestamps, limit, targetTs).needsHydration) {
    return;
  }

  const taskKey = `${indexKey}:${period}`;
  if (indexMinuteHydration.has(taskKey)) return indexMinuteHydration.get(taskKey);
  const lastAttempt = indexMinuteHydrationAttempts.get(taskKey) || 0;
  if (Date.now() - lastAttempt < 30000) return;
  indexMinuteHydrationAttempts.set(taskKey, Date.now());
  const task = (async () => {
    const date = etDateString(sessionBounds(period, targetTs).end - 60000);
    const candidates = INDEX_MARKET_SECIDS[indexKey]
      ? rankedMembers(ctx.constituents, indexWeightsForDate(indexKey, date), limit)
          .map(({ symbol }) => ctx.store[symbol] ??= { symbol })
      : ctx.constituents
          .map((item) => ctx.store[item.symbol] || { symbol: item.symbol })
          .sort((a, b) => {
            const aCovered = unpackMinuteSeries(a.minutes?.[period]).length > 1 ? 1 : 0;
            const bCovered = unpackMinuteSeries(b.minutes?.[period]).length > 1 ? 1 : 0;
            return aCovered - bCovered || (b.marketCap || 0) - (a.marketCap || 0);
          })
          .slice(0, limit);
    const isCurrent = period === getSession(getEtParts(new Date()));
    await Promise.all(
      candidates.map(async (stock) => {
        const symbol = String(stock.symbol || '').toUpperCase();
        if (!symbol) return;
        const rows = await fetchFutuKline(
          symbol,
          period,
          isCurrent,
          isCurrent ? 20000 : 45000
        ).catch(() => null);
        if (!Array.isArray(rows) || rows.length < 2) return;
        const basePrice =
          Number.isFinite(stock.prevClose) && stock.prevClose
            ? stock.prevClose
            : rows[0].open || rows[0].close;
        if (!Number.isFinite(basePrice) || !basePrice) return;
        const byTime = new Map();
        for (const point of unpackMinuteSeries(stock.minutes?.[period])) {
          if (Number.isFinite(point.timestamp)) byTime.set(point.timestamp, point);
        }
        for (const row of rows) {
          const timestamp = parseEtTimestamp(row.time);
          if (!Number.isFinite(timestamp) || !Number.isFinite(row.close)) continue;
          byTime.set(timestamp, {
            timestamp,
            time: formatEtTimestamp(timestamp),
            price: row.close,
            changePct: pct(basePrice, row.close)
          });
        }
        stock.minutes = stock.minutes || { pre: [], regular: [], post: [], overnight: [] };
        stock.minutes[period] = compactMinuteSeries(
          [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp),
          period
        );
      })
    );
  })().finally(() => {
    if (indexMinuteHydration.get(taskKey) === task) indexMinuteHydration.delete(taskKey);
    persistMinuteSnapshots();
  });
  indexMinuteHydration.set(taskKey, task);
  return task;
}

const aiMinuteBackfillState = new Map();

async function hydrateAiMinuteSeries(period) {
  if (!['pre', 'regular', 'post', 'overnight'].includes(period)) return null;
  const tradeDate = etDateString(Date.now());
  const stateKey = `${period}:${tradeDate}`;
  const previous = aiMinuteBackfillState.get(stateKey);
  if (previous?.inFlight) return previous.inFlight;
  if (
    previous &&
    Date.now() - previous.lastAttempt < (previous.complete ? 5 * 60000 : 60000)
  ) {
    return null;
  }
  const state = {
    lastAttempt: Date.now(),
    inFlight: null,
    complete: Boolean(previous?.complete)
  };
  aiMinuteBackfillState.set(stateKey, state);
  const ctx = contexts.ai;
  if (!ctx) return null;
  const bounds = sessionBounds(period, Date.now());
  const currentSession = getSession(getEtParts(new Date()));
  const isCurrentPeriod = period === currentSession;
  const eligibleCount = ctx.constituents.filter(
    (item) =>
      item.public !== false &&
      (marketForSymbol(item.symbol) === 'US' || period === 'regular')
  ).length;
  const task = Promise.all(
    ctx.constituents.map(async (item) => {
      if (item.public === false) return false;
      const market = marketForSymbol(item.symbol);
      if (market !== 'US' && period !== 'regular') return false;
      const stock = ctx.store[item.symbol] || (ctx.store[item.symbol] = {});
      let rows = [];
      try {
        if (period === 'regular' && market === 'US' && isCurrentPeriod) {
          rows = await fetchSinaMinute(item.symbol);
        }
      } catch {
        rows = [];
      }
      if (!rows.length) {
        try {
          rows = await fetchFutuKline(
            item.symbol,
            period,
            isCurrentPeriod,
            60000,
            futuAiMinutePool
          );
        } catch {
          rows = [];
        }
      }
      if (!Array.isArray(rows) || !rows.length) return false;
      const basePrice =
        sessionReferenceClose(stock, period) ||
        num(rows[0].open) ||
        num(rows[0].close);
      if (!Number.isFinite(basePrice) || basePrice <= 0) return false;
      const byTime = new Map();
      for (const point of unpackMinuteSeries(stock.minutes?.[period])) {
        if (Number.isFinite(point.timestamp) && Number.isFinite(point.price)) {
          byTime.set(point.timestamp, point);
        }
      }
      for (const row of rows) {
        const timestamp = parseMarketTimestamp(row.time, market);
        const close = num(row.close);
        if (
          !Number.isFinite(timestamp) ||
          !Number.isFinite(close) ||
          timestamp < bounds.start ||
          timestamp > bounds.end
        ) {
          continue;
        }
        byTime.set(timestamp, {
          timestamp,
          time: formatMarketTimestamp(timestamp, market),
          price: close,
          changePct: pct(basePrice, close)
        });
      }
      const sorted = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
      if (!sorted.length) return false;
      stock.minutes = stock.minutes || {
        pre: [],
        regular: [],
        post: [],
        overnight: []
      };
      stock.minutes[period] = compactMinuteSeries(sorted, period);
      return true;
    })
  )
    .then((results) => {
      const successCount = results.filter(Boolean).length;
      state.complete =
        eligibleCount > 0 &&
        successCount >= Math.ceil(eligibleCount * 0.75);
      state.successCount = successCount;
      state.eligibleCount = eligibleCount;
      return successCount;
    })
    .catch((err) => {
      console.error(`AI ${period} 分时回填失败。`, err.message);
      return 0;
    })
    .finally(() => {
      state.inFlight = null;
      persistMinuteSnapshots();
    });
  state.inFlight = task;
  return task;
}

function mergeIndexSeries(seriesList, bounds) {
  const byMinute = new Map();
  for (const rows of seriesList) {
    for (const row of rows || []) {
      if (!Number.isFinite(row?.close)) continue;
      const ts = Number.isFinite(row.ts) ? row.ts : parseEtTimestamp(row.time);
      if (!Number.isFinite(ts) || Math.abs(ts) > 8.64e15) continue;
      if (bounds && (ts < bounds.start || ts > bounds.end)) continue;
      const minuteKey = Math.floor(ts / 60000);
      byMinute.set(minuteKey, {
        ...row,
        ts,
        time: row.time || formatEtTimestamp(ts)
      });
    }
  }
  return [...byMinute.values()].sort((a, b) => a.ts - b.ts);
}

function seriesStartsLate(rows, bounds) {
  const real = (rows || []).filter(
    (row) =>
      row &&
      !row.syntheticBaseline &&
      Number.isFinite(row.ts) &&
      Number.isFinite(row.close)
  );
  if (!real.length || !bounds || !(bounds.end > bounds.start)) return false;
  const span = bounds.end - bounds.start;
  return real[0].ts - bounds.start > span * 0.18;
}

function sessionSeriesCacheKey(indexKey, period, bounds) {
  const version = INDEX_MARKET_SECIDS[indexKey] ? 'weighted:' : '';
  return `${indexKey}:${version}${period}:${bounds?.start || 0}`;
}

function cleanSessionMinutes(indexKey, period, rows) {
  if (!INDEX_MARKET_SECIDS[indexKey] || !rows.length ||
      (period !== 'regular' && period !== 'full')) return rows;
  const date = etDateString(rows.at(-1).ts);
  const open = periodSessionEndTs(date, 'pre');
  const end = periodSessionEndTs(date, 'regular');
  const refs = indexPriceReferences(indexKey, date);
  const regular = rows.filter(row => row.ts >= open && row.ts <= end);
  return [
    ...rows.filter(row => row.ts < open),
    ...cleanRegularMinutes(indexKey, regular, refs.previous || regular[0]?.sessionBase, refs.close),
    ...rows.filter(row => row.ts > end)
  ];
}

function readSessionSeries(indexKey, period, bounds) {
  if (!bounds || !Number.isFinite(bounds.start)) return [];
  const cached = indexSessionSeriesCache.get(sessionSeriesCacheKey(indexKey, period, bounds));
  if (!cached?.rows?.length) return [];
  return cleanSessionMinutes(indexKey, period, mergeIndexSeries([cached.rows], bounds));
}

function rememberSessionSeries(indexKey, period, bounds, rows) {
  if (!bounds || !Number.isFinite(bounds.start)) return rows || [];
  const merged = cleanSessionMinutes(indexKey, period,
    mergeIndexSeries([readSessionSeries(indexKey, period, bounds), rows], bounds));
  if (merged.length < 2) return merged;
  indexSessionSeriesCache.set(sessionSeriesCacheKey(indexKey, period, bounds), {
    rows: merged,
    updatedAt: Date.now()
  });
  const cutoff = Date.now() - 10 * 86400000;
  for (const [key, value] of indexSessionSeriesCache) {
    if (!key.startsWith(`${indexKey}:`)) continue;
    const start = Number(String(key).split(':').pop());
    if (
      (Number.isFinite(start) && start < cutoff) ||
      Date.now() - (value?.updatedAt || 0) > 10 * 86400000
    ) {
      indexSessionSeriesCache.delete(key);
    }
  }
  if (process.env.SOX_SKIP_LISTEN !== '1') persistIndexTrendSnapshots();
  return merged;
}

function periodHasWalkedMinutes(indexKey, period, bounds, minimumNames = 3) {
  const ctx = contexts?.[indexKey];
  if (!ctx || !bounds) return false;
  const weights = INDEX_MARKET_SECIDS[indexKey]
    ? indexWeightsForDate(indexKey, etDateString(bounds.end - 60000)) : null;
  const target = weights
    ? weightCoverage(weights, rankedMembers(ctx.constituents, weights, minimumNames))
    : minimumNames;
  let covered = 0;
  for (const item of ctx.constituents || []) {
    const points = collectStockMinutePoints(ctx.store?.[item.symbol], period).filter(
      (point) =>
        Number.isFinite(point?.timestamp) &&
        point.timestamp >= bounds.start &&
        point.timestamp <= bounds.end
    );
    if (points.length > 3) covered += weights ? weights[item.symbol] || 0 : 1;
    if (covered + 1e-12 >= target) return true;
  }
  return false;
}

function isOpenDListening() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: FUTU_HOST, port: FUTU_PORT, timeout: 800 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

// 常驻 Python 服务：进程只启动一次，请求走 stdin/stdout 的 NDJSON，避免每次请求都付 Python 启动开销。
class FutuWorker {
  constructor(role) {
    this.role = role;
    this.child = null;
    this.buffer = '';
    this.pending = new Map();
    this.nextId = 1;
    this.restartDelay = 1000;
    this.restartTimer = null;
    this.timeoutStreak = 0;
    this.stderrTail = '';
  }

  start() {
    if (this.child || this.restartTimer) return;
    let child;
    try {
      child = spawn(
        FUTU_PYTHON,
        [
          FUTU_SERVICE_SCRIPT,
          '--host',
          FUTU_HOST,
          '--port',
          String(FUTU_PORT),
          '--role',
          this.role
        ],
        { cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      );
    } catch (err) {
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });
    child.stdin.on('error', () => {});
    const onGone = () => {
      if (this.child !== child) return;
      this.child = null;
      this.buffer = '';
      if (this.stderrTail.trim()) {
        console.error(`富途服务(${this.role})已退出：${this.stderrTail.trim().slice(-500)}`);
      }
      this.rejectAll();
      this.scheduleRestart();
    };
    child.on('exit', onGone);
    child.on('error', onGone);
  }

  scheduleRestart() {
    if (this.restartTimer) return;
    const delay = this.restartDelay;
    this.restartDelay = Math.min(this.restartDelay * 2, 15000);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
      this.onRestart?.();
    }, delay);
    if (this.restartTimer.unref) this.restartTimer.unref();
  }

  onData(chunk) {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf('\n');
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (err) {
        continue;
      }
      const entry = this.pending.get(message.id);
      if (!entry) continue;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      this.restartDelay = 1000;
      this.timeoutStreak = 0;
      entry.resolve(message);
    }
  }

  rejectAll() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
  }

  request(op, params, timeoutMs, serial = false) {
    this.start();
    const child = this.child;
    if (!child || child.killed || !child.stdin.writable) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        resolve(null);
        this.timeoutStreak += 1;
        // 串行池没有其他在途任务，超时后直接终止仍阻塞在 OpenD 的进程。
        if (serial || this.timeoutStreak >= 2) this.kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, op, ...params })}\n`);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(null);
        this.kill();
      }
    });
  }

  kill() {
    if (this.child) this.child.kill();
  }
}

class FutuPool {
  constructor(role, size) {
    this.workers = Array.from({ length: size }, () => new FutuWorker(role));
  }

  request(op, params, timeoutMs) {
    let target = this.workers[0];
    for (const worker of this.workers) {
      if (worker.pending.size < target.pending.size) target = worker;
    }
    return target.request(op, params, timeoutMs);
  }
}

// Python 串行处理。把队列留在 Node 端，才能在写入 stdin 前插队或取消。
class FutuKlinePool extends FutuPool {
  queue = [];
  busy = new Set();

  constructor(role, size) {
    super(role, size);
    for (const worker of this.workers) worker.onRestart = () => this.drain();
  }

  request(op, params, timeoutMs, signal) {
    return new Promise((resolve) => {
      const job = { op, params, signal, resolve, deadline: Date.now() + timeoutMs };
      job.cancel = () => {
        const index = this.queue.indexOf(job);
        if (index >= 0) this.queue.splice(index, 1);
        job.cleanup();
        // null 会触发独立 Python 进程，排队超时不应重试。
        resolve({ ok: false, error: '富途请求已取消或超时' });
      };
      const timer = setTimeout(job.cancel, timeoutMs);
      job.cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', job.cancel);
      };
      if (signal?.aborted || timeoutMs <= 0) return job.cancel();
      // 只有 /api/kline 的交互请求和刷新带有 signal，同优先级按到达顺序处理。
      signal?.addEventListener('abort', job.cancel, { once: true });
      const firstBackground = signal ? this.queue.findIndex(item => !item.signal) : -1;
      if (firstBackground < 0) this.queue.push(job);
      else this.queue.splice(firstBackground, 0, job);
      this.drain();
    });
  }

  drain() {
    for (const worker of this.workers) {
      if (this.busy.has(worker) || worker.child?.killed || worker.restartTimer) continue;
      while (this.queue.length) {
        const job = this.queue.shift();
        const remaining = job.deadline - Date.now();
        if (remaining <= 0 || job.signal?.aborted) {
          job.cancel();
          continue;
        }
        job.cleanup();
        this.busy.add(worker);
        worker.request(job.op, job.params, remaining, true).then(job.resolve, () => job.resolve(null))
          .finally(() => {
            this.busy.delete(worker);
            this.drain();
          });
        break;
      }
    }
  }
}

const futuQuotePool = new FutuPool('quote', 1);
const futuKlinePool = new FutuKlinePool('kline', 2);
const futuAiMinutePool = new FutuPool('kline', 1);
const futuHistoryPool = new FutuPool('kline', 2);

function fetchFutuQuotesProcess(list) {
  return new Promise((resolve) => {
    const symbols = list.map((c) => c.symbol).join(',');
    execFile(
      FUTU_PYTHON,
      [FUTU_SCRIPT, '--host', FUTU_HOST, '--port', String(FUTU_PORT), '--symbols', symbols],
      { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const jsonStart = stdout.indexOf('{');
          const jsonEnd = stdout.lastIndexOf('}');
          const jsonText =
            jsonStart >= 0 && jsonEnd > jsonStart ? stdout.slice(jsonStart, jsonEnd + 1) : stdout;
          const parsed = JSON.parse(jsonText);
          if (parsed && parsed.ok && Array.isArray(parsed.rows)) {
            resolve(parsed.rows);
          } else {
            resolve(null);
          }
        } catch (parseError) {
          console.error('解析富途返回失败。', parseError.message, String(stderr).slice(0, 300));
          resolve(null);
        }
      }
    );
  });
}

async function fetchFutuQuotes(list) {
  const message = await futuQuotePool.request(
    'snapshot',
    { symbols: list.map((item) => item.symbol) },
    8000
  );
  // 常驻服务不可用（进程重启/超时）时才退回一次性子进程。
  if (message === null) return fetchFutuQuotesProcess(list);
  if (message.ok && Array.isArray(message.rows)) return message.rows;
  return null;
}

function fetchFutuTopMarketCapProcess(limit) {
  return new Promise((resolve) => {
    execFile(
      FUTU_PYTHON,
      [
        FUTU_TOP10_SCRIPT,
        '--host',
        FUTU_HOST,
        '--port',
        String(FUTU_PORT),
        '--limit',
        String(limit)
      ],
      { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const jsonStart = stdout.indexOf('{');
          const jsonEnd = stdout.lastIndexOf('}');
          const parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1));
          resolve(parsed?.ok && Array.isArray(parsed.rows) ? parsed.rows : null);
        } catch (err) {
          resolve(null);
        }
      }
    );
  });
}

const TOP10_FILTER_CACHE_MS = 10000;
const topMarketCapCache = { timestamp: 0, rows: null, inFlight: null };

function getFutuTopMarketCapShared(limit = TOP_MARKET_CAP_LIMIT) {
  const now = Date.now();
  if (
    topMarketCapCache.rows &&
    now - topMarketCapCache.timestamp < TOP10_FILTER_CACHE_MS
  ) {
    return Promise.resolve(topMarketCapCache.rows);
  }
  if (topMarketCapCache.inFlight) return topMarketCapCache.inFlight;
  topMarketCapCache.inFlight = futuQuotePool
    .request('top_market_cap', { limit }, 12000)
    .then(async (message) => {
      let rows = null;
      if (message === null) {
        rows = await fetchFutuTopMarketCapProcess(limit);
      } else if (message.ok && Array.isArray(message.rows)) {
        rows = message.rows;
      }
      if (rows && rows.length) {
        topMarketCapCache.rows = rows;
        topMarketCapCache.timestamp = Date.now();
      }
      return rows;
    })
    .finally(() => {
      topMarketCapCache.inFlight = null;
    });
  return topMarketCapCache.inFlight;
}

const FUTU_QUOTE_CACHE_MS = Math.max(900, REFRESH_MS - 100);
let futuQuoteCache = {};

function getFutuQuotesShared() {
  const cache = futuQuoteCache;
  const now = Date.now();
  if (
    cache.rows &&
    now - cache.timestamp < FUTU_QUOTE_CACHE_MS
  ) {
    return Promise.resolve(cache.rows);
  }
  if (cache.inFlight) return cache.inFlight;

  const seen = new Set();
  const union = [];
  for (const key of INDEX_KEYS) {
    for (const item of contexts[key]?.constituents || []) {
      if (item.public === false) continue;
      if (seen.has(item.symbol)) continue;
      seen.add(item.symbol);
      union.push(item);
    }
  }
  cache.inFlight = fetchFutuQuotes(union)
    .then((rows) => {
      if (rows) {
        cache.rows = rows;
        cache.timestamp = Date.now();
      }
      return rows;
    })
    .finally(() => {
      cache.inFlight = null;
    });
  return cache.inFlight;
}

function fetchFutuKlineProcess(symbol, period, isCurrent) {
  return new Promise((resolve) => {
    const args = [
      FUTU_KLINE_SCRIPT,
      '--host',
      FUTU_HOST,
      '--port',
      String(FUTU_PORT),
      '--symbol',
      symbol,
      '--period',
      period,
      '--tz-offset',
      String(Math.round(etOffsetMinutes(Date.now())))
    ];
    if (isCurrent) args.push('--current');
    execFile(
      FUTU_PYTHON,
      args,
      { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const jsonStart = stdout.indexOf('{');
          const jsonEnd = stdout.lastIndexOf('}');
          const jsonText =
            jsonStart >= 0 && jsonEnd > jsonStart ? stdout.slice(jsonStart, jsonEnd + 1) : stdout;
          const parsed = JSON.parse(jsonText);
          if (parsed && parsed.ok && Array.isArray(parsed.rows)) {
            resolve(parsed.rows);
          } else {
            resolve(null);
          }
        } catch (parseError) {
          console.error('解析富途分时返回失败。', parseError.message, String(stderr).slice(0, 300));
          resolve(null);
        }
      }
    );
  });
}

const allTimeCache = new Map();
const allTimeMetaInFlight = new Map();
const allTimeMetaMisses = new Map();
const HISTORY_RECHECK_MS = 7 * 86400000;
const HISTORY_RETRY_MS = 10 * 60000;
const klineCache = new Map();
let allTimeCacheLoaded = false;

// Each period contains raw daily extrema on one share basis. A split affects
// earlier periods only. Keep the aggregate rather than daily bars in memory.
const listingHistory = new Map();
for (const [symbol, { periods, coverageEnd }] of Object.entries(require('./listing-history.json'))) {
  let high = 0;
  let low = Infinity;
  for (const period of periods) {
    const [issued, previous] = period.shares;
    high = Math.max(period.high, high * previous / issued);
    low = Math.min(period.low, low * previous / issued);
  }
  listingHistory.set(symbol, {
    high: round(high, 3), low: round(low, 3), source: '拆合股日线档案',
    coverageStart: periods[0].start, coverageEnd
  });
}

function historyDate(value) {
  if (typeof value !== 'string') return null;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const date = us ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : value;
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) ? date : null;
}

function historyCoverageStart(value) {
  // "上市以来" is wider than any dated window and must not lose to a later start.
  if (value === '上市以来') return '0000-01-01';
  return historyDate(value);
}

function knownListingDate(value) {
  const date = historyDate(value);
  // OpenD can report the Unix epoch for unknown listings. Keep the epoch
  // valid as a history query boundary and preserve real pre-1970 listings.
  if (!date || date === '1970-01-01' || date === '1900-01-01' || date <= '0001-01-01') return null;
  const parsed = new Date(date);
  // Date.parse rolls nonexistent days (e.g. February 30) into the next month.
  return parsed.getTime() <= Date.now() && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function usableHistoryMeta(symbol, meta) {
  if (!validHistoryRange(meta?.high, meta?.low)) return false;
  const archive = listingHistory.get(symbol);
  if (archive && round(meta.low, 3) > archive.low) return false;
  if (!archive && meta.source === 'Futu OpenD' && meta.coverageStart === '上市以来') return true;
  const listing = archive?.coverageStart || knownListingDate(latestStoredStock(symbol)?.listingDate);
  if (!listing) return true; // Unverified fallbacks still expire via upgradeAfter.
  const start = historyDate(meta.coverageStart);
  const end = historyDate(meta.coverageEnd);
  return Boolean(start && start <= listing && end && end >= (archive?.coverageEnd || listing));
}

function historyRefreshDue(meta) {
  if (meta?.source === 'Futu OpenD' && meta.coverageStart === '上市以来') return false;
  const upgradeAt = Date.parse(meta?.upgradeAfter || '');
  return !Number.isFinite(upgradeAt) || Date.now() >= upgradeAt;
}

function completeHistory(symbol, meta) {
  if (!meta) return null;
  if (usableHistoryMeta(symbol, meta)) return meta;
  const archive = listingHistory.get(symbol);
  const start = historyDate(meta?.coverageStart);
  const end = historyDate(meta?.coverageEnd);
  // Never label two disjoint histories as continuous listing coverage.
  if (!archive || !start || start > archive.coverageEnd || !end || end < archive.coverageEnd) return null;
  return {
    ...mergeHistoryMeta(archive, meta),
    source: `${archive.source} + ${meta.source}`
  };
}

function rememberBoundedCache(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function historyMapHasRows(rows) {
  return Object.values(rows || {}).some((series) => Array.isArray(series) && series.length > 0);
}

function compactHistoryRows(rows, market = 'US') {
  const byTs = new Map();
  const cutoff = Date.now() - MINUTE_HISTORY_KEEP_MS;
  for (const row of rows || []) {
    const ts = Number.isFinite(row?.ts) ? row.ts : parseMarketTimestamp(row?.time, market);
    const close = num(row?.close);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || ts < cutoff) continue;
    byTs.set(ts, {
      time: row.time || formatMarketTimestamp(ts, market),
      ts,
      open: num(row.open) ?? close,
      high: num(row.high) ?? close,
      low: num(row.low) ?? close,
      close,
      volume: num(row.volume)
    });
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadAllTimeMetaCache() {
  if (allTimeCacheLoaded) return;
  allTimeCacheLoaded = true;
  try {
    if (!fs.existsSync(ALL_TIME_META_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(ALL_TIME_META_FILE, 'utf8'));
    let droppedInvalid = false;
    for (const [symbol, meta] of Object.entries(parsed || {})) {
      const range = validHistoryRange(round(meta?.high, 3), round(meta?.low, 3));
      if (!range || !usableHistoryMeta(symbol, meta)) {
        droppedInvalid = true;
        continue;
      }
      allTimeCache.set(symbol, {
        high: range.high,
        low: range.low,
        source: meta.source || '历史缓存',
        coverageStart: meta.coverageStart || null,
        coverageEnd: meta.coverageEnd || null,
        updatedAt: meta.updatedAt || null,
        upgradeAfter: meta.upgradeAfter || null
      });
    }
    if (droppedInvalid) persistAllTimeMetaCache();
  } catch (err) {
    console.error('读取历史高低缓存失败。', err.message);
  }
}

function persistAllTimeMetaCache() {
  try {
    ensureDirs();
    const payload = Object.fromEntries(
      [...allTimeCache.entries()]
        .filter(([symbol, meta]) => usableHistoryMeta(symbol, meta))
        .sort(([a], [b]) => a.localeCompare(b))
    );
    const tempFile = `${ALL_TIME_META_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(payload), 'utf8');
    fs.renameSync(tempFile, ALL_TIME_META_FILE);
  } catch (err) {
    console.error('写入历史高低缓存失败。', err.message);
  }
}

function latestStoredStock(symbol) {
  if (!contexts) return null;
  for (const key of INDEX_KEYS) {
    const value = contexts[key]?.store?.[symbol];
    if (value) return value;
  }
  return null;
}

function applyHistoryRangeToStores(symbol, high, low) {
  const range = validHistoryRange(high, low);
  if (!range || !contexts) return range;
  for (const key of INDEX_KEYS) {
    const stock = contexts[key]?.store?.[symbol];
    if (!stock) continue;
    stock.historyHigh = round(range.high, 3);
    stock.historyLow = round(range.low, 3);
  }
  return range;
}

function listingDateUnknown(symbol) {
  return !listingHistory.get(symbol)?.coverageStart &&
    !knownListingDate(latestStoredStock(symbol)?.listingDate);
}

function preserveWiderHistory(symbol, meta) {
  const existing = allTimeCache.get(symbol);
  if (!meta || !existing || !listingDateUnknown(symbol)) return meta;
  const previousStart = historyCoverageStart(existing.coverageStart);
  const nextStart = historyCoverageStart(meta.coverageStart);
  if (!previousStart || (nextStart && nextStart <= previousStart)) return meta;
  // A later window may refresh the high/low or extend coverageEnd, but it
  // cannot shrink an already cached listing-range start.
  const merged = mergeHistoryMeta(existing, meta);
  return {
    ...merged,
    coverageStart: existing.coverageStart,
    source: existing.source || merged.source
  };
}

function rememberAllTimeMeta(symbol, meta) {
  meta = preserveWiderHistory(symbol, meta);
  const range = validHistoryRange(round(meta?.high, 3), round(meta?.low, 3));
  if (!range || !usableHistoryMeta(symbol, meta)) return null;
  const normalized = {
    high: range.high,
    low: range.low,
    source: meta.source || 'Futu OpenD',
    coverageStart: meta.coverageStart || null,
    coverageEnd: meta.coverageEnd || null,
    updatedAt: new Date().toISOString(),
    upgradeAfter:
      meta.source === 'Futu OpenD' && meta.coverageStart === '上市以来'
        ? null
        : new Date(Date.now() + HISTORY_RECHECK_MS).toISOString()
  };
  allTimeCache.set(symbol, normalized);
  allTimeMetaMisses.delete(symbol);
  persistAllTimeMetaCache();
  applyHistoryRangeToStores(symbol, normalized.high, normalized.low);
  return normalized;
}

async function fetchFutuKline(
  symbol,
  period,
  isCurrent,
  timeoutMs = 20000,
  pool = futuKlinePool,
  signal
) {
  const message = await pool.request(
    'kline',
    {
      symbol,
      period,
      current: Boolean(isCurrent),
      tzOffset: Math.round(etOffsetMinutes(Date.now()))
    },
    timeoutMs,
    signal
  );
  if (message === null) return signal ? null : fetchFutuKlineProcess(symbol, period, isCurrent);
  if (message.ok && Array.isArray(message.rows)) return message.rows;
  return null;
}

async function fetchFutuHistory(symbol, days = 5, timeoutMs = 45000) {
  const message = await futuHistoryPool.request(
    'history',
    { symbol, days },
    timeoutMs
  );
  return message?.ok && Array.isArray(message.rows) ? message.rows : [];
}

function fetchFutuMetaProcess(symbol) {
  return new Promise((resolve) => {
    execFile(
      FUTU_PYTHON,
      [FUTU_META_SCRIPT, '--host', FUTU_HOST, '--port', String(FUTU_PORT), '--symbol', symbol],
      { timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const jsonStart = stdout.indexOf('{');
          const jsonEnd = stdout.lastIndexOf('}');
          const jsonText =
            jsonStart >= 0 && jsonEnd > jsonStart ? stdout.slice(jsonStart, jsonEnd + 1) : stdout;
          const parsed = JSON.parse(jsonText);
          resolve(parsed);
        } catch (parseError) {
          console.error('解析富途历史高低失败。', parseError.message, String(stderr).slice(0, 300));
          resolve(null);
        }
      }
    );
  });
}

async function fetchNasdaqChartMeta(symbol) {
  const endDate = etDateString(Date.now());
  const url = new URL(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/chart`);
  url.searchParams.set('assetclass', 'stocks');
  url.searchParams.set('fromdate', '1970-01-01');
  url.searchParams.set('todate', endDate);
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 SoxDashboard/1.0',
      Referer: `https://www.nasdaq.com/market-activity/stocks/${symbol.toLowerCase()}`
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error(`Nasdaq 历史图 HTTP ${response.status}`);
  const payload = await response.json();
  const rows = payload?.data?.chart;
  if (!Array.isArray(rows) || !rows.length) throw new Error('Nasdaq 历史图暂无数据');
  let high = null;
  let low = null;
  let coverageStart = null;
  let coverageEnd = null;
  for (const row of rows) {
    const point = row?.z || {};
    const highValue = parseMarketNumber(point.high);
    const lowValue = parseMarketNumber(point.low);
    const date = historyDate(point.dateTime);
    if (Number.isFinite(highValue) && highValue > 0) {
      high = high === null ? highValue : Math.max(high, highValue);
    }
    if (Number.isFinite(lowValue) && lowValue > 0) {
      low = low === null ? lowValue : Math.min(low, lowValue);
    }
    if (date && lowValue > 0) {
      if (!coverageStart || date < coverageStart) coverageStart = date;
      if (!coverageEnd || date > coverageEnd) coverageEnd = date;
    }
  }
  const range = validHistoryRange(high, low);
  if (!range) {
    throw new Error('Nasdaq 历史图高低值无效');
  }
  return {
    high: range.high,
    low: range.low,
    source: 'Nasdaq 官方历史图',
    coverageStart,
    coverageEnd
  };
}

async function fetchYahooChartMeta(symbol) {
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', '0');
  url.searchParams.set('period2', '9999999999');
  url.searchParams.set('interval', '1d');
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 SoxDashboard/1.0'
    },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Yahoo 历史图 HTTP ${response.status}`);
  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  if (!Array.isArray(timestamps) || !quote || !Array.isArray(quote.high) || !Array.isArray(quote.low)) {
    throw new Error('Yahoo 历史图暂无数据');
  }
  let high = null;
  let low = null;
  let coverageStart = null;
  let coverageEnd = null;
  for (let index = 0; index < timestamps.length; index += 1) {
    const highValue = Number(quote.high[index]);
    const lowValue = Number(quote.low[index]);
    const ts = Number(timestamps[index]);
    if (Number.isFinite(highValue) && highValue > 0) {
      high = high === null ? highValue : Math.max(high, highValue);
    }
    if (Number.isFinite(lowValue) && lowValue > 0) {
      low = low === null ? lowValue : Math.min(low, lowValue);
    }
    if (Number.isFinite(ts) && ts > 0 && lowValue > 0) {
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      if (!coverageStart || date < coverageStart) coverageStart = date;
      if (!coverageEnd || date > coverageEnd) coverageEnd = date;
    }
  }
  const range = validHistoryRange(high, low);
  if (!range) throw new Error('Yahoo 历史图高低值无效');
  return {
    high: range.high,
    low: range.low,
    source: 'Yahoo 历史图',
    coverageStart,
    coverageEnd
  };
}

function mergeHistoryMeta(primary, secondary) {
  const left = primary && validHistoryRange(primary.high, primary.low) ? primary : null;
  const right = secondary && validHistoryRange(secondary.high, secondary.low) ? secondary : null;
  if (!left) return right;
  if (!right) return left;
  const leftStart = historyDate(left.coverageStart);
  const rightStart = historyDate(right.coverageStart);
  const earlier = rightStart && (!leftStart || rightStart < leftStart) ? right : left;
  const leftEnd = historyDate(left.coverageEnd);
  const rightEnd = historyDate(right.coverageEnd);
  return {
    high: Math.max(left.high, right.high),
    low: Math.min(left.low, right.low),
    source: earlier.source,
    coverageStart: earlier.coverageStart,
    coverageEnd: rightEnd && (!leftEnd || rightEnd > leftEnd) ? rightEnd : leftEnd
  };
}

async function fetchFullHistoryMeta(symbol) {
  if (marketForSymbol(symbol) !== 'US') return null;
  let nasdaq = null;
  let yahoo = null;
  try {
    nasdaq = await fetchNasdaqChartMeta(symbol);
  } catch (err) {
    console.error(`读取 ${symbol} 历史高低失败。`, err.message);
  }
  try {
    yahoo = await fetchYahooChartMeta(symbol);
  } catch (err) {
    console.error(`读取 ${symbol} Yahoo 历史高低失败。`, err.message);
  }
  return mergeHistoryMeta(nasdaq, yahoo);
}

async function fetchFutuMetaUncached(symbol) {
  if (!(await indexFeeds.openDReady())) return null;
  const message = await futuKlinePool.request('meta', { symbol }, 25000) ??
    await fetchFutuMetaProcess(symbol);
  if (!message?.ok || !validHistoryRange(message.high, message.low)) {
    console.error(`读取 ${symbol} 富途历史高低失败。`, message?.error || '无有效日线');
    return null;
  }
  const { high, low, coverageStart, coverageEnd } = message;
  return { high, low, coverageStart, coverageEnd, source: 'Futu OpenD' };
}

function historyQuoteRange(symbol, stock) {
  return !listingHistory.has(symbol) && stock?.historyQuoteValid &&
    validHistoryRange(stock.historyHigh, stock.historyLow);
}

function historyWithLatestHigh(meta, stock) {
  if (!meta) return null;
  const live = positivePrice(stock?.full?.price) || positivePrice(stock?.regular?.price);
  const high = Math.max(meta.high, positivePrice(stock?.historyHigh) || 0, live || 0);
  return { ...meta, high: round(high, 3) };
}

// A snapshot file can still contain a positive fallback low after the metadata
// cache was invalidated. Restore verified history before the first quote refresh.
function restoredHistory(symbol, stock) {
  const cached = allTimeCache.get(symbol);
  const history = usableHistoryMeta(symbol, cached) ? cached : listingHistory.get(symbol);
  return historyWithLatestHigh(history, stock);
}

function availableHistory(symbol, partial = allTimeMetaMisses.get(symbol)?.partial) {
  const latest = latestStoredStock(symbol);
  const history = restoredHistory(symbol, latest) || historyWithLatestHigh(partial, latest);
  if (history) return history;
  // A repaired range can survive a bad quote in any index's snapshot. It has
  // no verified coverage, so never promote it to a live "上市以来" quote.
  for (const key of INDEX_KEYS) {
    const stock = contexts?.[key]?.store?.[symbol];
    const range = validHistoryRange(round(stock?.historyHigh, 3), round(stock?.historyLow, 3));
    if (range) return historyWithLatestHigh({ ...range, source: '历史缓存' }, stock);
  }
  return null;
}

async function fetchFutuMeta(symbol, { futuOnly = false } = {}) {
  loadAllTimeMetaCache();
  let cached = allTimeCache.get(symbol);
  if (cached && !usableHistoryMeta(symbol, cached)) {
    allTimeCache.delete(symbol);
    persistAllTimeMetaCache();
    cached = null;
  }
  const stock = latestStoredStock(symbol);
  const quote = historyQuoteRange(symbol, stock);
  if (quote) {
    const { high, low } = historyWithLatestHigh(quote, stock);
    if (cached?.source !== 'Futu OpenD' || cached.coverageStart !== '上市以来' ||
        cached.high !== high || cached.low !== low) {
      return rememberAllTimeMeta(symbol, {
        high, low, source: 'Futu OpenD', coverageStart: '上市以来', coverageEnd: etDateString(Date.now())
      });
    }
  }
  const fallback = historyWithLatestHigh(cached || listingHistory.get(symbol), stock);
  if (fallback) {
    applyHistoryRangeToStores(symbol, fallback.high, fallback.low);
    if (cached && fallback.high > cached.high) {
      cached.high = fallback.high;
      cached.updatedAt = new Date().toISOString();
      persistAllTimeMetaCache();
    }
  }
  if (cached && !historyRefreshDue(cached)) return cached;
  const miss = allTimeMetaMisses.get(symbol);
  if (miss?.retryAt > Date.now()) return availableHistory(symbol);
  const pending = allTimeMetaInFlight.get(symbol);
  if (pending) {
    // A public request joining a Futu-only warmup still needs chart fallbacks.
    if (!futuOnly) pending.futuOnly = false;
    return pending.task;
  }
  const refresh = { futuOnly };
  refresh.task = (async () => {
    // A missing/negative snapshot low is precisely when we need daily bars.
    const daily = await fetchFutuMetaUncached(symbol).catch(err => {
      console.error(`读取 ${symbol} 富途历史高低失败。`, err.message);
      return null;
    });
    let meta = completeHistory(symbol, daily);
    const chart = !meta && !refresh.futuOnly ? await fetchFullHistoryMeta(symbol) : null;
    if (chart) meta = completeHistory(symbol, chart);
    // A provider outage must not replace a previously longer history with
    // a shorter chart, even if the snapshot lacks an explicit listing date.
    const previousStart = historyCoverageStart(cached?.coverageStart);
    const nextStart = historyCoverageStart(meta?.coverageStart);
    if (meta && (!previousStart || (nextStart && nextStart <= previousStart) ||
        (previousStart && nextStart && nextStart > previousStart && listingDateUnknown(symbol)))) {
      const saved = rememberAllTimeMeta(symbol, historyWithLatestHigh(meta, latestStoredStock(symbol)));
      if (saved) return saved;
    }
    // Serve positive, incomplete bars during the cooldown without persisting
    // them as full history. A verified range or listing archive still wins.
    const partial = fallback ? null : daily || chart || miss?.partial;
    if (!refresh.futuOnly) allTimeMetaMisses.set(symbol, { retryAt: Date.now() + HISTORY_RETRY_MS, partial });
    return availableHistory(symbol, partial);
  })().finally(() => {
    allTimeMetaInFlight.delete(symbol);
  });
  allTimeMetaInFlight.set(symbol, refresh);
  return refresh.task;
}

async function historyForRequest(symbol) {
  const task = fetchFutuMeta(symbol);
  if (!allTimeMetaInFlight.has(symbol)) return task;
  const fallback = availableHistory(symbol);
  if (!fallback) return task;
  // The combined provider timeouts can exceed the proxy's read timeout.
  // Keep the shared refresh running while serving the last usable range.
  let timer;
  try {
    return await Promise.race([task, new Promise(resolve => {
      timer = setTimeout(resolve, 1500, fallback);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

const historyRepairQueued = new Set();
let historyRepairRunning = false;

function scheduleHistoryRepair(symbol) {
  if (!symbol || process.env.SOX_SKIP_LISTEN === '1') return;
  historyRepairQueued.add(symbol);
  if (historyRepairRunning) return;
  historyRepairRunning = true;
  (async () => {
    while (historyRepairQueued.size) {
      const next = historyRepairQueued.values().next().value;
      historyRepairQueued.delete(next);
      try {
        await fetchFutuMeta(next);
      } catch (err) {
        console.error(`修复 ${next} 历史高低失败。`, err.message);
      }
    }
  })().finally(() => {
    historyRepairRunning = false;
    if (historyRepairQueued.size) scheduleHistoryRepair(historyRepairQueued.values().next().value);
  });
}

function scheduleInvalidHistoryRepairs(store, constituents) {
  for (const { symbol } of constituents || []) {
    const stock = store?.[symbol];
    if (!stock || historyQuoteRange(symbol, stock)) continue;
    const history = restoredHistory(symbol, stock);
    if (history) {
      stock.historyHigh = history.high;
      stock.historyLow = history.low;
    }
    const cached = allTimeCache.get(symbol);
    if (usableHistoryMeta(symbol, cached) && !historyRefreshDue(cached)) continue;
    const retryAt = allTimeMetaMisses.get(symbol)?.retryAt || 0;
    if (!allTimeMetaInFlight.has(symbol) && Date.now() >= retryAt) scheduleHistoryRepair(symbol);
  }
}

const refreshInFlight = new Map();

async function refreshTop10Constituents(ctx) {
  const rows = await getFutuTopMarketCapShared(TOP_MARKET_CAP_LIMIT);
  if (!Array.isArray(rows) || rows.length < TOP_MARKET_CAP_LIMIT) {
    return { updated: false, error: '全市场市值筛选暂不可用' };
  }
  const list = rows
    .map((row) => ({
      symbol: String(row.symbol || '').toUpperCase(),
      name: row.name || String(row.symbol || '').toUpperCase(),
      marketCap: num(row.marketCap)
    }))
    .filter((row) => row.symbol)
    .sort((a, b) => (b.marketCap ?? -Infinity) - (a.marketCap ?? -Infinity))
    .slice(0, TOP_MARKET_CAP_LIMIT);
  if (list.length < TOP_MARKET_CAP_LIMIT) {
    return {
      updated: false,
      error: `全市场市值前十五名单不足 ${TOP_MARKET_CAP_LIMIT} 只`
    };
  }
  const previous = ctx.constituents.map((item) => item.symbol).join(',');
  const next = list.map((item) => item.symbol).join(',');
  const updated = previous !== next;
  ctx.constituentSync.source = '富途美股市值排名';
  for (const { symbol, marketCap } of list) {
    const stock = ctx.store[symbol] ??= { symbol };
    stock.marketCap = positivePrice(marketCap);
  }
  if (updated) {
    ctx.constituents = list;
    ctx.constituentsUpdatedAt = new Date().toISOString();
    const payload = list.map((item) => ({ ...item, _updatedAt: ctx.constituentsUpdatedAt }));
    fs.writeFile(
      TOP10_CONSTITUENTS_FILE,
      JSON.stringify(payload),
      'utf8',
      (err) => {
        if (err) console.error('写入实时市值前十五名单失败。', err.message);
      }
    );
  }
  return { updated, error: null };
}

async function refreshData(indexKey) {
  const store = contexts[indexKey].store;
  if (refreshInFlight.get(indexKey) === store) return;
  refreshInFlight.set(indexKey, store);
  try {
    return await refreshDataInner(indexKey);
  } finally {
    if (refreshInFlight.get(indexKey) === store) refreshInFlight.delete(indexKey);
  }
}

async function refreshDataInner(indexKey) {
  const ctx = contexts[indexKey];
  const def = ctx.def;
  let constituents = ctx.constituents;
  const store = ctx.store;
  for (const item of constituents) {
    if (!store[item.symbol]) {
      store[item.symbol] = {
        symbol: item.symbol,
        name: item.name,
        category: item.category || CATEGORY_BY_SYMBOL[item.symbol] || '其他',
        public: item.public !== false
      };
    }
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const et = getEtParts(now);
  const session = getSession(et);
  const etLabel = formatEt(now);
  const beijingLabel = formatBeijing(now);
  let source = '新浪财经';
  let futuConnected = false;
  let sinaFallbackUsed = false;
  let error = null;
  let quotes = null;
  let futuSymbols = new Set();

  const openDReady = await isOpenDListening();
  if (store !== ctx.store) return;
  if (openDReady) {
    if (indexKey === 'top10') {
      const top10Result = await refreshTop10Constituents(ctx);
      constituents = ctx.constituents;
      if (top10Result.error) error = `${top10Result.error}，沿用上一轮名单。`;
    }
    const sharedRows =
      indexKey === 'top10' ? await fetchFutuQuotes(constituents) : await getFutuQuotesShared();
    if (store !== ctx.store) return;
    const constituentSymbols = new Set(constituents.map((item) => item.symbol));
    const futuRows = sharedRows
      ? sharedRows.filter((row) => constituentSymbols.has(String(row.symbol || '').toUpperCase()))
      : null;
    if (futuRows && futuRows.length) {
      futuConnected = true;
      source = '富途 OpenD';
      for (const row of futuRows) {
        const symbol = String(row.symbol || '').toUpperCase();
        if (!symbol) continue;
        futuSymbols.add(symbol);
        const stock = store[symbol] || { symbol };
        mergeFutu(stock, row, session, etLabel, constituents, now);
        store[symbol] = stock;
      }
    } else if (openDReady) {
      error = '富途 OpenD 已启动但尚未登录或返回为空，本次使用新浪行情。';
    }
  }

  // 富途负责美股和港股；如果某个美股标的未返回，只对缺口的美元标的请求新浪，避免把港股代码拼成美股代码。
  const missingUsSymbols = constituents.filter(
    (item) => !futuSymbols.has(item.symbol) && marketForSymbol(item.symbol) === 'US'
  );
  if (missingUsSymbols.length) {
    quotes = await fetchSina(missingUsSymbols).catch((err) => {
      if (!futuConnected) error = `新浪行情获取失败：${err.message}`;
      return null;
    });
    if (store !== ctx.store) return;
    if (quotes) {
      const missingSymbols = [];
      let merged = 0;
      for (const item of missingUsSymbols) {
        const quote = quotes[item.symbol];
        if (!quote) {
          missingSymbols.push(item.symbol);
          continue;
        }
        const stock = store[item.symbol] || { symbol: item.symbol };
        mergeSina(stock, quote, session, nowIso, etLabel, constituents, now);
        store[item.symbol] = stock;
        merged += 1;
      }
      if (merged) sinaFallbackUsed = true;
      if (missingSymbols.length) {
        if (!futuConnected) {
          error = `新浪行情缺少 ${missingSymbols.length} 只：${missingSymbols.slice(0, 8).join(',')}${
            missingSymbols.length > 8 ? ' 等' : ''
          }`;
        }
      }
    }
  }

  if (futuConnected && sinaFallbackUsed) source = '富途 OpenD + 新浪财经';
  if (!futuConnected && !sinaFallbackUsed) {
    const missingHk = constituents.filter((item) => marketForSymbol(item.symbol) === 'HK');
    if (missingHk.length) {
      error = error || `富途 OpenD 未返回港股行情：${missingHk.slice(0, 3).map((item) => item.symbol).join(',')}${
        missingHk.length > 3 ? ' 等' : ''
      }`;
    }
  }

  // A request may have frozen a partial basket between GIW and the first
  // quotes for the additions. Rebuild it once when those quotes arrive.
  if (ctx.pendingQuotes?.size) {
    const date = currentIndexDate();
    const snapshot = ctx.indexDays?.get(date)?.snapshot;
    let rebuild = false;
    for (const symbol of ctx.pendingQuotes) {
      const stock = store[symbol];
      if (!(stock?.regular?.price > 0 || stock?.full?.price > 0)) continue;
      ctx.pendingQuotes.delete(symbol);
      if (snapshot && !snapshot.members.some(member => member.symbol === symbol)) rebuild = true;
    }
    if (rebuild) {
      ctx.indexDays.delete(date);
      invalidateCompositeCaches(indexKey);
      if (process.env.SOX_SKIP_LISTEN !== '1') scheduleBasketSave();
    }
  }
  const missingAfterMerge = constituents
    .filter((item) => {
      const value = store[item.symbol]?.regular?.price;
      return !Number.isFinite(value);
    })
    .map((item) => item.symbol);
  if (missingAfterMerge.length && !error) {
    error = `以下标的暂无有效行情：${missingAfterMerge.slice(0, 8).join(',')}${
      missingAfterMerge.length > 8 ? ' 等' : ''
    }`;
  }

  const validStocks = Object.keys(store).filter((symbol) =>
    constituents.some((c) => c.symbol === symbol)
  ).length;

  const status = {
    index: def.key,
    indexLabel: def.label,
    indexTitle: indexTitle(def, constituents.length),
    indexEyebrow: def.eyebrow,
    source,
    lastUpdated: nowIso,
    beijingLabel,
    etTime: etLabel,
    session,
    sessionLabel: SESSION_LABELS[session],
    marketOpen: session !== 'closed',
    nextRefreshIn: Math.round(refreshTargetMs(session) / 1000),
    error,
    futuConnected,
    constituentsUpdatedAt: ctx.constituentsUpdatedAt || null,
    constituentsSource: ctx.constituentSync?.source || null,
    constituentsTradeDate: ctx.constituentSync?.tradeDate || null,
    constituentsSyncError: ctx.constituentSync?.error || null,
    validStocks,
    totalStocks: constituents.length
  };
  ctx.status = status;
  scheduleInvalidHistoryRepairs(store, constituents);
  persistStore(def.snapshotFile, store);
  persistMinuteSnapshots();
}

function buildAiSectorOverview(period) {
  const ctx = contexts.ai;
  const sectors = AI_SECTOR_DEFS.map((sector) => {
    const members = sector.symbols.map((symbol) => {
      const constituent = ctx.constituents.find((item) => item.symbol === symbol);
      const stock = ctx.store[symbol] || {};
      const value = stock?.[period] || {};
      return {
        symbol,
        name: constituent?.name || AI_COMPANY_NAMES[symbol] || symbol,
        market: constituent?.market || marketForSymbol(symbol),
        public: AI_PUBLIC_SYMBOLS.has(symbol),
        price: round(value.price, 3),
        changePct: num(value.changePct)
      };
    });
    const publicMembers = members.filter((item) => item.public);
    // 板块点位仍取原始涨幅，个股展示和家数统一使用对外口径。
    const available = publicMembers.filter((item) => Number.isFinite(item.changePct));
    const displayMembers = members.map(item => ({
      ...item, changePct: constituentChange(ctx, item.symbol, period)
    }));
    const counted = displayMembers.filter(item => item.public && Number.isFinite(item.changePct));
    const flat = counted.filter(item => item.changePct === 0).length;
    const changePct = available.length
      ? available.reduce((sum, item) => sum + item.changePct, 0) / available.length
      : null;
    return {
      key: sector.key,
      name: sector.name,
      level: Number.isFinite(changePct) ? 1000 * (1 + changePct / 100) : null,
      changePct: round(changePct, 3),
      available: available.length,
      publicCount: publicMembers.length,
      totalCount: members.length,
      coverage: publicMembers.length ? available.length / publicMembers.length : 0,
      advances: counted.filter(item => item.changePct > 0).length,
      declines: counted.filter(item => item.changePct < 0).length,
      unchanged: flat,
      flat,
      members: displayMembers
    };
  });
  const liveSectors = sectors.filter((sector) => Number.isFinite(sector.changePct));
  const mainChangePct = liveSectors.length
    ? liveSectors.reduce((sum, sector) => sum + sector.changePct, 0) /
      liveSectors.length
    : null;
  return {
    period,
    level: Number.isFinite(mainChangePct) ? 1000 * (1 + mainChangePct / 100) : null,
    changePct: round(mainChangePct, 3),
    liveSectorCount: liveSectors.length,
    totalSectorCount: sectors.length,
    sectors
  };
}

function ensureSeriesStart(rows, bounds, startPrice = 1000) {
  const sorted = (rows || []).filter((row) => Number.isFinite(row.close) && Number.isFinite(row.ts));
  if (!sorted.length || !bounds) return sorted;
  if (sorted[0].ts <= bounds.start + 1000) return sorted;
  const baseline = Number.isFinite(Number(startPrice)) ? Number(startPrice) : sorted[0].close;
  return [
    {
      time: formatEtTimestamp(bounds.start),
      ts: bounds.start,
      open: baseline,
      high: baseline,
      low: baseline,
      close: baseline,
      volume: null,
      syntheticBaseline: true
    },
    ...sorted
  ];
}

function trimArtificialSessionBaseline(rows, period, bounds, preClose) {
  if (period !== 'overnight' || !Array.isArray(rows) || rows.length < 2) return rows || [];
  const first = rows[0];
  const second = rows[1];
  if (!first?.syntheticBaseline) return rows;
  if (!Number.isFinite(first.ts) || !Number.isFinite(second?.ts)) return rows;
  if (second.ts - first.ts > 5 * 60000) return rows;
  const base = num(preClose) || num(first.close);
  const jump = Math.abs(num(second.close) - num(first.close));
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(jump)) return rows;
  return jump / base >= 0.0003 ? rows.slice(1) : rows;
}

function ensureAiSeriesStart(rows, bounds, startPrice = 1000) {
  return ensureSeriesStart(rows, bounds, startPrice);
}

function buildAiPeriodRows(period, bounds, currentSession, postBaseline = null) {
  if (period === 'full') {
    return ensureAiSeriesStart(
      mergeIndexSeries(
      [
        buildSyntheticIndexSeries('ai', 'overnight', 1000, false, null, subSessionBounds(bounds, 'overnight')),
        buildSyntheticIndexSeries('ai', 'pre', 1000, false, null, subSessionBounds(bounds, 'pre')),
        buildSyntheticIndexSeries('ai', 'regular', 1000, false, null, subSessionBounds(bounds, 'regular')),
        buildSyntheticIndexSeries('ai', 'post', 1000, false, null, subSessionBounds(bounds, 'post'))
      ],
      bounds
      ),
      bounds
    );
  }
  const base = period === 'post' && Number.isFinite(postBaseline) ? postBaseline : 1000;
  return ensureAiSeriesStart(
    mergeIndexSeries(
      [
        buildSyntheticIndexSeries(
          'ai',
          period === 'full' ? currentSession : period,
          base,
          period === 'post',
          null,
          bounds
        )
      ],
      bounds
    ),
    bounds,
    base
  );
}

function downsampleChartRows(rows, maxPoints = 360) {
  if (!Array.isArray(rows) || rows.length <= maxPoints) return rows || [];
  const sampled = [];
  const step = (rows.length - 1) / (maxPoints - 1);
  for (let index = 0; index < maxPoints; index += 1) {
    sampled.push(rows[Math.round(index * step)]);
  }
  // Keep every trading day's endpoints and calibrated close through both sampling passes.
  if (rows[0]?.dayKey) {
    const keep = new Set(sampled);
    return rows.filter((row, i) => keep.has(row) || row.regularClosePoint ||
      row.dayKey !== rows[i-1]?.dayKey || row.dayKey !== rows[i+1]?.dayKey);
  }
  return sampled;
}

function multiDayParts(timestamp, market) {
  return market === 'HK'
    ? getHkParts(new Date(timestamp))
    : getEtParts(new Date(timestamp));
}

function multiDayRowInPeriod(timestamp, period, market) {
  if (!Number.isFinite(timestamp)) return false;
  const parts = multiDayParts(timestamp, market);
  if (period === 'full') return true;
  if (market === 'HK') {
    return period === 'regular' && parts.minutes >= 570 && parts.minutes < 960;
  }
  const clock = usSessionClock(parts);
  if (period === 'pre') return parts.minutes >= 240 && parts.minutes < 570;
  if (period === 'regular') {
    return parts.minutes >= 570 && parts.minutes < clock.regularEnd;
  }
  if (period === 'post') {
    return parts.minutes >= clock.postStart && parts.minutes < clock.postEnd;
  }
  if (period === 'overnight') {
    return (parts.minutes < 240 && isUsMarketTradingDay(parts)) ||
      (parts.minutes >= clock.postEnd && isUsMarketTradingDay(shiftEtCalendarDay(parts, 1)));
  }
  return false;
}

// 全天的一个交易日从夜盘开盘（前一晚 20:00）到盘后收盘（当天 20:00）。
// 20:00 及之后属于下一交易日的夜盘；次日不交易时（周五、节前）这段不归入任何一天。
function multiDaySessionDateKey(timestamp, market) {
  const parts = multiDayParts(timestamp, market);
  if (!parts) return null;
  if (market === 'HK') {
    if (parts.weekday === 0 || parts.weekday === 6) return null;
    return formatDateParts(parts);
  }
  if (parts.minutes >= 1200) {
    const next = shiftEtCalendarDay(parts, 1);
    if (!isUsMarketTradingDay(next)) return null;
    return formatDateParts(next);
  }
  if (!isUsMarketTradingDay(parts)) return null;
  return formatDateParts(parts);
}

function multiDayDateKey(timestamp, period, market) {
  if (market !== 'HK' && (period === 'full' || period === 'overnight')) {
    return multiDaySessionDateKey(timestamp, 'US');
  }
  const parts = multiDayParts(timestamp, market);
  if (!isUsMarketTradingDay(parts) && market !== 'HK') return null;
  if (market === 'HK' && (parts.weekday === 0 || parts.weekday === 6)) return null;
  return formatDateParts(parts);
}

function periodSessionEndTs(dayKey, period, market = 'US') {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (market === 'HK') return hkWallToEpoch(year, month, day, 16, 0);
  const parts = {
    year,
    month,
    day,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  };
  const clock = usSessionClock(parts);
  if (period === 'pre') return etWallToEpoch(year, month, day, 9, 30);
  if (period === 'regular') {
    return etWallToEpoch(
      year,
      month,
      day,
      Math.floor(clock.regularEnd / 60),
      clock.regularEnd % 60
    );
  }
  if (period === 'overnight') {
    // dayKey 已经是夜盘结束所在的交易日。
    return etWallToEpoch(year, month, day, 4, 0);
  }
  return etWallToEpoch(
    year,
    month,
    day,
    Math.floor(clock.postEnd / 60),
    clock.postEnd % 60
  );
}

// 多日线只画已经走完的时段。当前 full/盘前/盘中/盘后/夜盘窗口还没收完时，
// 右端停在上一窗口的结束时刻；窗口已经结束（例如周五 20:00 之后没有夜盘）则保留到该窗口结束。
function overnightWindowOpen(now = Date.now()) {
  const bounds = sessionBounds('overnight', now);
  if (!Number.isFinite(bounds?.end) || bounds.end <= now) return false;
  return isUsMarketTradingDay(getEtParts(new Date(bounds.end - 60000)));
}

function multiDayHistoryCutoff(period, market = 'US', now = Date.now()) {
  if (market === 'HK') {
    const parts = getHkParts(new Date(now));
    const sessionOpen = parts.weekday >= 1 && parts.weekday <= 5 && parts.minutes < 16 * 60;
    if (!sessionOpen) return Number.POSITIVE_INFINITY;
    return hkWallToEpoch(parts.year, parts.month, parts.day, 0, 0);
  }
  const bounds = sessionBounds(period, now);
  if (Number.isFinite(bounds?.end) && bounds.end <= now) return bounds.end;
  if (Number.isFinite(bounds?.start)) return bounds.start;
  return now;
}

function rowInOpenOvernight(row, market, now) {
  if (market === 'HK' || !overnightWindowOpen(now)) return false;
  if (!Number.isFinite(row?.ts) || row.ts > now) return false;
  const bounds = sessionBounds('overnight', now);
  return row.ts >= bounds.start && multiDayRowInPeriod(row.ts, 'overnight', market);
}

function selectMultiDayRows(rows, period, days, market = 'US', now = Date.now()) {
  const cutoff = multiDayHistoryCutoff(period, market, now);
  const accepted = (rows || [])
    .filter(
      (row) =>
        Number.isFinite(row.ts) &&
        Number.isFinite(row.close) &&
        row.ts <= now &&
        multiDayRowInPeriod(row.ts, period, market) &&
        (row.ts < cutoff ||
          (period === 'overnight' && rowInOpenOvernight(row, market, now)))
    )
    .map((row) => ({
      ...row,
      dayKey: multiDayDateKey(row.ts, period, market)
    }))
    .filter((row) => row.dayKey);
  const acceptedDates = [...new Set(accepted.map((row) => row.dayKey))].sort();
  const selectedDates = new Set(acceptedDates.slice(-days));
  return {
    dates: acceptedDates.slice(-days),
    rows: accepted
      .filter((row) => selectedDates.has(row.dayKey))
      .sort((a, b) => a.ts - b.ts)
  };
}

function buildAiSectorSeries(period, bounds, currentSession) {
  return AI_SECTOR_DEFS.map((sector) => {
    let rows = [];
    const regularRows =
      period === 'post'
        ? buildSyntheticIndexSeries(
            'ai',
            'regular',
            1000,
            false,
            sector.key,
            subSessionBounds(bounds, 'regular')
          )
        : [];
    const postBaseline =
      period === 'post' && regularRows.length
        ? num(regularRows[regularRows.length - 1].close)
        : null;
    const base = Number.isFinite(postBaseline) ? postBaseline : 1000;
    if (period === 'full') {
      rows = mergeIndexSeries(
        ['overnight', 'pre', 'regular', 'post'].map((sessionPeriod) =>
          buildSyntheticIndexSeries(
            'ai',
            sessionPeriod,
            1000,
            false,
            sector.key,
            subSessionBounds(bounds, sessionPeriod)
          )
        ),
        bounds
      );
    } else {
      rows = mergeIndexSeries(
        [
          buildSyntheticIndexSeries(
            'ai',
            period === 'full' ? currentSession : period,
            base,
            period === 'post',
            sector.key,
            bounds
          )
        ],
        bounds
      );
    }
    rows = ensureAiSeriesStart(rows, bounds, base);
    const last = rows[rows.length - 1];
    const lastPrice = num(last?.close);
    return {
      key: sector.key,
      name: sector.name,
      level: round(lastPrice, 3),
      changePct:
        Number.isFinite(lastPrice) ? round(((lastPrice - 1000) / 1000) * 100, 3) : null,
      rows: downsampleChartRows(rows)
    };
  });
}

// Keep price/change* tied to the series endpoint for existing API clients.
function fullDayClose(rows, date, closes = {}) {
  const end = periodSessionEndTs(date, 'regular');
  const marked = rows.findLast(row => row.regularClosePoint && row.close > 0);
  // The 16:00 bucket may already contain the first post-market trade.
  const minute = rows.find(row => !row.syntheticBaseline && row.close > 0 &&
    row.ts >= end - 60000 && row.ts <= end);
  return closes[date] ?? marked?.close ?? minute?.close ?? null;
}

function buildAiIndexPayload(period) {
  const nowTs = Date.now();
  const currentEt = getEtParts(new Date(nowTs));
  const currentSession = getSession(currentEt);
  const periodTrading = indexSessionIsLive(period, nowTs);
  const referenceTs = periodTrading
    ? nowTs
    : mostRecentCompletedIndexPeriodReference(period, nowTs);
  const bounds = sessionBounds(period, referenceTs);
  const regularRowsForPost =
    period === 'post'
      ? buildAiPeriodRows(
          'regular',
          sessionBounds('regular', referenceTs),
          currentSession
        )
      : [];
  const postBaseline =
    period === 'post' && regularRowsForPost.length
      ? num(regularRowsForPost[regularRowsForPost.length - 1].close)
      : null;
  const rows = buildAiPeriodRows(period, bounds, currentSession, postBaseline);
  const source = 'AI成分股等权合成';
  let warning = null;
  if (!periodTrading) {
    warning = rows.length
      ? '当前休市，展示最近交易日历史走势'
      : '最近交易日该时段暂无分时';
  }
  const values = rows.map((row) => row.close).filter(Number.isFinite);
  const price = values.length ? values[values.length - 1] : null;
  const changePct = Number.isFinite(price) ? ((price - 1000) / 1000) * 100 : null;
  const rangeHigh = values.length ? Math.max(...values) : null;
  const rangeLow = values.length ? Math.min(...values) : null;
  const currentOverview = buildAiSectorOverview(period === 'full' ? 'full' : period);
  const sectorSeries = buildAiSectorSeries(period, bounds, currentSession);
  const publicMembers = contexts.ai.constituents.filter((item) => item.public !== false);
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  for (const item of publicMembers) {
    const change = constituentChange(contexts.ai, item.symbol, period);
    if (!Number.isFinite(change)) continue;
    if (change > 0) advances += 1;
    else if (change < 0) declines += 1;
    else unchanged += 1;
  }
  return {
    ok: true,
    index: 'ai',
    period,
    rows,
    bounds,
    preClose: 1000,
    previousRegularClose: 1000,
    regularClose: period === 'full' ? fullDayClose(rows, etDateString(bounds.end - 60000)) : null,
    regularPreClose: period === 'full' ? 1000 : null,
    price,
    changePct: round(changePct, 3),
    changeValue: round(Number.isFinite(price) ? price - 1000 : null, 3),
    openPrice: rows[0]?.close ?? null,
    averagePrice: values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : null,
    rangeHigh,
    rangeLow,
    amplitude:
      Number.isFinite(rangeHigh) && Number.isFinite(rangeLow)
        ? ((rangeHigh - rangeLow) / 1000) * 100
        : null,
    advances,
    declines,
    unchanged,
    flat: unchanged,
    constituentCount: publicMembers.length,
    source: `${source}（美股 + 港股）`,
    estimated: true,
    estimatedCoverage:
      publicMembers.length > 0
        ? publicMembers.filter((item) =>
            Number.isFinite(num(contexts.ai.store[item.symbol]?.[period]?.changePct))
          ).length / publicMembers.length
        : 0,
    tradingDay: periodTrading,
    stale: false,
    warning,
    aiSectors: currentOverview.sectors,
    aiMain: currentOverview,
    aiSectorSeries: sectorSeries
  };
}

let completedIndexDates = [];
const { cache: dailyIndexCache, load: loadDailyCloses, get: officialIndexCloses } =
  createDailyCloses({
    file: INDEX_DAILY_CLOSE_FILE,
    secids: INDEX_MARKET_SECIDS,
    etDateString,
    recentDates() {
      const latest = mostRecentCompletedTradingDate();
      if (completedIndexDates[0] !== latest) {
        const dates = [latest];
        while (dates.length < 60) dates.push(previousIndexDate(dates.at(-1)));
        completedIndexDates = dates;
      }
      return completedIndexDates;
    },
    onChange(indexKey) {
      const cached = indexTrendCache.get(indexKey);
      if (cached) {
        const trend = cleanIndexTrend(indexKey, cached);
        if (trend) indexTrendCache.set(indexKey, trend);
        else indexTrendCache.delete(indexKey);
      }
      // Curves built during an outage must not outlive newly available anchors.
      // Keep the previous curve so holiday / idle requests can stale-serve while
      // the canonical rebuild runs in the background.
      for (const key of [...multiDayPayloadCache.keys()]) {
        if (!key.startsWith(indexKey + ':')) continue;
        const entry = multiDayPayloadCache.get(key);
        if (key.includes(':canonical:') && entry?.payload?.rows?.length) {
          multiDayPayloadCache.set(key, {
            ...entry,
            timestamp: 0,
            stale: true
          });
        } else {
          multiDayPayloadCache.delete(key);
        }
      }
      if (INDEX_MARKET_SECIDS[indexKey]) {
        refreshCanonicalMultiDayIndex(indexKey).catch((err) => {
          console.error(`${indexKey.toUpperCase()} 日收盘价更新后曲线刷新失败。`, err.message);
        });
      }
    }
  });

function previousIndexDate(date) {
  return etDateString(previousTradingDayReference(parseEtTimestamp(date + ' 12:00:00')));
}

// Use one basket throughout each trading day. A missing quote carries its last
// price (initially yesterday's close), so a late starter cannot reweight the path.
function calibratedIndexRows(indexKey, history, period, days, closes, targetDate = null, stats = {}) {
  const now = Date.now();
  const dates = new Map();
  const keys = new Map();
  for (const { symbol } of history.members) {
    for (const row of history.rows[symbol] || []) {
      if (!(row.close > 0) || !Number.isFinite(row.close) || !Number.isFinite(row.ts) || row.ts > now) continue;
      // The US session date changes at 20:00 ET, always on a UTC hour.
      const hour = Math.floor(row.ts / 3600000);
      if (!keys.has(hour)) keys.set(hour, multiDaySessionDateKey(row.ts, 'US'));
      const date = keys.get(hour);
      if (!date) continue;
      if (!dates.has(date)) {
        const open = periodSessionEndTs(date, 'pre', 'US');
        dates.set(date, {
          open, regularEnd: periodSessionEndTs(date, 'regular', 'US'),
          end: parseEtTimestamp(date + ' 20:00:00'),
          pre: parseEtTimestamp(date + ' 04:00:00'), basket: new Map()
        });
      }
      const day = dates.get(date);
      if (!day.basket.has(symbol)) day.basket.set(symbol, { symbol, rows: [] });
      const member = day.basket.get(symbol);
      member.rows.push(row);
      if (row.ts < day.regularEnd) member.beforePost = row.close;
      if (row.ts >= day.open && row.ts < day.regularEnd) member.regular = row.close;
    }
  }
  const levels = { ...closes };
  const ordered = [...dates.keys()].filter(date => !targetDate || date === targetDate).sort();
  // Work backwards from known closes only for gaps in the daily feed.
  for (const date of [...ordered].reverse()) {
    const day = dates.get(date);
    day.previous = previousIndexDate(date);
    const prior = dates.get(day.previous);
    const basket = dailyBasket(indexKey, date, [...day.basket.values()],
      history.scope || 'history', history.members);
    day.coverage = basket.coverage;
    day.members = basket.members.map(fixed => {
      const member = day.basket.get(fixed.symbol) || { symbol: fixed.symbol, rows: [] };
      // A partial refresh may contain only the newest minute or drop a symbol.
      // Keep the previous observation without carrying it backwards in time.
      if (fixed.last && (!member.rows.length || fixed.last.ts < member.rows[0].ts)) {
        member.rows.unshift(fixed.last);
      }
      fixed.last = member.rows.at(-1);
      const stock = contexts[indexKey].store[member.symbol];
      fixed.base ??= prior?.basket.get(member.symbol)?.regular ||
        positivePrice(history.bases?.[member.symbol]) ||
        (stock?.tradeDate === date && positivePrice(stock.prevClose)) || member.rows[0]?.close;
      const regularPrice = stock?.tradeDate === date ? positivePrice(stock.regular?.price) : null;
      fixed.beforePost = member.regular ?? regularPrice ?? fixed.beforePost ?? member.beforePost;
      member.beforePost = fixed.beforePost;
      member.base = fixed.base;
      member.weight = fixed.weight;
      return member;
    });
    day.factor = day.members.reduce((factor, m) =>
      factor + (m.base > 0 && m.beforePost > 0 ? m.weight * (m.beforePost / m.base - 1) : 0), 1);
    if (!levels[day.previous] && levels[date]) levels[day.previous] = levels[date] / day.factor;
  }
  const result = [];
  for (const date of ordered) {
    const day = dates.get(date);
    const base = levels[day.previous];
    if (!base) continue;
    if (!levels[date]) levels[date] = base * day.factor;
    const end = { overnight: day.pre, pre: day.open, regular: day.regularEnd,
      post: day.end, full: day.end }[period];
    if (!targetDate && period !== 'overnight' && end > now) continue;
    const minutes = new Set();
    for (const member of day.members) {
      for (const row of member.rows) minutes.add(row.ts);
    }
    const times = [...minutes].sort((a, b) => a - b);
    const lastRegular = times.findLast(ts => ts >= day.open && ts < day.regularEnd);
    for (const member of day.members) member.cursor = -1;
    for (const ts of times) {
      const session = ts < day.pre ? 'overnight' : ts < day.open ? 'pre' :
        ts < day.regularEnd ? 'regular' : 'post';
      if (period !== 'full' && period !== session) continue;
      let factor = 1;
      for (const m of day.members) {
        while (m.rows[m.cursor + 1]?.ts <= ts) m.cursor++;
        if (!(m.base > 0)) continue; // neutral until a valid observation
        const reference = session === 'post' ? m.beforePost || m.base : m.base;
        const price = m.rows[m.cursor]?.close || reference;
        factor += m.weight * ((price - reference) / reference);
      }
      let close = (session === 'post' ? levels[date] : base) * factor;
      // Spread the tracking error over regular hours, leaving extended returns intact.
      if (session === 'regular') {
        const progress = ts === lastRegular ? 1 : (ts - day.open) / (lastRegular - day.open);
        close = ts === lastRegular ? levels[date] : close + progress * (levels[date] - base * day.factor);
      }
      result.push({ dayKey: date, time: formatEtTimestamp(ts), ts, close,
        open: close, high: close, low: close, volume: null,
        regularClosePoint: ts === lastRegular && now >= day.regularEnd, sessionBase: base });
    }
  }
  const right = dates.get(result.at(-1)?.dayKey);
  stats.coverageByDate = Object.fromEntries(ordered.map(date => [date, dates.get(date).coverage]));
  stats.coverage = right?.coverage ?? 0;
  stats.count = right?.members.length ?? 0;
  return sliceMultiDayRows(result, days);
}

function snapshotIndexHistory(indexKey, date) {
  const ctx = contexts[indexKey];
  const members = ctx.constituents.filter(item => item.public !== false);
  const rows = {};
  const bases = {};
  const previous = previousIndexDate(date);
  const start = periodSessionEndTs(previous, 'pre', 'US');
  const open = periodSessionEndTs(date, 'pre', 'US');
  const regularEnd = periodSessionEndTs(date, 'regular', 'US');
  const end = parseEtTimestamp(date + ' 20:00:00');
  for (const { symbol } of members) {
    const stock = ctx.store[symbol];
    const prices = new Map();
    let impliedBase = null;
    for (const period of ['overnight', 'pre', 'regular', 'post']) {
      for (const point of collectStockMinutePoints(stock, period, start, end)) {
        if (point.timestamp >= start && point.timestamp < end && point.price > 0) {
          prices.set(Math.floor(point.timestamp / 60000) * 60000, point.price);
          // Older minute snapshots omit prevClose. Only a regular-session
          // return for this date can recover it without mixing session bases.
          if (!impliedBase && period === 'regular' && point.timestamp >= open &&
              point.timestamp < regularEnd && Number.isFinite(point.changePct) && point.changePct > -100) {
            impliedBase = point.price / (1 + point.changePct / 100);
          }
        }
      }
    }
    rows[symbol] = [...prices].map(([ts, close]) => ({ ts, close })).sort((a, b) => a.ts - b.ts);
    bases[symbol] = stock?.tradeDate && stock.tradeDate !== date
      ? (stock.tradeDate === previous ? num(stock.regular?.price) : null)
      : num(stock?.prevClose);
    if (!(bases[symbol] > 0)) bases[symbol] = impliedBase;
  }
  return { members, rows, bases, scope: 'snapshot' };
}

function trendCloses(indexKey, trend = indexTrendCache.get(indexKey), quote = null) {
  const closes = {};
  if (quote) {
    const date = etDateString(quote.ts);
    const end = periodSessionEndTs(date, 'regular');
    if (quote.ts >= end - 60000 && Date.now() >= end) closes[date] = quote.price;
  }
  if (trend?.source === '东方财富指数行情') return closes;
  const last = trend?.rows?.at(-1);
  if (last?.ts && last.close > 0) {
    const date = etDateString(last.ts);
    const end = periodSessionEndTs(date, 'regular', 'US');
    if (last.ts >= end - 60000 && last.ts <= end && Date.now() >= end &&
        (!closes[date] || last.ts > quote.ts)) closes[date] = last.close;
    const previous = trend.previousRegularClose || trend.preClose;
    if (previous > 0) closes[previousIndexDate(date)] = previous;
  }
  return closes;
}

function alignRegularClose(indexKey, date, row) {
  const close = dailyIndexCache.get(indexKey)?.closes?.[date];
  if (!row || !close) return;
  const end = periodSessionEndTs(date, 'regular');
  if (row.ts >= end - 60000 && row.ts <= end && Date.now() >= end) {
    Object.assign(row, { close, open: close, low: close, high: close, regularClosePoint: true });
  }
}

// Apply a price observation only to its own regular session. Rebase the
// whole estimated path so a tracking error cannot turn into a last-tick jump.
function applyRegularQuote(rows, quote, estimated) {
  const minute = Math.floor(quote.ts / 60000);
  const path = rows.filter(row => Math.floor(row.ts / 60000) <= minute);
  const last = path.at(-1);
  const scale = estimated && last ? quote.price / last.close : 1;
  const adjust = value => Math.max(quote.lowPrice ?? 0,
    Math.min(quote.highPrice ?? Infinity, value * scale));
  for (const row of path) {
    for (const field of ['open', 'high', 'low', 'close']) row[field] = adjust(row[field]);
  }
  if (last && Math.floor(last.ts / 60000) === minute) {
    last.close = quote.price;
    last.high = Math.max(last.high, quote.price);
    last.low = Math.min(last.low, quote.price);
  } else {
    path.push({ ts: quote.ts, time: formatEtTimestamp(quote.ts), close: quote.price,
      open: quote.price, high: quote.price, low: quote.price, volume: null });
  }
  return path;
}

async function buildMultiDayIndexPayload(indexKey, period, days, options = {}) {
  if (!INDEX_MARKET_SECIDS[indexKey]) throw new Error('不支持的指数');
  if (!contexts?.[indexKey]?.constituents) return null;
  if (
    !options.fast &&
    (period === 'pre' ||
      period === 'post' ||
      period === 'overnight' ||
      period === 'regular' ||
      period === 'full' ||
      days > 5)
  ) {
    loadIndexPreviousCloseCache();
    const generation = indexCacheGeneration.get(indexKey);
    const history = await getIndexHistoryMap(indexKey, days, options);
    if (options.compositeOnly && !historyMapHasRows(history.rows)) return null;
    const daily = await officialIndexCloses(indexKey);
    if (generation !== indexCacheGeneration.get(indexKey)) return null;
    const closes = { ...trendCloses(indexKey), ...daily };
    const latest = mostRecentCompletedTradingDate();
    const cached = indexPreviousCloseCache.get(indexKey);
    if (cached?.price > 0) {
      const date = cached.date || previousIndexDate(latest);
      closes[date] ??= cached.price;
    }
    const stats = {};
    const historyRows = calibratedIndexRows(indexKey, history, period, days, closes, null, stats);
    if (historyRows.length) {
      const values = historyRows.map((row) => row.close);
      const first = historyRows[0];
      const last = historyRows[historyRows.length - 1];
      const price = last.close;
      const quoteBase = last.sessionBase;
      const rangeHigh = Math.max(...values);
      const rangeLow = Math.min(...values);
      const yearRange = getCachedIndexYearRange(indexKey);
      return {
        ok: true,
        index: indexKey,
        period,
        days,
        multiDay: true,
        rows: historyRows,
        bounds: { start: first.ts, end: last.ts },
        preClose: quoteBase,
        previousRegularClose: quoteBase,
        price,
        changePct: quoteBase ? ((price - quoteBase) / quoteBase) * 100 : null,
        changeValue: quoteBase ? price - quoteBase : null,
        openPrice: first.close,
        averagePrice: values.reduce((sum, value) => sum + value, 0) / values.length,
        rangeHigh,
        rangeLow,
        amplitude: first.close ? ((rangeHigh - rangeLow) / first.close) * 100 : null,
        advances: null,
        declines: null,
        unchanged: null,
        constituentCount: contexts[indexKey].constituents.length,
        estimatedMemberCount: stats.count,
        week52High: positivePrice(yearRange?.high),
        week52Low: positivePrice(yearRange?.low),
        yearRangeSource: yearRange?.source ?? null,
        yearRangeUpdatedAt: yearRange?.updatedAt ?? null,
        source: `富途成分股历史合成 · 基准 ${
          Number.isFinite(quoteBase) ? quoteBase.toFixed(2) : '--'
        } · 最近${days}个交易日`,
        estimated: true,
        estimatedCoverage: stats.coverage,
        estimatedCoverageByDate: stats.coverageByDate,
        tradingDay: true,
        stale: false,
        warning: null
      };
    }
    if (options.compositeOnly) return null;
  }
  const windowData = await fetchIndexTrendWindow(indexKey, days);
  const selected = selectMultiDayRows(windowData.rows, period, days, 'US');
  const rows = selected.rows;
  if (period === 'regular' || period === 'full') {
    for (const date of selected.dates) {
      const last = rows.findLast(row => row.dayKey === date);
      alignRegularClose(indexKey, date, last);
    }
  }
  if (!rows.length) {
    return {
      ok: true,
      index: indexKey,
      period,
      days,
      multiDay: true,
      rows: [],
      bounds: null,
      preClose: null,
      price: null,
      changePct: null,
      changeValue: null,
      rangeHigh: null,
      rangeLow: null,
      amplitude: null,
      openPrice: null,
      averagePrice: null,
      source: `${windowData.source} · ${days}日`,
      warning: '最近交易日暂无该时段数据'
    };
  }
  const values = rows.map((row) => row.close);
  const first = rows[0];
  const last = rows[rows.length - 1];
  const price = last.close;
  // 涨跌相对指数昨收，不相对本窗口最左端。否则每加一天，涨跌幅会跟着左端一起变。
  const baseline =
    Number.isFinite(windowData.previousRegularClose) && windowData.previousRegularClose > 0
      ? windowData.previousRegularClose
      : price;
  const changeValue = price - baseline;
  const rangeHigh = Math.max(...values);
  const rangeLow = Math.min(...values);
  const averagePrice = values.reduce((sum, value) => sum + value, 0) / values.length;
  const yearRange = getCachedIndexYearRange(indexKey);
  return {
    ok: true,
    index: indexKey,
    period,
    days,
    multiDay: true,
    rows,
    bounds: { start: first.ts, end: last.ts },
    preClose: baseline,
    previousRegularClose: baseline,
    price,
    changePct: baseline ? (changeValue / baseline) * 100 : null,
    changeValue,
    openPrice: first.close,
    averagePrice,
    rangeHigh,
    rangeLow,
    amplitude: first.close ? ((rangeHigh - rangeLow) / first.close) * 100 : null,
    advances: null,
    declines: null,
    unchanged: null,
    constituentCount: contexts[indexKey]?.constituents?.length ?? null,
    week52High: positivePrice(yearRange?.high),
    week52Low: positivePrice(yearRange?.low),
    yearRangeSource: yearRange?.source ?? null,
    yearRangeUpdatedAt: yearRange?.updatedAt ?? null,
    source: `${windowData.source} · 最近${selected.dates.length}个交易日`,
    estimated: false,
    estimatedCoverage: null,
    tradingDay: true,
    stale: false,
    warning:
      selected.dates.length < days
        ? `仅找到 ${selected.dates.length} 个交易日的${PERIOD_NAMES_FOR_DAYS[period] || period}数据`
        : null
  };
}

const PERIOD_NAMES_FOR_DAYS = {
  pre: '盘前',
  regular: '盘中',
  post: '盘后',
  overnight: '夜盘',
  full: '全天'
};

const aiHistoryCache = new Map();
const aiHistoryInFlight = new Map();
const indexHistoryCache = new Map();
const indexHistoryInFlight = new Map();
const multiDayPayloadCache = new Map();
const multiDayUpgradeInFlight = new Map();
const indexCacheGeneration = new Map();

function multiDayPayloadCacheKey(indexKey, period, days) {
  return `${indexKey}:v5:${period}:${days}:${etDateString(Date.now())}`;
}

function canonicalMultiDayKey(indexKey, period, date = etDateString(Date.now())) {
  return `${indexKey}:v5:${period}:canonical:${date}`;
}

function shiftEtDateString(dateStr, offset) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  if (!year || !month || !day) return dateStr;
  return formatDateParts(shiftEtCalendarDay({ year, month, day, weekday: 0 }, offset));
}

const CANONICAL_CACHE_LIMIT = 80;

function canonicalForegroundWaitMs(fastMode) {
  const raw = process.env.CANONICAL_FOREGROUND_WAIT_MS;
  if (raw != null && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(200, parsed);
  }
  return fastMode ? 1500 : 2500;
}

const CANONICAL_REFRESH_PERIODS = ['full', 'pre', 'post', 'overnight', 'regular'];
const CANONICAL_REFRESH_INDEXES = ['sox', 'ndx'];

function orderedMultiDayKeys(rows) {
  const keys = [];
  const seen = new Set();
  for (const row of rows || []) {
    if (!row?.dayKey || seen.has(row.dayKey)) continue;
    seen.add(row.dayKey);
    keys.push(row.dayKey);
  }
  return keys.sort();
}

function sliceMultiDayRows(rows, days) {
  const keys = orderedMultiDayKeys(rows);
  const keep = new Set(keys.slice(-Math.max(1, days)));
  return (rows || []).filter((row) => keep.has(row.dayKey));
}

function multiDaySliceStats(rows, indexKey) {
  const values = (rows || []).map((row) => row.close).filter(Number.isFinite);
  const rangeHigh = values.length ? Math.max(...values) : null;
  const rangeLow = values.length ? Math.min(...values) : null;
  const averagePrice = values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
  const firstClose = Number.isFinite(rows?.[0]?.close) ? rows[0].close : null;
  const span =
    Number.isFinite(rangeHigh) && Number.isFinite(rangeLow) ? rangeHigh - rangeLow : null;
  const amplitude =
    indexKey === 'ai'
      ? Number.isFinite(span)
        ? (span / 1000) * 100
        : null
      : firstClose
        ? (span / firstClose) * 100
        : null;
  return { rangeHigh, rangeLow, averagePrice, amplitude };
}

function sliceAiSectorSeries(series, dayKeys) {
  return (series || []).map((sector) => {
    const rows = (sector.rows || []).filter((row) => dayKeys.has(row.dayKey));
    const price = num(rows[rows.length - 1]?.close);
    return {
      ...sector,
      rows,
      level: round(price, 3),
      changePct: Number.isFinite(price) ? round(((price - 1000) / 1000) * 100, 3) : null
    };
  });
}

function projectMultiDayPayload(payload, days) {
  if (!payload?.rows?.length) return payload;
  const sliced = sliceMultiDayRows(payload.rows, days);
  const rows = downsampleChartRows(sliced, days >= 10 ? 1800 : 900);
  const first = rows[0];
  const last = rows[rows.length - 1];
  const dayCount = orderedMultiDayKeys(rows).length;
  const stats = multiDaySliceStats(rows, payload.index);
  const projected = {
    ...payload,
    days,
    rows,
    bounds: first && last ? { start: first.ts, end: last.ts } : payload.bounds,
    openPrice: first?.close ?? payload.openPrice,
    price: last?.close ?? payload.price,
    ...stats,
    source: String(payload.source || '').replace(
      /最近\d+个交易日/,
      `最近${dayCount}个交易日`
    ),
    partial: false
  };
  if (payload.estimatedCoverageByDate) {
    projected.estimatedCoverageByDate = Object.fromEntries(orderedMultiDayKeys(sliced)
      .map(date => [date, payload.estimatedCoverageByDate[date]]));
  }
  if (Array.isArray(payload.aiSectorSeries)) {
    projected.aiSectorSeries = sliceAiSectorSeries(
      payload.aiSectorSeries,
      new Set(orderedMultiDayKeys(sliced))
    );
  }
  return projected;
}

const canonicalMultiDayInFlight = new Map();
let canonicalMultiDayLoaded = false;
let canonicalMultiDayPersistTimer = null;
let canonicalMultiDayRefreshRunning = false;

function canonicalMultiDayTtl(period, now = Date.now()) {
  if (period === 'overnight' && overnightWindowOpen(now)) return 60000;
  return 30 * 60 * 1000;
}

function canonicalPayloadIsFresh(entry, period, indexKey = entry?.payload?.index) {
  if (!entry?.payload?.rows?.length || entry.stale || entry.payload.partial) return false;
  const now = Date.now();
  const bounds = sessionBounds(period, now);
  if (entry.timestamp < bounds.end && bounds.end <= now) return false;
  if (dailyIndexCache.get(indexKey)?.expires <= now) return false;
  if (now - entry.timestamp >= canonicalMultiDayTtl(period)) return false;
  if (
    period === 'overnight' &&
    overnightWindowOpen(now) &&
    !(entry.payload.rows.at(-1).ts >= sessionBounds('overnight', now).start)
  ) {
    return false;
  }
  return true;
}

function lookupCanonicalMultiDayEntry(indexKey, period) {
  const today = etDateString(Date.now());
  const todayKey = canonicalMultiDayKey(indexKey, period, today);
  const current = multiDayPayloadCache.get(todayKey);
  if (current?.payload?.rows?.length) {
    return { key: todayKey, entry: current, reused: false, date: today };
  }
  for (let offset = 1; offset <= 7; offset += 1) {
    const date = shiftEtDateString(today, -offset);
    const key = canonicalMultiDayKey(indexKey, period, date);
    const entry = multiDayPayloadCache.get(key);
    if (entry?.payload?.rows?.length) {
      return { key, entry, reused: true, date };
    }
  }
  return null;
}

function rememberCanonicalMultiDayPayload(indexKey, period, payload, extra = {}) {
  const date = etDateString(Date.now());
  const key = canonicalMultiDayKey(indexKey, period, date);
  rememberBoundedCache(
    multiDayPayloadCache,
    key,
    {
      timestamp: extra.timestamp ?? Date.now(),
      payload,
      etDate: date,
      stale: Boolean(extra.stale)
    },
    CANONICAL_CACHE_LIMIT
  );
  return key;
}

function serveCanonicalMultiDayPayload(entry, stale) {
  if (!entry?.payload?.rows?.length) return null;
  return stale ? { ...entry.payload, stale: true } : entry.payload;
}

function snapshotMultiDayHistory(indexKey) {
  if (!INDEX_MARKET_SECIDS[indexKey]) return { members: [], rows: {}, bases: {}, scope: 'snapshot' };
  const ctx = contexts?.[indexKey];
  if (!ctx) return { members: [], rows: {}, bases: {}, scope: 'snapshot' };
  const members = rankedMembers(
    ctx.constituents || [],
    indexWeightsForDate(indexKey),
    12
  );
  const rows = {};
  const bases = {};
  for (const { symbol } of members) {
    const stock = ctx.store?.[symbol];
    const prices = new Map();
    for (const period of ['overnight', 'pre', 'regular', 'post']) {
      for (const point of collectStockMinutePoints(stock, period)) {
        if (point?.price > 0 && Number.isFinite(point.timestamp)) {
          prices.set(Math.floor(point.timestamp / 60000) * 60000, point.price);
        }
      }
    }
    rows[symbol] = [...prices]
      .map(([ts, close]) => ({ ts, close }))
      .sort((a, b) => a.ts - b.ts);
    bases[symbol] = num(stock?.prevClose);
  }
  return { members, rows, bases, scope: 'snapshot' };
}

function cachedIndexHistoryForCanonical(indexKey) {
  const today = etDateString(Date.now());
  for (let offset = 0; offset <= 3; offset += 1) {
    const date = shiftEtDateString(today, -offset);
    const cached = indexHistoryCache.get(`${indexKey}:lb17:lim12:${date}`);
    if (cached && historyMapHasRows(cached.rows)) return cached;
  }
  return null;
}

function canonicalPayloadFromHistory(indexKey, period, history, source) {
  if (!INDEX_MARKET_SECIDS[indexKey] || !historyMapHasRows(history?.rows)) return null;
  loadIndexPreviousCloseCache();
  const closes = {
    ...trendCloses(indexKey),
    ...(dailyIndexCache.get(indexKey)?.closes || {})
  };
  const latest = mostRecentCompletedTradingDate();
  const cached = indexPreviousCloseCache.get(indexKey);
  if (cached?.price > 0) {
    const date = cached.date || previousIndexDate(latest);
    closes[date] ??= cached.price;
  }
  const stats = {};
  const historyRows = calibratedIndexRows(indexKey, history, period, 10, closes, null, stats);
  if (!historyRows.length) return null;
  const values = historyRows.map((row) => row.close);
  const first = historyRows[0];
  const last = historyRows[historyRows.length - 1];
  const price = last.close;
  const quoteBase = last.sessionBase;
  const rangeHigh = Math.max(...values);
  const rangeLow = Math.min(...values);
  const yearRange = getCachedIndexYearRange(indexKey);
  return {
    ok: true,
    index: indexKey,
    period,
    days: 10,
    multiDay: true,
    rows: historyRows,
    bounds: { start: first.ts, end: last.ts },
    preClose: quoteBase,
    previousRegularClose: quoteBase,
    price,
    changePct: quoteBase ? ((price - quoteBase) / quoteBase) * 100 : null,
    changeValue: quoteBase ? price - quoteBase : null,
    openPrice: first.close,
    averagePrice: values.reduce((sum, value) => sum + value, 0) / values.length,
    rangeHigh,
    rangeLow,
    amplitude: first.close ? ((rangeHigh - rangeLow) / first.close) * 100 : null,
    advances: null,
    declines: null,
    unchanged: null,
    constituentCount: contexts[indexKey]?.constituents?.length ?? null,
    estimatedMemberCount: stats.count,
    week52High: positivePrice(yearRange?.high),
    week52Low: positivePrice(yearRange?.low),
    yearRangeSource: yearRange?.source ?? null,
    yearRangeUpdatedAt: yearRange?.updatedAt ?? null,
    source,
    estimated: true,
    estimatedCoverage: stats.coverage,
    estimatedCoverageByDate: stats.coverageByDate,
    tradingDay: true,
    stale: true,
    partial: true,
    warning: null
  };
}

function buildCanonicalLocalFallback(indexKey, period) {
  if (!INDEX_MARKET_SECIDS[indexKey]) return null;
  const cachedHistory = cachedIndexHistoryForCanonical(indexKey);
  if (cachedHistory) {
    const payload = canonicalPayloadFromHistory(
      indexKey,
      period,
      cachedHistory,
      '富途成分股历史合成 · 缓存回退'
    );
    if (payload?.rows?.length) return payload;
  }
  return canonicalPayloadFromHistory(
    indexKey,
    period,
    snapshotMultiDayHistory(indexKey),
    '成分股分钟快照合成 · 缓存回退'
  );
}

function canonicalMultiDayDiskPayload() {
  const latest = new Map();
  for (const [key, entry] of multiDayPayloadCache.entries()) {
    if (!/^(sox|ndx):v5:(full|pre|post|overnight|regular):canonical:\d{4}-\d{2}-\d{2}$/.test(key)) {
      continue;
    }
    if (!entry?.payload?.rows?.length || entry.payload.partial) continue;
    const group = key.replace(/:\d{4}-\d{2}-\d{2}$/, '');
    const date = key.slice(-10);
    const previous = latest.get(group);
    if (!previous || date > previous.date) latest.set(group, { key, date, entry });
  }
  const entries = {};
  for (const { key, entry } of latest.values()) {
    entries[key] = {
      timestamp: entry.timestamp,
      etDate: entry.etDate || key.slice(-10),
      payload: entry.payload
    };
  }
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries
  };
}

function loadCanonicalMultiDayCache() {
  if (canonicalMultiDayLoaded) return;
  canonicalMultiDayLoaded = true;
  const file = INDEX_CANONICAL_FILE;
  if (!file) return;
  try {
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
    for (const [key, entry] of Object.entries(parsed?.entries || {})) {
      if (!entry?.payload?.rows?.length) continue;
      if (!/:canonical:\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      rememberBoundedCache(
        multiDayPayloadCache,
        key,
        {
          timestamp: Number(entry.timestamp) || 0,
          payload: entry.payload,
          etDate: entry.etDate || key.slice(-10),
          stale: true
        },
        CANONICAL_CACHE_LIMIT
      );
    }
  } catch (err) {
    console.error('读取指数多日曲线缓存失败。', err.message);
  }
}

function scheduleCanonicalMultiDaySave() {
  const file = INDEX_CANONICAL_FILE;
  if (!file) return;
  if (canonicalMultiDayPersistTimer) return;
  canonicalMultiDayPersistTimer = setTimeout(() => {
    canonicalMultiDayPersistTimer = null;
    persistCanonicalMultiDayCache();
  }, 1500);
  canonicalMultiDayPersistTimer.unref?.();
}

let canonicalWrite = null;
let canonicalDirty = false;

function persistCanonicalMultiDayCache() {
  const file = INDEX_CANONICAL_FILE;
  if (!file) return;
  clearTimeout(canonicalMultiDayPersistTimer);
  canonicalMultiDayPersistTimer = null;
  canonicalDirty = true;
  if (canonicalWrite) return canonicalWrite;
  // 同时只写一个临时文件。压缩过程中若有更新，再保存一次最新内容。
  canonicalWrite = Promise.resolve().then(async () => {
    const tempFile = file + '.tmp';
    try {
      while (canonicalDirty) {
        canonicalDirty = false;
        try {
          const json = JSON.stringify(canonicalMultiDayDiskPayload());
          const compressed = await new Promise((resolve, reject) => {
            zlib.gzip(json, { level: 6 }, (err, data) => err ? reject(err) : resolve(data));
          });
          await fs.promises.writeFile(tempFile, compressed);
          await fs.promises.rename(tempFile, file);
        } catch (err) {
          await fs.promises.unlink(tempFile).catch(() => {});
          console.error('保存指数多日曲线缓存失败。', err.message);
        }
      }
    } finally {
      canonicalWrite = null;
    }
  });
  return canonicalWrite;
}

function startCanonicalMultiDayRebuild(indexKey, period) {
  const key = canonicalMultiDayKey(indexKey, period);
  if (indexKey !== 'ai' && !contexts?.[indexKey]?.constituents?.length) {
    return Promise.resolve(null);
  }
  if (canonicalMultiDayInFlight.has(key)) return canonicalMultiDayInFlight.get(key);
  const generation = indexCacheGeneration.get(indexKey);
  const task = (async () => {
    let payload = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      payload =
        indexKey === 'ai'
          ? await buildAiMultiDayPayload(period, 10)
          : await buildMultiDayIndexPayload(indexKey, period, 10, {
              limit: 12,
              timeoutMs: 20000,
              compositeOnly: true
            });
      if (generation !== indexCacheGeneration.get(indexKey)) return null;
      if (payload?.rows?.length) break;
      if (attempt < 3) await delay(400 * (attempt + 1));
    }
    if (!payload?.rows?.length) return null;
    const ready = { ...payload, partial: false, days: 10, stale: false };
    rememberCanonicalMultiDayPayload(indexKey, period, ready);
    scheduleCanonicalMultiDaySave();
    return ready;
  })().finally(() => {
    if (canonicalMultiDayInFlight.get(key) === task) canonicalMultiDayInFlight.delete(key);
  });
  canonicalMultiDayInFlight.set(key, task);
  return task;
}

async function getCanonicalMultiDayPayload(indexKey, period, options = {}) {
  if (indexKey !== 'ai' && !INDEX_MARKET_SECIDS[indexKey]) return null;
  const wait = options.wait !== false;
  const boundMs =
    Number(options.boundMs) > 0
      ? Math.max(200, Number(options.boundMs))
      : canonicalForegroundWaitMs(options.fast !== false);
  const key = canonicalMultiDayKey(indexKey, period);
  const cached = multiDayPayloadCache.get(key);
  if (canonicalPayloadIsFresh(cached, period, indexKey)) return cached.payload;

  const reusable = lookupCanonicalMultiDayEntry(indexKey, period);
  if (!wait && reusable?.entry?.payload?.rows?.length) {
    if (reusable.reused) {
      rememberCanonicalMultiDayPayload(indexKey, period, reusable.entry.payload, {
        timestamp: reusable.entry.timestamp,
        stale: true
      });
    }
    startCanonicalMultiDayRebuild(indexKey, period).catch((err) => {
      console.error(
        `${String(indexKey).toUpperCase()} ${period} 曲线后台刷新失败。`,
        err.message
      );
    });
    return serveCanonicalMultiDayPayload(reusable.entry, true);
  }

  const task = startCanonicalMultiDayRebuild(indexKey, period);
  if (wait && indexKey !== 'ai') return task;

  const result = task.then(payload => ({ payload }), error => {
    if (indexKey !== 'ai') throw error;
    console.error('AI 多日历史读取失败。', error.message);
    return { payload: null };
  });
  const winner = wait ? await result : await Promise.race([
    result, delay(boundMs).then(() => ({ timedOut: true }))
  ]);
  if (winner.payload?.rows?.length) return winner.payload;
  const latest = multiDayPayloadCache.get(canonicalMultiDayKey(indexKey, period));
  if (latest?.payload?.rows?.length && !latest.payload.partial) return latest.payload;
  if (reusable?.entry?.payload?.rows?.length) {
    return serveCanonicalMultiDayPayload(reusable.entry, true);
  }
  if (indexKey === 'ai') {
    // 超时先用本地分钟线，完全冷启动则等待同一批历史请求。
    const local = aiSnapshotPayload(period, 10);
    if (local?.rows.length) return { ...local, stale: true };
    return winner.timedOut ? (await result).payload : null;
  }
  const fallback = buildCanonicalLocalFallback(indexKey, period);
  if (fallback?.rows?.length) {
    const current = multiDayPayloadCache.get(canonicalMultiDayKey(indexKey, period));
    if (current?.payload?.rows?.length && !current.payload.partial) return current.payload;
    rememberCanonicalMultiDayPayload(indexKey, period, fallback, {
      timestamp: 0,
      stale: true
    });
    return fallback;
  }
  return winner.payload || null;
}

async function refreshCanonicalMultiDayIndex(indexKey) {
  if (!CANONICAL_REFRESH_INDEXES.includes(indexKey)) return;
  if (!contexts?.[indexKey]?.constituents?.length) return;
  for (const period of CANONICAL_REFRESH_PERIODS) {
    const lookup = lookupCanonicalMultiDayEntry(indexKey, period);
    const age = lookup ? Date.now() - (lookup.entry.timestamp || 0) : Infinity;
    if (
      !lookup ||
      lookup.reused ||
      lookup.entry.stale ||
      lookup.entry.payload?.partial ||
      age > canonicalMultiDayTtl(period) * 0.7 ||
      !canonicalPayloadIsFresh(
        multiDayPayloadCache.get(canonicalMultiDayKey(indexKey, period)),
        period,
        indexKey
      )
    ) {
      await getCanonicalMultiDayPayload(indexKey, period);
    }
  }
}

async function refreshCanonicalMultiDayCaches() {
  if (canonicalMultiDayRefreshRunning) return;
  canonicalMultiDayRefreshRunning = true;
  try {
    loadCanonicalMultiDayCache();
    for (const indexKey of CANONICAL_REFRESH_INDEXES) {
      await refreshCanonicalMultiDayIndex(indexKey);
    }
  } finally {
    canonicalMultiDayRefreshRunning = false;
  }
}

function mergeMultiDayPreferring(primaryRows, fallbackRows) {
  const primaryDays = new Set(
    (primaryRows || []).map((row) => row?.dayKey).filter(Boolean)
  );
  const lastPrimaryDay = [...primaryDays].sort().at(-1) || '';
  // 备用曲线只补左侧缺的交易日。比主曲线更新的日期属于还在走的 X，不能接到右端。
  const keptFallback = primaryDays.size
    ? (fallbackRows || []).filter(
        (row) => row?.dayKey && !primaryDays.has(row.dayKey) && row.dayKey <= lastPrimaryDay
      )
    : [];
  return mergeIndexSeries([keptFallback, primaryRows], null);
}

function scheduleMultiDayUpgrade(indexKey, period, days, cacheKey) {
  if (multiDayUpgradeInFlight.has(cacheKey)) return multiDayUpgradeInFlight.get(cacheKey);
  const generation = indexCacheGeneration.get(indexKey) || 0;
  const task = (async () => {
    try {
      const heavy =
        indexKey === 'ai'
          ? await buildAiMultiDayPayload(period, days)
          : await buildMultiDayIndexPayload(indexKey, period, days, {
              limit: 12,
              timeoutMs: 8000
            });
      if ((indexCacheGeneration.get(indexKey) || 0) !== generation) return;
      const current = multiDayPayloadCache.get(cacheKey)?.payload;
      if (heavy?.ok && heavy.rows?.length) {
        const merged = downsampleChartRows(
          mergeMultiDayPreferring(heavy.rows, current?.rows),
          days >= 10 ? 1800 : 900
        );
        const last = merged[merged.length - 1];
        const preClose = Number.isFinite(Number(heavy.previousRegularClose))
          ? Number(heavy.previousRegularClose)
          : Number(heavy.preClose);
        const price = Number.isFinite(last?.close) ? last.close : heavy.price;
        const payload = {
          ...heavy,
          rows: merged,
          bounds: merged.length
            ? { start: merged[0].ts, end: merged[merged.length - 1].ts }
            : heavy.bounds,
          price,
          changeValue:
            Number.isFinite(preClose) && Number.isFinite(price)
              ? price - preClose
              : heavy.changeValue,
          changePct:
            Number.isFinite(preClose) && preClose && Number.isFinite(price)
              ? ((price - preClose) / preClose) * 100
              : heavy.changePct,
          partial: false,
          stale: false
        };
        rememberBoundedCache(multiDayPayloadCache, cacheKey, { timestamp: Date.now(), payload }, 24);
      } else if (current?.rows?.length) {
        rememberBoundedCache(
          multiDayPayloadCache,
          cacheKey,
          {
            timestamp: Date.now(),
            payload: { ...current, partial: false }
          },
          24
        );
      }
    } catch (err) {
      console.error(
        `${String(indexKey).toUpperCase()} ${days}日曲线后台补齐失败。`,
        err.message
      );
      if ((indexCacheGeneration.get(indexKey) || 0) !== generation) return;
      const current = multiDayPayloadCache.get(cacheKey);
      if (current?.payload?.rows?.length) {
        rememberBoundedCache(
          multiDayPayloadCache,
          cacheKey,
          {
            timestamp: Date.now(),
            payload: { ...current.payload, partial: false }
          },
          24
        );
      }
    } finally {
      if (multiDayUpgradeInFlight.get(cacheKey) === task) multiDayUpgradeInFlight.delete(cacheKey);
    }
  })();
  multiDayUpgradeInFlight.set(cacheKey, task);
  return task;
}

async function getHistoricalIndexFallbackPayload(indexKey, period, days = 1) {
  const cacheKey = multiDayPayloadCacheKey(indexKey, period, days);
  const cached = multiDayPayloadCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 30 * 60 * 1000 &&
      !(dailyIndexCache.get(indexKey)?.expires <= Date.now())) {
    return cached.payload;
  }
  const generation = indexCacheGeneration.get(indexKey);
  const payload = await buildMultiDayIndexPayload(indexKey, period, days);
  if (generation !== indexCacheGeneration.get(indexKey)) return null;
  if (payload?.rows?.length) {
    rememberBoundedCache(multiDayPayloadCache, cacheKey, { timestamp: Date.now(), payload }, 24);
  }
  return payload;
}

function getAiMultiDayMembers() {
  return AI_SECTOR_DEFS.flatMap((sector) =>
    sector.symbols
      .map((symbol) => contexts.ai.constituents.find((item) => item.symbol === symbol))
      .filter(Boolean)
      .sort(
        (a, b) =>
          (num(contexts.ai.store[b.symbol]?.marketCap) || 0) -
          (num(contexts.ai.store[a.symbol]?.marketCap) || 0)
      )
      .slice(0, 3)
  );
}

async function getAiHistoryMap(days) {
  const lookback = Math.max(13, Math.floor(Number(days) || 0));
  const key = `lb${lookback}:${etDateString(Date.now())}`;
  const cached = aiHistoryCache.get(key);
  if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) return cached.rows;
  if (aiHistoryInFlight.has(key)) return aiHistoryInFlight.get(key).task;
  // 慢成员尚未返回时，允许前台在等待预算耗尽后使用已到达的真实分钟线。
  const partial = {};
  const task = Promise.all(
    getAiMultiDayMembers().map(async (item) => {
      const rows = compactHistoryRows(
        await fetchFutuHistory(item.symbol, lookback).catch(() => []),
        marketForSymbol(item.symbol)
      );
      if (rows.length) partial[item.symbol] = rows;
    })
  )
    .then(() => {
      if (historyMapHasRows(partial) && aiHistoryInFlight.get(key)?.task === task) {
        rememberBoundedCache(aiHistoryCache, key, { timestamp: Date.now(), rows: partial }, 4);
      }
      return partial;
    })
    .finally(() => {
      if (aiHistoryInFlight.get(key)?.task === task) aiHistoryInFlight.delete(key);
    });
  aiHistoryInFlight.set(key, { task, partial });
  return task;
}

async function getIndexHistoryMap(indexKey, days, options = {}) {
  const limit = Math.max(1, Math.min(16, Number(options.limit) || 12));
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 45000);
  const lookback = Math.max(17, Math.floor(Number(days) || 0));
  const key = `${indexKey}:lb${lookback}:lim${limit}:${etDateString(Date.now())}`;
  const cached = indexHistoryCache.get(key);
  const now = Date.now();
  if (!contexts?.[indexKey]?.constituents) {
    return { members: cached?.members || [], rows: cached?.rows || {} };
  }
  const crossedBoundary = cached && ['overnight', 'pre', 'regular', 'post'].some(period => {
    const { start, end } = sessionBounds(period, now);
    return (cached.timestamp < start && start <= now) || (cached.timestamp < end && end <= now);
  });
  if (cached && !crossedBoundary && now - cached.timestamp < (overnightWindowOpen(now) ? 60000 : 300000)) {
    return { rows: cached.rows, members: cached.members };
  }
  if (indexHistoryInFlight.has(key)) return indexHistoryInFlight.get(key);
  const generation = indexCacheGeneration.get(indexKey);
  const members = rankedMembers(contexts[indexKey].constituents, indexWeightsForDate(indexKey), limit);
  if (!(await isOpenDListening()) || generation !== indexCacheGeneration.get(indexKey)) {
    return { members, rows: {} };
  }
  if (indexHistoryInFlight.has(key)) return indexHistoryInFlight.get(key);
  // Share timestamp parsing across symbols and retain only the two fields used.
  const timestamps = new Map();
  const task = Promise.all(
    members.map(async ({ symbol }) => {
      const raw = await fetchFutuHistory(symbol, lookback, timeoutMs).catch(() => []);
      // Keep the same day's observations if a rate-limited refresh misses this member.
      if (!raw.length && cached?.rows?.[symbol]?.length) return [symbol, cached.rows[symbol]];
      const prices = new Map();
      for (const row of raw) {
        if (!timestamps.has(row.time)) timestamps.set(row.time, parseEtTimestamp(row.time));
        const ts = row.ts ?? timestamps.get(row.time);
        if (Number.isFinite(ts) && row.close > 0) prices.set(ts, Number(row.close));
      }
      return [symbol, [...prices].map(([ts, close]) => ({ ts, close })).sort((a, b) => a.ts - b.ts)];
    })
  )
    .then((entries) => {
      const rows = Object.fromEntries(entries);
      if (generation === indexCacheGeneration.get(indexKey) && historyMapHasRows(rows)) {
        rememberBoundedCache(
          indexHistoryCache,
          key,
          { timestamp: Date.now(), rows, members },
          2
        );
      }
      return { rows, members };
    })
    .finally(() => {
      if (indexHistoryInFlight.get(key) === task) indexHistoryInFlight.delete(key);
    });
  indexHistoryInFlight.set(key, task);
  return task;
}

function regularSessionClosePrice(rows) {
  let price = null;
  for (const row of rows || []) {
    const parts = multiDayParts(row.ts, 'US');
    if (!parts) continue;
    const clock = usSessionClock(parts);
    if (parts.minutes >= 570 && parts.minutes <= clock.regularEnd) price = row.close;
  }
  return Number.isFinite(price) && price > 0 ? price : null;
}

function weightedPriceReturn(basePrices, nextPrices, weights, indexWeights) {
  let weighted = 0;
  let totalWeight = 0;
  for (const symbol of Object.keys(nextPrices)) {
    const change = pct(basePrices[symbol], nextPrices[symbol]);
    const weight = weights[symbol];
    if (!Number.isFinite(change) || !weight) continue;
    weighted += change * weight;
    totalWeight += weight;
  }
  if (!totalWeight) return null;
  return indexWeights ? weighted : weighted / totalWeight;
}

// 指数常规盘收盘是已知的。全天其他时点按成分股相对该日常规盘收盘价的涨跌还原，
// 所以夜盘开盘是夜盘那一笔的价格，盘后收盘是盘后最后一笔，而不是把整天起点钉在昨收上。
function legacyRowKept(row, period, market, completedOnly, now, cutoff, openNight) {
  if (!Number.isFinite(row.ts) || row.ts > now) return false;
  if (period === 'overnight' && !multiDayRowInPeriod(row.ts, period, market)) return false;
  // 夜盘多日线要带着当晚还在走的那一截，右端停在最新一分钟，而不是上一夜的 04:00。
  if (completedOnly && openNight && row.ts >= cutoff) return true;
  if (!(row.ts < cutoff)) return false;
  if (!completedOnly) return true;
  const end = periodSessionEndTs(row.dayKey, period, market);
  return Number.isFinite(end) && end <= cutoff;
}

function buildLegacyMultiDayComposite(
  prepared,
  days,
  anchor,
  period,
  completedOnly = false,
  cutoffMarket = null,
  dateWeights = null
) {
  const now = Date.now();
  const dated = prepared.map(member => {
    const market = cutoffMarket || member.market || 'US';
    const cutoff = multiDayHistoryCutoff(period, market, now);
    const openNight = period === 'overnight' && market === 'US' && overnightWindowOpen(now);
    const rows = member.rows.filter(row =>
      legacyRowKept(row, period, market, completedOnly, now, cutoff, openNight)
    );
    return { ...member, rows };
  });
  let allDates = [...new Set(dated.flatMap((member) => member.rows.map((row) => row.dayKey)))].sort();
  if (period === 'full') {
    const usCutoff = multiDayHistoryCutoff('full', 'US', now);
    allDates = allDates.filter((day) => {
      const end = periodSessionEndTs(day, 'full', 'US');
      return Number.isFinite(end) && end <= usCutoff;
    });
  }
  const dates = allDates.slice(-days);
  const built = [];
  for (const date of dates) {
    const active = dated
      .map((member) => ({ ...member, rows: member.rows.filter((row) => row.dayKey === date) }))
      .filter((member) => member.rows.length);
    const times = [...new Set(active.flatMap((member) => member.rows.map((row) => row.ts)))].sort(
      (a, b) => a - b
    );
    const weights = dateWeights?.(date);
    if (weights) {
      for (const member of active) member.weight = weights[member.item.symbol];
    }
    const points = [];
    const cursors = active.map(() => 0);
    for (const timestamp of times) {
      let weighted = 0;
      let totalWeight = 0;
      for (let memberIndex = 0; memberIndex < active.length; memberIndex += 1) {
        const member = active[memberIndex];
        const rows = member.rows;
        while (cursors[memberIndex] + 1 < rows.length && rows[cursors[memberIndex] + 1].ts <= timestamp) {
          cursors[memberIndex] += 1;
        }
        const point = rows[cursors[memberIndex]]?.ts <= timestamp ? rows[cursors[memberIndex]] : rows[0];
        const change = pct(rows[0].close, point.close);
        if (!Number.isFinite(change) || !member.weight) continue;
        weighted += change * member.weight;
        totalWeight += member.weight;
      }
      if (!totalWeight) continue;
      points.push({ timestamp, ret: weights ? weighted : weighted / totalWeight });
    }
    if (points.length) built.push({ date, points });
  }
  let nextStart = anchor;
  const dayBases = new Array(built.length);
  for (let index = built.length - 1; index >= 0; index -= 1) {
    const factor = 1 + built[index].points[built[index].points.length - 1].ret / 100;
    dayBases[index] =
      index === built.length - 1
        ? anchor
        : factor > 0.000001
          ? nextStart / factor
          : nextStart;
    nextStart = dayBases[index];
  }
  const result = [];
  for (let index = 0; index < built.length; index += 1) {
    for (const point of built[index].points) {
      const close = dayBases[index] * (1 + point.ret / 100);
      result.push({
        dayKey: built[index].date,
        time: formatEtTimestamp(point.timestamp),
        ts: point.timestamp,
        open: close,
        high: close,
        low: close,
        close,
        volume: null
      });
    }
  }
  return result;
}

function sessionIndexLevels(prepared, anchorDate, anchorRegularClose, dateWeights) {
  const weights = {};
  const regularCloses = {};
  const barsByDay = new Map();
  for (const member of prepared) {
    if (!member.weight) continue;
    weights[member.item.symbol] = member.weight;
    for (const row of member.rows) {
      if (!row.dayKey) continue;
      if (!barsByDay.has(row.dayKey)) barsByDay.set(row.dayKey, new Map());
      const dayBars = barsByDay.get(row.dayKey);
      if (!dayBars.has(member.item.symbol)) dayBars.set(member.item.symbol, []);
      dayBars.get(member.item.symbol).push(row);
    }
  }
  for (const [day, bySymbol] of barsByDay) {
    regularCloses[day] = {};
    for (const [symbol, rows] of bySymbol) {
      const price = regularSessionClosePrice(rows);
      if (Number.isFinite(price)) regularCloses[day][symbol] = price;
    }
  }
  const dates = Object.keys(regularCloses)
    .filter((day) => Object.keys(regularCloses[day]).length)
    .sort();
  const indexRegular = {};
  if (anchorDate && dates.includes(anchorDate) && Number.isFinite(anchorRegularClose)) {
    indexRegular[anchorDate] = anchorRegularClose;
  }
  const link = (prevDay, nextDay) => {
    const change = weightedPriceReturn(
      regularCloses[prevDay],
      regularCloses[nextDay],
      dateWeights?.(nextDay) ?? weights, Boolean(dateWeights)
    );
    if (!Number.isFinite(change)) return null;
    return 1 + change / 100;
  };
  for (let index = dates.indexOf(anchorDate); index >= 0 && index < dates.length - 1; index += 1) {
    if (!Number.isFinite(indexRegular[dates[index]])) break;
    const factor = link(dates[index], dates[index + 1]);
    if (!(factor > 0.000001)) break;
    indexRegular[dates[index + 1]] = indexRegular[dates[index]] * factor;
  }
  for (let index = dates.indexOf(anchorDate); index > 0; index -= 1) {
    if (!Number.isFinite(indexRegular[dates[index]])) break;
    const factor = link(dates[index - 1], dates[index]);
    if (!(factor > 0.000001)) break;
    indexRegular[dates[index - 1]] = indexRegular[dates[index]] / factor;
  }
  return { barsByDay, regularCloses, indexRegular, weights };
}

function buildAiHistoryComposite(
  members,
  historyMap,
  period,
  days,
  main = false,
  indexKey = 'ai',
  preparedRows = null,
  startBase = null
) {
  const dateWeights = INDEX_MARKET_SECIDS[indexKey]
    ? date => weightsForMembers(indexKey, date, members) : null;
  const initial = dateWeights?.(currentIndexDate());
  const prepared = members
    .map((item) => {
      const market = marketForSymbol(item.symbol);
      const rows = (preparedRows
        ? preparedRows[item.symbol] || []
        : (historyMap[item.symbol] || [])
            .map((row) => ({
              ...row,
              ts: Number.isFinite(row.ts) ? row.ts : parseMarketTimestamp(row.time, market)
            }))
            .filter(
              (row) =>
                Number.isFinite(row.ts) &&
                Number.isFinite(row.close) &&
                multiDayRowInPeriod(row.ts, period, market)
            )
            .map((row) => ({
              ...row,
              dayKey:
                period === 'full'
                  ? multiDaySessionDateKey(row.ts, 'US')
                  : row.dayKey || multiDayDateKey(row.ts, period, market)
            }))
            .filter((row) => row.dayKey)
            .sort((a, b) => a.ts - b.ts)
      )
        .map((row) =>
          period === 'full' || (period === 'overnight' && indexKey === 'ai')
            ? { ...row, dayKey: multiDaySessionDateKey(row.ts, 'US') }
            : row
        )
        .filter((row) => row.dayKey && Number.isFinite(row.ts))
        .sort((a, b) => a.ts - b.ts);
      return {
        item,
        market,
        rows,
        weight: initial ? initial[item.symbol] : main
          ? indexCandidateWeight(indexKey, item, contexts[indexKey].store[item.symbol])
          : 1
      };
    })
    .filter((member) => member.rows.length);
  const anchor =
    Number.isFinite(startBase) && startBase > 0
      ? startBase
      : indexKey === 'ai'
        ? 1000
        : null;
  // 真实指数没有昨收时不能退回 1000，否则 10 日会变成和 2 日完全不同的量级并被缓存住。
  if (!Number.isFinite(anchor)) return [];
  const usOnly = prepared.every((member) => member.market !== 'HK');
  // 含港股的全天也按美股已完成交易日封口。港股 K 线只能并进这个美股 dayKey，不能另开一天。
  if (!usOnly && period === 'full') {
    return buildLegacyMultiDayComposite(prepared, days, anchor, period, true, 'US');
  }
  // 全天和盘中用常规盘收盘做锚。盘前、盘后、夜盘没有常规盘收盘价，按本时段自己的结束时刻取已完成的交易日。
  if (!usOnly || (period !== 'full' && period !== 'regular')) {
    return buildLegacyMultiDayComposite(prepared, days, anchor, period, usOnly && period !== 'full',
      null, dateWeights);
  }
  let anchorDate = mostRecentCompletedTradingDate();
  // 历史源可能落后一个交易日，AI 可用最近有常规盘数据的交易日作等权锚点。
  if (indexKey === 'ai') {
    let latest = '';
    for (const member of prepared) {
      for (const row of member.rows) {
        if (row.dayKey > latest && row.dayKey <= anchorDate &&
            multiDayRowInPeriod(row.ts, 'regular', 'US')) latest = row.dayKey;
      }
    }
    if (latest) anchorDate = latest;
  }
  const { barsByDay, regularCloses, indexRegular, weights } = sessionIndexLevels(
    prepared,
    anchorDate,
    anchor,
    dateWeights
  );
  const cutoff = multiDayHistoryCutoff(period, 'US');
  const completedDates = [...barsByDay.keys()]
    .filter((day) => {
      const end = periodSessionEndTs(day, period, 'US');
      return Number.isFinite(end) && end <= cutoff && Number.isFinite(indexRegular[day]);
    })
    .sort();
  // 今天是 X 时只保留到 X-1。多出来的一天加在左边。
  const dates = completedDates.slice(-days);
  const result = [];
  for (const date of dates) {
    const bySymbol = barsByDay.get(date);
    const regPrices = regularCloses[date] || {};
    const sessionWeights = dateWeights?.(date) ?? weights;
    const times = [
      ...new Set(
        [...bySymbol.values()].flatMap((rows) =>
          rows.filter((row) => row.ts < cutoff).map((row) => row.ts)
        )
      )
    ].sort((a, b) => a - b);
    const cursors = new Map();
    for (const timestamp of times) {
      const prices = dateWeights ? { ...regPrices } : {};
      for (const [symbol, rows] of bySymbol) {
        let cursor = cursors.get(symbol) || 0;
        while (cursor + 1 < rows.length && rows[cursor + 1].ts <= timestamp) cursor += 1;
        cursors.set(symbol, cursor);
        const row = rows[cursor];
        const price = row && row.ts <= timestamp && row.ts < cutoff ? row.close : null;
        if (Number.isFinite(price)) prices[symbol] = price;
      }
      const change = weightedPriceReturn(regPrices, prices, sessionWeights, Boolean(dateWeights));
      if (!Number.isFinite(change)) continue;
      const close = indexRegular[date] * (1 + change / 100);
      result.push({
        dayKey: date,
        time: formatEtTimestamp(timestamp),
        ts: timestamp,
        open: close,
        high: close,
        low: close,
        close,
        volume: null
      });
    }
  }
  return result;
}

function prepareAiHistoryRows(members, historyMap, period) {
  return Object.fromEntries(
    members.map((item) => {
      const market = marketForSymbol(item.symbol);
      const rows = (historyMap[item.symbol] || [])
        .map((row) => ({
          ...row,
          ts: Number.isFinite(row.ts) ? row.ts : parseMarketTimestamp(row.time, market)
        }))
        .filter(
          (row) =>
            Number.isFinite(row.ts) &&
            Number.isFinite(row.close) &&
            multiDayRowInPeriod(row.ts, period, market)
        )
        .map((row) => ({
          ...row,
          dayKey: multiDayDateKey(row.ts, period, market)
        }))
        .filter((row) => row.dayKey)
        .sort((a, b) => a.ts - b.ts);
      return [item.symbol, rows];
    })
  );
}

function aiSnapshotPayload(period, days) {
  const key = `lb${Math.max(13, days)}:${etDateString(Date.now())}`;
  const history = {};
  const periods = period === 'full' ? ['overnight', 'pre', 'regular', 'post'] : [period];
  for (const { symbol } of getAiMultiDayMembers()) {
    const prices = new Map();
    for (const part of periods) {
      for (const point of collectStockMinutePoints(contexts.ai.store[symbol], part)) {
        if (Number.isFinite(point.timestamp) && positivePrice(point.price)) {
          prices.set(point.timestamp, point.price);
        }
      }
    }
    const received = aiHistoryInFlight.get(key)?.partial[symbol] || aiHistoryCache.get(key)?.rows[symbol];
    for (const row of received || []) {
      if (Number.isFinite(row.ts) && positivePrice(row.close)) prices.set(row.ts, row.close);
    }
    if (prices.size) history[symbol] = Array.from(prices, ([ts, close]) => ({ ts, close }));
  }
  return historyMapHasRows(history) ? aiPayloadFromHistory(period, days, history) : null;
}

async function buildAiMultiDayPayload(period, days) {
  return aiPayloadFromHistory(period, days, await getAiHistoryMap(days));
}

function aiPayloadFromHistory(period, days, historyMap) {
  const multiDayMembers = getAiMultiDayMembers();
  const eligible =
    period === 'full'
      ? multiDayMembers
      : multiDayMembers.filter((item) => marketForSymbol(item.symbol) === 'US');
  const preparedRows = prepareAiHistoryRows(eligible, historyMap, period);
  const mainRows = buildAiHistoryComposite(
    eligible,
    historyMap,
    period,
    days,
    true,
    'ai',
    preparedRows
  );
  const sectorSeries = AI_SECTOR_DEFS.map((sector) => {
    const members = eligible.filter((item) => item.sectorKey === sector.key);
    const rows = buildAiHistoryComposite(
      members,
      historyMap,
      period,
      days,
      false,
      'ai',
      preparedRows
    );
    const last = rows[rows.length - 1];
    const price = num(last?.close);
    return {
      key: sector.key,
      name: sector.name,
      level: round(price, 3),
      changePct: Number.isFinite(price) ? round(((price - 1000) / 1000) * 100, 3) : null,
      rows: downsampleChartRows(rows, 900)
    };
  });
  if (!mainRows.length) {
    return {
      ok: true,
      index: 'ai',
      period,
      days,
      multiDay: true,
      rows: [],
      bounds: null,
      price: null,
      changePct: null,
      changeValue: null,
      rangeHigh: null,
      rangeLow: null,
      amplitude: null,
      openPrice: null,
      averagePrice: null,
      source: 'AI成分股等权合成 · 多日',
      warning: '最近交易日暂无该时段数据',
      estimated: true,
      aiSectorSeries: []
    };
  }
  const values = mainRows.map((row) => row.close);
  const first = mainRows[0];
  const last = mainRows[mainRows.length - 1];
  const price = last.close;
  const rangeHigh = Math.max(...values);
  const rangeLow = Math.min(...values);
  return {
    ok: true,
    index: 'ai',
    period,
    days,
    multiDay: true,
    rows: downsampleChartRows(mainRows, days >= 10 ? 1800 : 900),
    bounds: { start: first.ts, end: last.ts },
    preClose: 1000,
    previousRegularClose: 1000,
    price,
    changePct: (price - 1000) / 10,
    changeValue: price - 1000,
    openPrice: first.close,
    averagePrice: values.reduce((sum, value) => sum + value, 0) / values.length,
    rangeHigh,
    rangeLow,
    amplitude: ((rangeHigh - rangeLow) / 1000) * 100,
    advances: null,
    declines: null,
    unchanged: null,
    constituentCount: eligible.length,
    source: period === 'full'
      ? 'AI成分股等权合成 · 多日'
      : 'AI美股成分股等权合成 · 多日',
    estimated: true,
    estimatedCoverage: eligible.length
      ? Object.keys(historyMap).filter((symbol) =>
          eligible.some((item) => item.symbol === symbol)
        ).length / eligible.length
      : 0,
    tradingDay: true,
    stale: false,
    warning: '多日历史曲线使用每板块市值靠前3只代表成分合成',
    aiSectorSeries: sectorSeries
  };
}

function diagnoseIndexRows(rows, preClose, period, currentSession) {
  const validRows = (rows || []).filter(
    (row) => Number.isFinite(row.close) && Number.isFinite(row.ts)
  );
  const values = validRows.map((row) => row.close);
  const issues = [];
  if (!Number.isFinite(preClose) || preClose <= 0) issues.push('昨收基准无效');
  if (validRows.length < 2) issues.push('有效分时点不足');
  if (values.length >= 2 && Number.isFinite(preClose) && preClose > 0) {
    const spreadPct = ((Math.max(...values) - Math.min(...values)) / preClose) * 100;
    if (spreadPct < 0.02) issues.push('走势接近横线');
  }
  if (period === currentSession && validRows.length < 5) issues.push('当前时段数据点过少');
  if (period === currentSession && validRows.length) {
    const ageMs = Date.now() - validRows[validRows.length - 1].ts;
    if (ageMs > 3 * 60000) issues.push('走势超过 3 分钟未更新');
  }
  return {
    healthy: issues.length === 0,
    issues,
    pointCount: validRows.length,
    firstTime: validRows[0]?.time || null,
    lastTime: validRows[validRows.length - 1]?.time || null
  };
}

async function repairIndexSeries(indexKey, period) {
  const currentSession = getSession(getEtParts(new Date()));
  const beforeTrend = indexTrendCache.get(indexKey) || null;
  loadIndexPreviousCloseCache();
  const beforePreClose =
    beforeTrend?.previousRegularClose ||
    beforeTrend?.preClose ||
    indexPreviousCloseCache.get(indexKey)?.price ||
    null;
  const beforeRows =
    period === 'regular' && beforeTrend?.rows?.length
      ? beforeTrend.rows
      : buildSyntheticIndexSeries(
          indexKey,
          period,
          beforePreClose,
          false,
          null,
          null,
          { preserveMinutePath: true }
        );
  const before = diagnoseIndexRows(
    beforeRows,
    beforePreClose,
    period,
    currentSession
  );

  clearIndexCaches(indexKey);
  await refreshData(indexKey).catch(() => {});

  let trend = null;
  try {
    trend = await fetchIndexTrend(indexKey);
  } catch (err) {
    console.error(`${indexKey.toUpperCase()} 修复时指数源仍不可用。`, err.message);
  }
  await hydrateIndexMinuteSeries(
    indexKey,
    period === 'full' ? currentSession : period,
    16
  ).catch(() => {});

  const preClose =
    trend?.previousRegularClose ||
    trend?.preClose ||
    indexPreviousCloseCache.get(indexKey)?.price ||
    beforePreClose;
  const bounds = sessionBounds(
    period,
    period === 'full' || period === currentSession ? Date.now() : trend?.rows?.slice(-1)[0]?.ts || Date.now()
  );
  let rows = [];
  if (period === 'regular' && trend?.rows?.length) {
    rows = mergeIndexSeries([trend.rows], bounds);
  } else {
    rows = mergeIndexSeries(
      [
        buildSyntheticIndexSeries(indexKey, period, preClose, false, null, bounds, {
          preserveMinutePath: true
        })
      ],
      bounds
    );
  }
  const after = diagnoseIndexRows(rows, preClose, period, currentSession);
  const issueText = before.issues.length ? before.issues.join('、') : '未发现异常';
  const resultText = after.issues.length ? after.issues.join('、') : '修复完成';
  return {
    repaired: !before.healthy,
    before,
    after,
    summary: `检测：${issueText}；${resultText}`,
    source: trend?.source || (period === 'regular' ? '指数备用数据' : '成分股加权合成')
  };
}

function clearIndexCaches(indexKey) {
  // Force a refresh without discarding persisted daily prices during an outage.
  const daily = dailyIndexCache.get(indexKey);
  if (daily) daily.expires = 0;
  indexTrendCache.delete(indexKey);
  indexTrendFailureUntil.delete(indexKey);
  indexGiwFailureUntil.delete(indexKey);
  indexFutuWebFailureUntil.delete(indexKey);
  indexQuoteCache.delete(indexKey);
  indexQuoteFailures.delete(indexKey);
  invalidateCompositeCaches(indexKey);
}

// A rebalance invalidates derived curves, never official trends or closes.
function invalidateCompositeCaches(indexKey) {
  for (const cache of [
    indexMinuteHydration, indexMinuteHydrationAttempts, indexSessionSeriesCache,
    multiDayPayloadCache, indexHistoryCache, indexHistoryInFlight,
    multiDayUpgradeInFlight, canonicalMultiDayInFlight
  ]) {
    for (const key of cache.keys()) {
      if (key.startsWith(`${indexKey}:`)) cache.delete(key);
    }
  }
  indexCacheGeneration.set(indexKey, (indexCacheGeneration.get(indexKey) || 0) + 1);
}

function sendJson(res, payload, statusCode = 200) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function serveStatic(req, res) {
  let requestPath = '/';
  try {
    requestPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  let relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === '.html'
        ? 'text/html; charset=utf-8'
        : ext === '.css'
          ? 'text/css; charset=utf-8'
          : ext === '.js'
            ? 'application/javascript; charset=utf-8'
            : ext === '.json'
              ? 'application/json; charset=utf-8'
              : ext === '.svg'
                ? 'image/svg+xml'
                : ext === '.woff2'
                  ? 'font/woff2'
                  : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// Futu often copies the regular update time (even 15:59:59) to both quotes.
// A distinct timestamp, however, can identify a retained, older session.
function extendedCloseDate(time) {
  const ts = parseEtTimestamp(time);
  if (ts == null) return null;
  const parts = getEtParts(new Date(ts));
  if (parts.minutes < 570 || !isUsMarketTradingDay(parts)) {
    return mostRecentCompletedTradingDate(ts);
  }
  return formatDateParts(parts);
}

// Only the overnight and (once started) pre-market ranges belong to the new day.
// Futu time can be the last regular trade, so use the observation label for age.
function newDayRange(stock, status) {
  const asOf = Date.parse(status.lastUpdated);
  const periods = status.session === 'pre' ? ['overnight', 'pre'] : ['overnight'];
  let high = null;
  let low = null;
  for (const period of periods) {
    const value = stock[period];
    if (!value || /暂无|上一交易日收盘/.test(value.label)) continue;
    const observed = parseEtTimestamp(value.label);
    if (observed != null && Number.isFinite(asOf)) {
      const bounds = sessionBounds(period, asOf);
      if (observed < bounds.start || observed >= bounds.end) continue;
    }
    const top = positivePrice(value.high) ?? positivePrice(value.price);
    const bottom = positivePrice(value.low) ?? positivePrice(value.price);
    if (top) high = Math.max(high ?? top, top);
    if (bottom) low = Math.min(low ?? bottom, bottom);
  }
  return { high, low };
}

function extendedSessionFields(stock, status, statsPeriod = null) {
  const session = status?.session;
  const regular = stock.regular;
  // Sina can leave a stale regular quote in place if either input was missing.
  // For restored snapshots only the stored prices are available.
  const source = quoteInputs.get(stock);
  const prior = positivePrice(round(source ? source.priorClose : stock.prevClose, 3));
  const closed = positivePrice(round(source ? source.lastPrice : regular?.price, 3));
  const live = session === 'regular';
  const us = (stock.market || marketForSymbol(stock.symbol)) === 'US';
  const reliable = us && SESSION_LABELS[session] && (!source || (source.session === 'regular') === live);

  function baseFor(value) {
    if (!reliable || /暂无/.test(value.label)) return null;
    // A placeholder has no trade timestamp. Its time can predate the current close.
    if (value.label === '上一交易日收盘') return live ? prior : closed;
    if (!positivePrice(value.price)) return null;

    if (value.time && value.time !== regular?.time) {
      const date = extendedCloseDate(value.time);
      const asOf = Date.parse(status.lastUpdated);
      const regularDate = extendedCloseDate(regular?.time) || stock.tradeDate;
      const latest = Number.isFinite(asOf) ? mostRecentCompletedTradingDate(asOf)
        : live && regularDate ? previousIndexDate(regularDate) : regularDate;
      if (date && latest && date !== latest) {
        // While trading, prevClose is the only completed close we know.
        return !live && date === previousIndexDate(latest) ? prior : null;
      }
    }
    if (live) return prior;
    if (!closed) return null;

    // Only a source rate can disambiguate a carried post with no afterTime.
    // The internal fallback percentage is itself calculated from prior.
    const reported = reportedAfterRates.get(value);
    if (reported != null && prior && round(reported) === round(pct(prior, value.price)) &&
        round(reported) !== round(pct(closed, value.price))) return prior;
    return closed;
  }

  function serialize(value, basePrice = baseFor(value)) {
    if (!basePrice) return { ...value, basePrice: null, change: null };
    if (value.label === '上一交易日收盘') {
      return { ...value, price: basePrice, basePrice, change: 0, changePct: 0 };
    }
    if (!positivePrice(value.price)) return { ...value, basePrice, change: null };
    return {
      ...value, basePrice,
      change: round(value.price - basePrice, 3),
      changePct: round(pct(basePrice, value.price), 2)
    };
  }

  // Counts need only one return. Avoid date/range work for unrelated sessions.
  if (statsPeriod === 'post' || statsPeriod === 'overnight') {
    return { [statsPeriod]: serialize(stock[statsPeriod] || sessionValue()) };
  }
  let full = stock.full || sessionValue();
  const pendingRoll = session === 'pre' && closed && round(stock.prevClose, 3) !== closed;
  if (us && (session === 'overnight' || pendingRoll)) {
    full = serialize(full, reliable ? closed : null);
    if (!statsPeriod) Object.assign(full, newDayRange(stock, status));
  }
  if (statsPeriod === 'full') return { full };
  return {
    post: serialize(stock.post || sessionValue()),
    overnight: serialize(stock.overnight || sessionValue()),
    full
  };
}

function constituentChange(ctx, symbol, period) {
  const stock = ctx.store[symbol];
  if (!stock) return null;
  if (period === 'post' || period === 'overnight' || period === 'full') {
    return num(extendedSessionFields(stock, ctx.status, period)[period].changePct);
  }
  return num(stock[period]?.changePct);
}

function dataPayload(requestedIndex, includeRaw = false) {
  const ctx = contexts[requestedIndex];
  const officialIndex = Boolean(INDEX_MARKET_SECIDS[requestedIndex]);
  const selection = officialIndex
    ? indexWeightSelection(requestedIndex, currentIndexDate())
    : boardWeights(requestedIndex, ctx.constituents, ctx.store);
  const { weights } = selection;
  const constituentCount = ctx.constituents.length;
  const constituentSource = ctx.constituentSync?.source || '本地名单';
  const constituentsUpdatedAt = ctx.constituentsUpdatedAt || null;
  const stocks = ctx.constituents
    .map((item) => {
      const raw = ctx.store[item.symbol] || { symbol: item.symbol };
      const indexWeight = weights[item.symbol] ?? null;
      return {
        ...(includeRaw ? raw : {}),
        symbol: item.symbol,
        code: item.code || item.symbol,
        futuCode: item.futuCode || futuCodeForSymbol(item.symbol),
        cnName: item.cnName,
        enName: item.enName,
        updatedAt: raw.updatedAt ?? null,
        indexWeight,
        indexWeightPct: indexWeight == null ? null : indexWeight * 100,
        name: item.name,
        ...(officialIndex ? { weight: indexWeight } : {}),
        category:
          requestedIndex === 'ai'
            ? item.sector || item.category || 'AI主线'
            : item.category || raw.category || CATEGORY_BY_SYMBOL[item.symbol] || '其他',
        prevClose: round(raw.prevClose, 3),
        marketCap: round(raw.marketCap, 0),
        marketCapCurrency:
          raw.marketCapCurrency || (marketForSymbol(item.symbol) === 'HK' ? 'HKD' : 'USD'),
        market: raw.market || marketForSymbol(item.symbol),
        ...stockPriceRanges(raw, item.symbol),
        regular: raw.regular || sessionValue(),
        pre: raw.pre || sessionValue(),
        ...extendedSessionFields(raw, ctx.status),
        tradeDate: raw.tradeDate || null,
        sector: item.sector || null,
        sectorKey: item.sectorKey || null,
        public: item.public !== false
      };
    })
    .sort((a, b) =>
      requestedIndex === 'top10'
        ? (b.marketCap ?? -Infinity) - (a.marketCap ?? -Infinity)
        : (b.full?.changePct ?? -Infinity) - (a.full?.changePct ?? -Infinity)
    );
  return {
    ok: true,
    ...ctx.status,
    indexTitle: indexTitle(INDEX_DEFS[requestedIndex], constituentCount),
    constituentCount,
    totalStocks: constituentCount,
    constituentsUpdatedAt,
    constituentsSource: constituentSource,
    constituentsTradeDate: ctx.constituentSync?.tradeDate || null,
    constituentsSyncError: ctx.constituentSync?.error || null,
    indexWeightMeta: {
      weightSource: selection.weightSource || '已保存的撮合权重',
      weightDate: selection.weightDate || null,
      weightedCount: selection.weightedCount ?? constituentCount,
      constituentSource, constituentsUpdatedAt, constituentCount,
      lastCheckedAt: ctx.constituentSync?.lastCheckedAt || null
    },
    stocks,
    aiSectors:
      requestedIndex === 'ai'
        ? Object.fromEntries(
            ['pre', 'regular', 'post', 'overnight', 'full'].map((period) => [
              period,
              buildAiSectorOverview(period)
            ])
          )
        : null
  };
}

let activeHeavyRequests = 0;
const MAX_HEAVY_REQUESTS = 6;

const STOCK_KLINE_TIMEOUT_MS = 6000;
const STOCK_KLINE_PERIODS = { US: ['overnight', 'pre', 'regular', 'post'], HK: ['regular'] };
const klineInFlight = new Map();

function stockKlineWindow({ market, session, now }, period) {
  if (market === 'HK') {
    const window = hongKongSessionBounds(period, now);
    return session === 'regular' || window.end <= now
      ? window : hongKongSessionBounds(period, now - 86400000);
  }
  const ref = period === session || period === 'full'
    ? now : mostRecentCompletedIndexPeriodReference(period, now);
  return marketSessionBounds(period, market, ref);
}

function normalizeStockKline(context, period, rows, bounds = stockKlineWindow(context, period)) {
  const { stock, market } = context;
  // 各段已经单独校验。全天快照可能只有盘前高低价，不能用它裁掉夜盘。
  const authoritativeRange = period === 'full' ? null : stock?.[period];
  const rangeHigh = num(authoritativeRange?.high);
  const rangeLow = num(authoritativeRange?.low);
  if (rows.length && rangeHigh && rangeLow && rangeHigh >= rangeLow) {
    const tolerance = Math.max(0.01, (rangeHigh - rangeLow) * 0.03);
    const rangedRows = rows.filter((row) => {
      const close = num(row.close);
      return !Number.isFinite(close) || (close >= rangeLow - tolerance && close <= rangeHigh + tolerance);
    });
    if (rangedRows.length) rows = rangedRows;
  }
  const normalizedByTs = new Map();
  for (const row of rows) {
    if (!Number.isFinite(row?.close)) continue;
    const ts = Number.isFinite(row.ts)
      ? row.ts
      : parseMarketTimestamp(row.time, market);
    if (!Number.isFinite(ts)) continue;
    normalizedByTs.set(ts, { ...row, ts });
  }
  const normalizedRows = [...normalizedByTs.values()].sort((a, b) => a.ts - b.ts);
  return {
    rows: normalizedRows.filter(row => row.ts >= bounds.start && row.ts <= bounds.end),
    bounds
  };
}

function hasStockKlineCoverage({ market, session, now }, period, result) {
  const first = result?.rows[0];
  if (!first) return false;
  // 04:00 是两段的公共边界，孤立的边界点不能证明有夜盘。
  if (period === 'overnight') return first.ts < result.bounds.end;
  if (period === 'full' && market === 'US' && session === 'pre') {
    return first.ts >= result.bounds.start && first.ts < marketSessionBounds('pre', market, now).start;
  }
  return true;
}

function stockKlineWindows(context) {
  const { market, now } = context;
  const bounds = stockKlineWindow(context, 'full');
  if (market === 'HK') return [{ period: 'regular', window: bounds }];
  // 用全天窗口对应的交易日中午定位各段，兼容夜盘跨日、休市和提前收盘。
  return STOCK_KLINE_PERIODS[market].map(period => ({
    period, window: marketSessionBounds(period, market, bounds.end - 8 * 3600000)
  })).filter(({ window }) => window.start <= now);
}

function localStockKline(context, period, segment) {
  const { stock, market, symbol } = context;
  if (period === 'full') {
    // 超时也只合并本交易日已开始的分段，避免前一日盘后 20:00 被当作夜盘。
    const rows = stockKlineWindows(context).flatMap(({ period: p, window }) => {
      const cached = klineCache.get(`${symbol}:${p}`);
      if (cached?.bounds.end === window.end && hasStockKlineCoverage(context, p, cached)) {
        return cached.rows;
      }
      return localStockKline(context, p, window)?.rows || [];
    });
    const result = normalizeStockKline(context, period, rows);
    return hasStockKlineCoverage(context, period, result)
      ? { ...result, stale: true, partial: true } : null;
  }
  // 换日后，上一晚的分钟线可能已移入 minuteHistory。
  const window = segment || stockKlineWindow(context, period);
  const points = collectStockMinutePoints(stock, period, window.start, window.end)
    .filter(point => point.timestamp >= window.start && point.timestamp <= window.end);
  const rows = points.map(point => ({
    time: point.time || formatMarketTimestamp(point.timestamp, market),
    ts: point.timestamp,
    open: point.price,
    high: point.price,
    low: point.price,
    close: point.price,
    volume: null
  }));
  const result = normalizeStockKline(context, period, rows, window);
  return hasStockKlineCoverage(context, period, result) ? { ...result, stale: true } : null;
}

async function fetchStockKline(context, period, signal, deadline, segment) {
  const { symbol, market, session } = context;
  if (period === 'full') {
    const chunks = await Promise.all(stockKlineWindows(context).map(({ period: p, window }) =>
      readStockKline(context, p, signal, window)
    ));
    const result = normalizeStockKline(context, period, chunks.flatMap(part => part?.rows || []));
    if (chunks.some(part => part === null || part?.stale)) result.partial = true;
    if (chunks.some(part => part?.stale)) result.stale = true;
    return result;
  }

  let rows = [];
  // 独立盘中请求优先走新浪，全天的各段沿用富途数据源。
  if (!segment && period === 'regular' && market === 'US') {
    // 给富途留出剩余预算。整体任务取消时也立即中止新浪请求。
    const sina = new AbortController();
    const abort = () => sina.abort();
    const timer = setTimeout(abort, 2000);
    signal.addEventListener('abort', abort, { once: true });
    try {
      rows = await fetchSinaMinute(symbol, sina.signal).catch(() => []);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
    const lastDate = rows.at(-1)?.time?.slice(0, 10);
    if (lastDate) rows = rows.filter(row => String(row.time).startsWith(lastDate));
  }
  if (!rows.length && !signal.aborted) {
    context.openDReady ??= indexFeeds.openDReady();
    if ((await context.openDReady) && !signal.aborted) {
      rows = await fetchFutuKline(
        symbol, period, period === session, deadline - Date.now(), futuKlinePool, signal
      );
    }
  }
  return rows?.length ? normalizeStockKline(context, period, rows, segment) : null;
}

function saveStockMinutes(stock, period, rows) {
  const basePrice = num(stock.prevClose);
  stock.minutes ??= { pre: [], regular: [], post: [], overnight: [] };
  stock.minutes[period] = compactMinuteSeries(
    rows.map(row => ({
      timestamp: row.ts,
      price: row.close,
      changePct: pct(basePrice, row.close)
    })),
    period
  );
  persistMinuteSnapshots();
}

function startStockKline(context, period, key, segment) {
  const controller = new AbortController();
  const { signal } = controller;
  const flight = { controller, waiters: 0 };
  const deadline = Date.now() + STOCK_KLINE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), STOCK_KLINE_TIMEOUT_MS);
  const cancelled = new Promise(resolve => signal.addEventListener('abort', () => resolve(null)));
  if (!segment) activeHeavyRequests++;
  klineInFlight.set(key, flight);
  flight.promise = Promise.race([
    fetchStockKline(context, period, signal, deadline, segment),
    cancelled
  ]).then(result => {
    if (signal.aborted || !hasStockKlineCoverage(context, period, result)) return null;
    if (!result.partial && !result.stale && (!segment || result.bounds.end === segment.end)) {
      rememberBoundedCache(klineCache, key, {
        ...result, timestamp: Date.now(), session: context.session
      }, 240);
      if (!segment && period !== 'full' && context.stock) {
        saveStockMinutes(context.stock, period, result.rows);
      }
    }
    return result;
  }).catch(() => null).finally(() => {
    clearTimeout(timer);
    klineInFlight.delete(key);
    if (!segment) activeHeavyRequests--;
  });
  return flight;
}

async function readStockKline(context, period, client, segment) {
  const { symbol, session, now } = context;
  const key = `${symbol}:${period}`;
  const cached = klineCache.get(key);
  const live = period === session || (period === 'full' && session !== 'closed');
  const window = segment || stockKlineWindow(context, period);
  const usable = cached?.bounds?.end === window.end && hasStockKlineCoverage(context, period, cached);
  // 收盘前的最后一次缓存可能缺最后几根线，跨时段后先刷新再用长 TTL。
  const transitioned = cached && cached.session !== session &&
    (period === 'full' || cached.session === period);
  if (usable && !transitioned && now - cached.timestamp < (live ? 12000 : 300000)) {
    return { rows: cached.rows, bounds: cached.bounds };
  }
  const stale = usable && { rows: cached.rows, bounds: cached.bounds, stale: true };
  let flight = klineInFlight.get(key);
  if (!flight) {
    if (!segment && activeHeavyRequests >= MAX_HEAVY_REQUESTS) {
      return stale || localStockKline(context, period);
    }
    flight = startStockKline(context, period, key, segment);
  }
  // 短等同一笔刷新。超时后它仍受原有六秒截止时间约束，下一次轮询可命中新值。
  if (stale && !segment) {
    flight.background = true;
    let timer;
    try {
      const result = await Promise.race([
        flight.promise,
        new Promise(resolve => { timer = setTimeout(resolve, 1250); })
      ]);
      return result?.bounds.end === window.end && !result.stale && !result.partial ? result : stale;
    } finally {
      clearTimeout(timer);
    }
  }
  flight.waiters++;
  const leave = () => {
    if (--flight.waiters === 0 && !flight.background) flight.controller.abort();
  };
  client.addEventListener('abort', leave, { once: true });
  try {
    const result = await flight.promise;
    // 提前收盘日前一晚仍可能从 20:00 开始，按结束点匹配分段所属交易日。
    if (result?.bounds.end === window.end) return result;
    return stale || localStockKline(context, period, segment);
  } finally {
    client.removeEventListener('abort', leave);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const heavyRequest = url.pathname === '/api/index-kline';
  if (heavyRequest && activeHeavyRequests >= MAX_HEAVY_REQUESTS) {
    sendJson(res, { ok: false, error: '行情服务繁忙，请稍后重试' }, 503);
    return;
  }
  if (heavyRequest) activeHeavyRequests++;
  try {
    await handleRequest(req, res, url);
  } catch (err) {
    console.error('请求处理失败。', err.message);
    if (!res.destroyed && !res.headersSent) sendJson(res, { ok: false, error: '请求处理失败' }, 500);
  } finally {
    if (heavyRequest) activeHeavyRequests--;
  }
});

async function handleRequest(req, res, url) {
  const index = url.searchParams.get('index');
  const requestedIndex = INDEX_KEYS.includes(index) ? index : 'sox';
  if (url.pathname === '/api/data') {
    sendJson(res, dataPayload(requestedIndex));
    return;
  }
  if (url.pathname === '/api/kline') {
    const symbol = String(url.searchParams.get('symbol') || '').toUpperCase();
    const period = String(url.searchParams.get('period') || 'regular');
    const validPeriods = new Set(['pre', 'regular', 'post', 'overnight', 'full']);
    const allowedSymbols = new Set(
      INDEX_KEYS.flatMap((key) =>
        contexts[key].constituents
          .filter((item) => item.public !== false)
          .map((item) => item.symbol)
      )
    );
    if (!allowedSymbols.has(symbol) || !validPeriods.has(period)) {
      sendJson(res, { ok: false, error: '不支持的股票代码' }, 400);
      return;
    }
    try {
      const now = Date.now();
      const currentSession = getSession(getEtParts(new Date(now)));
      const sourceMarket = marketForSymbol(symbol);
      const marketCurrentSession =
        sourceMarket === 'HK'
          ? isHongKongMarketOpen(now)
            ? 'regular'
            : 'closed'
          : currentSession;
      if (sourceMarket === 'HK' && !['regular', 'full'].includes(period)) {
        sendJson(res, {
          ok: true,
          symbol,
          market: sourceMarket,
          timezone: 'Asia/Hong_Kong',
          rows: [],
          bounds: marketSessionBounds('regular', sourceMarket),
          source: '港股交易时段',
          warning: '港股没有美股盘前、盘后或夜盘，请查看盘中或全天'
        });
        return;
      }
      const sourceContext =
        Object.values(contexts).find((item) =>
          item.constituents.some((constituent) => constituent.symbol === symbol)
        ) || contexts[requestedIndex];
      const client = new AbortController();
      res.once('close', () => client.abort());
      const result = await readStockKline({
        symbol, market: sourceMarket, now, session: marketCurrentSession,
        stock: sourceContext.store[symbol]
      }, period, client.signal);
      if (client.signal.aborted) return;
      if (!result) {
        sendJson(res, { ok: false, error: '分时数据暂不可用，请稍后重试' }, 503);
        return;
      }
      sendJson(res, {
        ok: true,
        symbol,
        market: sourceMarket,
        timezone: sourceMarket === 'HK' ? 'Asia/Hong_Kong' : 'America/New_York',
        ...result
      });
    } catch (err) {
      sendJson(res, { ok: false, error: err.message }, 500);
    }
    return;
  }
  if (url.pathname === '/api/meta') {
    const symbol = String(url.searchParams.get('symbol') || '').toUpperCase();
    const allowedSymbols = new Set(
      INDEX_KEYS.flatMap((key) =>
        contexts[key].constituents
          .filter((item) => item.public !== false)
          .map((item) => item.symbol)
      )
    );
    if (!allowedSymbols.has(symbol)) {
      sendJson(res, { ok: false, error: '不支持的股票代码' }, 400);
      return;
    }
    try {
      const meta = await historyForRequest(symbol);
      const range = validHistoryRange(round(meta?.high, 3), round(meta?.low, 3));
      sendJson(res, {
        ok: true,
        symbol,
        high: range?.high ?? null,
        low: range?.low ?? null,
        source: meta?.source ?? null,
        coverageStart: meta?.coverageStart ?? null,
        coverageEnd: meta?.coverageEnd ?? null,
        updatedAt: meta?.updatedAt ?? null
      });
    } catch (err) {
      sendJson(res, { ok: false, error: err.message }, 500);
    }
    return;
  }
  if (url.pathname === '/api/quote') {
    const indexKey = String(url.searchParams.get('index') || 'sox');
    const symbol = String(url.searchParams.get('symbol') || '').toUpperCase();
    const quoteContext = contexts[indexKey];
    if (
      !quoteContext ||
      !quoteContext.constituents.some(
        (item) => item.symbol === symbol && item.public !== false
      )
    ) {
      sendJson(res, { ok: false, error: '不支持的股票代码' }, 400);
      return;
    }
    const raw = quoteContext.store[symbol] || { symbol };
    const item = quoteContext.constituents.find(member => member.symbol === symbol);
    sendJson(res, {
      ok: true,
      ...quoteContext.status,
      stock: {
        symbol,
        name: item.name || symbol,
        category: item.category || raw.category || CATEGORY_BY_SYMBOL[symbol] || '其他',
        prevClose: round(raw.prevClose, 3),
        marketCap: round(raw.marketCap, 0),
        marketCapCurrency:
          raw.marketCapCurrency || (marketForSymbol(symbol) === 'HK' ? 'HKD' : 'USD'),
        market: raw.market || marketForSymbol(symbol),
        regular: raw.regular || sessionValue(),
        pre: raw.pre || sessionValue(),
        ...extendedSessionFields(raw, quoteContext.status),
        tradeDate: raw.tradeDate || null
      }
    });
    return;
  }
  if (url.pathname === '/api/index-repair') {
    const indexKey = String(url.searchParams.get('index') || 'sox');
    const period = String(url.searchParams.get('period') || 'regular');
    const validPeriods = new Set(['pre', 'regular', 'post', 'overnight', 'full']);
    if (!INDEX_DEFS[indexKey] || indexKey === 'top10' || !validPeriods.has(period)) {
      sendJson(res, { ok: false, error: '不支持的指数或时段' }, 400);
      return;
    }
    if (indexKey === 'ai') {
      for (const key of [...multiDayPayloadCache.keys()]) {
        if (key.startsWith('ai:')) multiDayPayloadCache.delete(key);
      }
      for (const key of [...multiDayUpgradeInFlight.keys()]) {
        if (key.startsWith('ai:')) multiDayUpgradeInFlight.delete(key);
      }
      for (const key of [...canonicalMultiDayInFlight.keys()]) {
        if (key.startsWith('ai:')) canonicalMultiDayInFlight.delete(key);
      }
      indexCacheGeneration.set('ai', (indexCacheGeneration.get('ai') || 0) + 1);
      aiHistoryCache.clear();
      aiHistoryInFlight.clear();
      sendJson(res, {
        ok: true,
        index: indexKey,
        period,
        repaired: false,
        before: { healthy: true, issues: [], pointCount: 0 },
        after: { healthy: true, issues: [], pointCount: 0 },
        summary: 'AI主线已按最新成分股重新计算',
        source: 'AI成分股等权合成'
      });
      return;
    }
    const trading = isIndexPeriodTrading(period, Date.now());
    try {
      const result = await repairIndexSeries(indexKey, period);
      sendJson(res, { ok: true, index: indexKey, period, ...result, trading });
    } catch (err) {
      sendJson(res, { ok: false, error: err.message }, 500);
    }
    return;
  }
  if (url.pathname === '/api/index-kline') {
    const indexKey = String(url.searchParams.get('index') || 'sox');
    const period = String(url.searchParams.get('period') || 'regular');
    const days = Math.min(
      10,
      Math.max(1, Math.floor(Number(url.searchParams.get('days') || 1) || 1))
    );
    const fastMode = url.searchParams.get('fast') === '1';
    const validPeriods = new Set(['pre', 'regular', 'post', 'overnight', 'full']);
    if (!INDEX_DEFS[indexKey] || !validPeriods.has(period)) {
      sendJson(res, { ok: false, error: '不支持的指数或时段' }, 400);
      return;
    }
    if (days > 1) {
      const emptyPayload = {
        ok: true,
        index: indexKey,
        period,
        days,
        multiDay: true,
        rows: [],
        bounds: null,
        source: '指数分时',
        warning: null,
        partial: true
      };
      try {
        // 同一条规范曲线再按天数切片。不能先回东方财富分时：全天会停在 16:00，
        // 而且每个天数各自缓存，10 日可能用上缺失昨收时的 1000 基准。
        const canonical = await getCanonicalMultiDayPayload(indexKey, period, {
          wait: false,
          boundMs: canonicalForegroundWaitMs(fastMode)
        });
        if (canonical?.rows?.length) {
          sendJson(res, projectMultiDayPayload(canonical, days));
          return;
        }
        // 冷启动时空结果不落缓存，避免第一次空响应把后续重试也钉死。
        sendJson(res, emptyPayload);
      } catch (err) {
        console.error(`${indexKey.toUpperCase()} ${days}日曲线读取失败。`, err.message);
        const cached = lookupCanonicalMultiDayEntry(indexKey, period);
        if (cached?.entry?.payload?.rows?.length) {
          sendJson(res, { ...projectMultiDayPayload(cached.entry.payload, days), stale: true });
          return;
        }
        sendJson(res, emptyPayload);
      }
      return;
    }
    if (indexKey === 'ai') {
      const backfillPeriod = period === 'full' ? 'regular' : period;
      if (['pre', 'regular', 'post', 'overnight'].includes(backfillPeriod)) {
        await Promise.race([
          hydrateAiMinuteSeries(backfillPeriod),
          new Promise((resolve) => setTimeout(resolve, 7000))
        ]);
      }
      sendJson(res, buildAiIndexPayload(period));
      return;
    }
    const requestNow = Date.now();
    const requestEt = getEtParts(new Date(requestNow));
    const periodTrading = indexSessionIsLive(period, requestNow);
    // 周末或假日的钟点即使落在盘前/盘中/盘后/夜盘，也重放最近交易日的真实走势，不铺横线。
    const completedPeriodView = !periodTrading;
    const effectiveReferenceTs = completedPeriodView
      ? mostRecentCompletedIndexPeriodReference(period, requestNow)
      : requestNow;
    const cachedYearRange = getCachedIndexYearRange(indexKey);
    const replayBounds = sessionBounds(period, effectiveReferenceTs);
    const replayDate = etDateString(replayBounds.end - 60000);
    const canonical = INDEX_MARKET_SECIDS[indexKey] && period !== 'regular' &&
      replayBounds.end <= requestNow
      ? await getCanonicalMultiDayPayload(indexKey, period, {
          wait: false,
          boundMs: canonicalForegroundWaitMs(fastMode)
        }).catch(() => null)
      : null;
    const replayRows = canonical?.rows?.filter(row => row.dayKey === replayDate) || [];
    if (INDEX_MARKET_SECIDS[indexKey] && !canonical && (!fastMode || period !== 'regular')) {
      officialIndexCloses(indexKey).catch(console.error);
    }
    const yearRangePromise = fastMode
      ? Promise.resolve(cachedYearRange)
      : fetchIndexYearRange(indexKey).catch(() => null);
    const realIndex = Boolean(INDEX_MARKET_SECIDS[indexKey]);
    const regularView = realIndex && (period === 'regular' || period === 'full');
    const cachedQuote = cachedIndexQuote(indexKey);
    if (fastMode && realIndex && !replayRows.length) {
      if (regularView && replayDate === latestRegularDate(requestNow) &&
          !freshIndexTrend(indexTrendCache.get(indexKey), requestNow)) {
        refreshIndexFeed(indexKey, 'trend').catch(() => {});
      }
      if (periodTrading && !freshIndexQuote(cachedQuote, requestNow)) {
        refreshIndexFeed(indexKey, 'quote').catch(() => {});
      }
    }
    let quoteError;
    const quotePromise = fastMode || !realIndex
      ? Promise.resolve(cachedQuote)
      : refreshIndexFeed(indexKey, 'quote').catch(err => {
          quoteError = err;
          return cachedQuote;
        });
    try {
      const currentSession = getSession(requestEt);
      const viewingHistorical =
        completedPeriodView || effectiveReferenceTs !== requestNow;
      let trend = null;
      let trendMeta = null;
      let overviewQuote = null;
      let trendError = null;
      try {
        trend = (fastMode || replayRows.length)
          ? indexTrendCache.get(indexKey) || null
          : await refreshIndexFeed(indexKey, 'trend');
        trendMeta = trend;
      } catch (err) {
        trendError = err;
      }
      if (fastMode && !trend?.rows?.length) trend = null;
      if (trend) {
        const trendRows = Array.isArray(trend.rows) ? trend.rows : [];
        const latestTrendTs = trendRows.reduce((latest, row) => {
          const timestamp = Number.isFinite(row.ts) ? row.ts : parseEtTimestamp(row.time);
          return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
        }, -Infinity);
        const referenceTs =
          viewingHistorical
            ? effectiveReferenceTs
            : period === 'full' || period === currentSession
              ? requestNow
            : Number.isFinite(latestTrendTs)
              ? latestTrendTs
              : requestNow;
        const expectedBounds = sessionBounds(period, referenceTs);
        const hasCurrentRows = trendRows.some((row) => {
          const timestamp = Number.isFinite(row.ts) ? row.ts : parseEtTimestamp(row.time);
          return (
            Number.isFinite(timestamp) &&
            timestamp >= expectedBounds.start &&
            timestamp <= expectedBounds.end
          );
        });
        if (!hasCurrentRows || (!regularView && trendRows.length < 2)) {
          trend = null;
          trendError =
            trendError ||
            new Error(
              trendRows.length < 2
                ? '指数分时数据尚未形成有效曲线'
                : '指数分时不在当前时段内'
            );
        }
      }
      if (!viewingHistorical && regularView && trend?.source === '东方财富指数行情') {
        loadIndexPreviousCloseCache();
        if (String(indexPreviousCloseCache.get(indexKey)?.source || '').includes('Nasdaq')) {
          trend = null;
        }
      }
      const quoteResult = await quotePromise;
      overviewQuote = validIndexQuote(indexKey, quoteResult) ? quoteResult : null;
      loadIndexPreviousCloseCache();
      const cachedPrevious = indexPreviousCloseCache.get(indexKey);
      const priorDate = previousIndexDate(replayDate);
      const sameDayTrend = trendMeta?.rows?.length && etDateString(trendMeta.rows.at(-1).ts) === replayDate;
      const trendBase = sameDayTrend ? trendMeta.previousRegularClose ?? trendMeta.preClose : null;
      const quoteDate = overviewQuote && etDateString(overviewQuote.ts);
      const regularQuote = quoteDate === replayDate ? overviewQuote : null;
      const references = trendCloses(indexKey, trendMeta, overviewQuote);
      let preClose = dailyIndexCache.get(indexKey)?.closes?.[priorDate] ??
        trendBase ?? references[priorDate] ?? regularQuote?.prevClose ??
        (cachedPrevious?.date && cachedPrevious.date !== priorDate ? null : cachedPrevious?.price) ??
        (quoteDate === priorDate ? overviewQuote.price : overviewQuote?.prevClose);
      if (quoteError && !trend && !overviewQuote && !replayRows.length && !preClose) {
        throw new Error(`指数分时暂不可用：${trendError?.message || '主数据源失败'}；${quoteError.message}`);
      }
      const yearRange =
        cachedYearRange ||
        (await Promise.race([
          yearRangePromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 1500))
        ]));
      const shouldHydrateHistorical =
        !replayRows.length && viewingHistorical &&
        (period === 'pre' || period === 'post' || period === 'overnight');
      const needsHistoricalHydration =
        shouldHydrateHistorical && !fastMode;
      const needsLiveHydration =
        !replayRows.length && !viewingHistorical &&
        !fastMode &&
        (!trend || period !== 'regular');
      if (needsHistoricalHydration || needsLiveHydration) {
        await hydrateIndexMinuteSeries(
          indexKey,
          period === 'full' ? currentSession : period,
          shouldHydrateHistorical ? 16 : 8
        );
      } else if (shouldHydrateHistorical && fastMode) {
        hydrateIndexMinuteSeries(
          indexKey,
          period === 'full' ? currentSession : period,
          16
        ).catch((err) => {
          console.error(
            `${indexKey.toUpperCase()} ${period} 后台分钟回填失败。`,
            err.message
          );
        });
      }
      let historicalRegularFallback = null;
      if (viewingHistorical && period === 'regular' && !trend) {
        const fallbackTask = getHistoricalIndexFallbackPayload(
          indexKey,
          'regular',
          1
        );
        if (fastMode) {
          fallbackTask.catch((err) => {
            console.error(
              `${indexKey.toUpperCase()} 历史盘中后台回填失败。`,
              err.message
            );
          });
        } else {
          try {
            historicalRegularFallback = await fallbackTask;
          } catch (err) {
            console.error(
              `${indexKey.toUpperCase()} 历史盘中缓存读取失败。`,
              err.message
            );
          }
        }
      }
      const regularSourceRows =
        historicalRegularFallback?.rows?.length
          ? historicalRegularFallback.rows
          : trend
            ? trend.rows
            : [];
      const latestDataTs = regularSourceRows[regularSourceRows.length - 1]?.ts;
      const referenceTs =
        viewingHistorical
          ? effectiveReferenceTs
          : period === 'full' ||
              period === currentSession ||
              isUsMarketTradingDay(requestEt)
            ? requestNow
          : Number.isFinite(latestDataTs)
            ? latestDataTs
            : requestNow;
      const bounds = sessionBounds(period, referenceTs);
      // full 的各子时段窗口必须取自 full 窗口本身；referenceTs 的钟点在盘后结束之后时，
      // 夜盘窗口会落到下一晚（周五/周末是空档），丢掉整段前一晚夜盘。
      const sessionRef = period === 'full' ? bounds.end - 60000 : referenceTs;
      const sessionsToFill =
        period === 'full'
          ? ['overnight', 'pre', 'post']
          : viewingHistorical && period !== 'regular'
            ? [period]
            : [];
      const missingSessions = sessionsToFill.filter(
        (sessionPeriod) =>
          !periodHasWalkedMinutes(
            indexKey,
            sessionPeriod,
            period === 'full' ? sessionBounds(sessionPeriod, sessionRef) : bounds
          )
      );
      if (!replayRows.length && missingSessions.length) {
        const hydration = isOpenDListening().then(ready => ready && Promise.all(
          missingSessions.map(sessionPeriod =>
            hydrateIndexMinuteSeries(indexKey, sessionPeriod, fastMode ? 4 : 6, sessionRef)
              .catch(() => {}))
        ));
        if (fastMode) hydration.catch(() => {});
        else await Promise.race([hydration, new Promise(resolve => setTimeout(resolve, 9000))]);
      }
      let rows = [];
      let source = '成分股真实分钟走势加权合成';
      let estimatedMode = true;
      let estimatedCoverage = null;
      const stats = {};
      const minutePath = { preserveMinutePath: true, trend: trendMeta, quote: overviewQuote, stats };
      if (period === 'regular') {
        const regular = mergeIndexSeries([regularSourceRows], bounds);
        if (regular.length) {
          rows = regular;
          source = historicalRegularFallback?.source || trend?.source || '指数分时';
          estimatedMode = Boolean(historicalRegularFallback?.estimated);
          estimatedCoverage = historicalRegularFallback?.estimatedCoverage ?? null;
        } else {
          let synthetic = buildSyntheticIndexSeries(indexKey, period, preClose, false, null,
            bounds, minutePath);
          if (synthetic.length < 2) {
            synthetic = buildSyntheticIndexSeries(indexKey, period, preClose, false, null,
              bounds, { stats });
          }
          rows = mergeIndexSeries([synthetic], bounds);
          preClose = rows.at(-1)?.sessionBase ?? preClose;
        }
      } else {
        if (replayRows.length) {
          rows = replayRows;
          source = '富途成分股历史合成';
          estimatedCoverage = canonical.estimatedCoverageByDate?.[replayDate] ?? canonical.estimatedCoverage;
        } else {
          rows = buildSyntheticIndexSeries(indexKey, period, preClose, false, null, bounds, minutePath);
        }
        preClose = rows.at(-1)?.sessionBase ?? preClose;
      }
      if (!rows.length && viewingHistorical && period === 'regular') {
        const fallbackTask = getHistoricalIndexFallbackPayload(indexKey, period, 1);
        if (fastMode) {
          fallbackTask.catch((err) => {
            console.error(
              `${indexKey.toUpperCase()} ${period} 历史分钟后台兜底失败。`,
              err.message
            );
          });
        } else {
          try {
            const fallbackPayload = await fallbackTask;
            if (fallbackPayload?.ok && fallbackPayload.rows?.length) {
              rows = fallbackPayload.rows;
              source = `${fallbackPayload.source} · 历史分钟兜底`;
              estimatedMode = true;
              estimatedCoverage = fallbackPayload.estimatedCoverage || 0;
            }
          } catch (err) {
            console.error(
              `${indexKey.toUpperCase()} ${period} 历史分钟兜底失败。`,
              err.message
            );
          }
        }
      }
      let appliedQuote = null;
      if (regularView) {
        const window = subSessionBounds(bounds, 'regular');
        const closes = dailyIndexCache.get(indexKey)?.closes;
        preClose = closes?.[priorDate] ?? rows.at(-1)?.sessionBase ?? preClose;
        const live = requestNow >= window.start && requestNow < window.end;
        const target = { start: window.start, end: Math.min(requestNow, window.end) };
        const official = period === 'full' ? mergeIndexSeries([regularSourceRows], target) : [];
        const synthetic = period === 'full' ? !official.length : estimatedMode;
        let regular = cleanRegularMinutes(indexKey, official.length ? official :
          mergeIndexSeries([rows], target), preClose, closes?.[replayDate], synthetic);
        const trustedTrend = !synthetic && trend?.source !== '东方财富指数行情';
        if (live && regularQuote && (synthetic || regularQuote.ts >= (regular.at(-1)?.ts ?? 0)) &&
            (!trustedTrend || regularQuote.source === FUTU_INDEX_QUOTE)) {
          appliedQuote = regularQuote;
          regular = applyRegularQuote(regular, appliedQuote, synthetic);
        }
        alignRegularClose(indexKey, replayDate, regular.at(-1));
        if (period === 'regular') {
          rows = regular;
        } else if (official.length || appliedQuote) {
          // Retain overnight, pre-market and the first post-market bucket.
          const extended = rows.filter(row => row.ts < window.start || row.ts >= window.end);
          rows = mergeIndexSeries([regular, extended], bounds);
          if (official.length) {
            source = extended.length ? trend.source + ' + 成分股合成' : trend.source;
            estimatedMode = extended.length > 0;
          }
        }
        if (appliedQuote && synthetic) {
          estimatedMode = rows.length > 1;
          source = estimatedMode ? appliedQuote.source + ' · ' + source : appliedQuote.source;
        }
      }
      const realPointCount = rows.filter(
        (row) => row && !row.syntheticBaseline && Number.isFinite(row.close)
      ).length;
      const hydrationStillRunning = ['overnight', 'pre', 'regular', 'post'].some(
        (sessionPeriod) =>
          (period === 'full' || sessionPeriod === period) &&
          indexMinuteHydration.has(`${indexKey}:${sessionPeriod}`)
      );
      const partialSeries =
        seriesStartsLate(rows, bounds) ||
        (viewingHistorical && hydrationStillRunning && realPointCount < 2);
      const last = rows[rows.length - 1];
      const closes = { ...references, ...dailyIndexCache.get(indexKey)?.closes };
      // 报价必须跟随当前所选时段的走势末点，否则夜盘/盘后会被常规盘快照价覆盖。
      const quote = !last && estimatedMode && !viewingHistorical
        ? estimatePeriodPrice(indexKey, period, preClose, replayDate, stats,
            (period === 'post' || (period === 'full' && currentSession === 'post')) && closes[replayDate]) : null;
      const price = last?.close ?? quote ?? overviewQuote?.price ?? preClose;
      const changeValue =
        Number.isFinite(price) && Number.isFinite(preClose) ? price - preClose : null;
      const changePct =
        Number.isFinite(changeValue) && preClose
          ? (changeValue / preClose) * 100
          : null;
      const firstRow = rows.find(
        (row) => Number.isFinite(row.open) && Number.isFinite(row.close)
      );
      const officialTrend = trend?.source === 'Nasdaq 官方指数分时';
      const averagePrice =
        (!officialTrend && !estimatedMode && !viewingHistorical
          ? overviewQuote?.averagePrice
          : null) ??
        (rows.length
          ? rows.reduce((sum, row) => sum + row.close, 0) / rows.length
          : null);
      let advances = 0;
      let declines = 0;
      let unchanged = 0;
      const stockContext = contexts[indexKey];
      for (const item of stockContext?.constituents || []) {
        const stockChange = constituentChange(stockContext, item.symbol, period) ??
          (period === 'pre' || (period === 'full' && !periodTrading)
            ? num(stockContext.store[item.symbol]?.regular?.changePct) : null);
        if (!Number.isFinite(stockChange)) continue;
        if (stockChange > 0) advances += 1;
        else if (stockChange < 0) declines += 1;
        else unchanged += 1;
      }
      const chartMaximum = rows.length
        ? Math.max(...rows.map(row => Math.max(row.high ?? row.close, row.close)))
        : null;
      const chartMinimum = rows.length
        ? Math.min(...rows.map(row => Math.min(row.low ?? row.close, row.close)))
        : null;
      const rangeHigh = appliedQuote?.highPrice != null
        ? Math.max(appliedQuote.highPrice, chartMaximum) : chartMaximum;
      const rangeLow = appliedQuote?.lowPrice != null
        ? Math.min(appliedQuote.lowPrice, chartMinimum) : chartMinimum;
      const amplitude = preClose && Number.isFinite(rangeHigh) && Number.isFinite(rangeLow)
        ? ((rangeHigh - rangeLow) / preClose) * 100 : null;
      const responseSource = viewingHistorical
        ? `${source} · 最近交易日`
        : source;
      sendJson(res, {
        ok: true,
        index: indexKey,
        period,
        rows,
        bounds,
        preClose,
        previousRegularClose: preClose,
        regularClose: period === 'full' ? fullDayClose(rows, replayDate, closes) : null,
        regularPreClose: period === 'full' ? closes[previousIndexDate(replayDate)] ?? preClose : null,
        openPrice:
          (!officialTrend && !estimatedMode && !viewingHistorical
            ? overviewQuote?.openPrice
            : null) ??
          firstRow?.open ??
          null,
        averagePrice,
        rangeHigh,
        rangeLow,
        amplitude,
        advances,
        declines,
        unchanged,
        flat: unchanged,
        constituentCount: stockContext?.constituents?.length ?? null,
        week52High: positivePrice(yearRange?.high),
        week52Low: positivePrice(yearRange?.low),
        yearHigh: yearRange?.high ?? null,
        yearLow: yearRange?.low ?? null,
        yearRangeSource: yearRange?.source ?? null,
        yearRangeUpdatedAt: yearRange?.updatedAt ?? null,
        price,
        changePct,
        changeValue,
        source: responseSource,
        estimated: estimatedMode,
        estimatedCoverage: estimatedMode ? estimatedCoverage ?? stats.coverage ?? 0 : null,
        tradingDay: periodTrading,
        stale: Boolean(trend?.stale || overviewQuote?.stale || canonical?.stale),
        partial: partialSeries,
        warning: viewingHistorical
          ? '当前休市，展示最近交易日历史走势'
          : trend?.refreshError || null
      });
    } catch (err) {
      console.error(
        `${indexKey.toUpperCase()} ${period} 指数分时读取失败。`,
        err.message
      );
      sendJson(res, { ok: false, error: err.message }, 503);
    }
    return;
  }
  if (url.pathname === '/api/refresh') {
    try {
      await refreshData(requestedIndex);
      sendJson(res, dataPayload(requestedIndex, true));
    } catch (err) {
      sendJson(res, { ok: false, error: err.message }, 500);
    }
    return;
  }
  serveStatic(req, res);
}

async function start() {
  ensureDirs();
  loadAllTimeMetaCache();
  loadCanonicalMultiDayCache();
  loadDailyCloses();
  loadIndexPreviousCloseCache();
  loadIndexTrendSnapshots();
  for (const key of ['sox', 'ndx']) calibratePreviousCloseFromTrend(key);
  await loadMinuteSnapshots();
  initContexts();
  minutePersistTimestamp = 0;
  persistMinuteSnapshots();
  for (const key of INDEX_KEYS) {
    refreshData(key).catch(err => console.error(`${key} 初始行情刷新失败。`, err.message));
  }
  for (const key of Object.keys(INDEX_MARKET_SECIDS)) officialIndexCloses(key).catch(console.error);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SOX / NDX 看板已启动：http://0.0.0.0:${PORT}`);
    refreshCanonicalMultiDayCaches().catch((err) => {
      console.error('启动后刷新指数多日曲线失败。', err.message);
    });
  });
  setInterval(() => {
    refreshCanonicalMultiDayCaches().catch((err) => {
      console.error('定时刷新指数多日曲线失败。', err.message);
    });
  }, 60000).unref();
  let lastSyncAt = Date.now();
  syncAndRefreshConstituents();
  setInterval(() => {
    const now = Date.now();
    if (!syncDue(lastSyncAt, now)) return;
    lastSyncAt = now;
    syncAndRefreshConstituents();
  }, 60000).unref();
  const lastRefreshAt = new Map();
  setInterval(() => {
    const target = refreshTargetMs(getSession(getEtParts(new Date())));
    const now = Date.now();
    for (const key of INDEX_KEYS) {
      if (now - (lastRefreshAt.get(key) || 0) < target) continue;
      lastRefreshAt.set(key, now);
      refreshData(key).catch((err) => {
        console.error(`${key} 自动刷新失败。`, err.message);
      });
    }
  }, REFRESH_MS);
}

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    persistStoresSync();
    persistMinuteSnapshotsSync();
    persistIndexTrendSnapshotsSync();
    await persistCanonicalMultiDayCache();
    process.exit(0);
  });
}

if (process.env.SOX_SKIP_LISTEN === '1') {
  module.exports = {
    stockPriceRanges,
    validHistoryRange,
    mergeFutu,
    mergeSina,
    buildAiIndexPayload, buildAiPeriodRows, buildAiMultiDayPayload, subSessionBounds,
    multiDayDateKey, multiDayRowInPeriod, snapshotMultiDayHistory, buildCanonicalLocalFallback,
    fetchFutuMeta,
    loadAllTimeMetaCache,
    rememberAllTimeMeta,
    applyHistoryRangeToStores,
    fullDayClose,
    mergeIndexSeries,
    seriesStartsLate,
    rememberSessionSeries,
    readSessionSeries,
    rolloverMinuteSeries,
    collectStockMinutePoints,
    __server: server,
    indexWeightsForDate,
    indexTrendSnapshotPayload,
    loadIndexTrendSnapshots,
    persistIndexTrendSnapshotsSync,
    adoptIndexTrend,
    fetchIndexTrendWindow,
    fetchEastmoneyIndexQuote,
    loadDailyCloses,
    __dailyCache: dailyIndexCache,
    __trendCache: indexTrendCache,
    __indexFeeds: indexFeeds,
    __quoteCache: indexQuoteCache,
    __historyPool: futuHistoryPool,
    restoreDailyBaskets,
    readOfficialWeights,
    buildContext,
    syncDue,
    getFutuQuotesShared,
    __quotePool: futuQuotePool,
    __klinePool: futuKlinePool,
    syncIndexConstituent,
    estimatePeriodPrice,
    calibratedIndexRows,
    snapshotIndexHistory,
    officialIndexCloses,
    buildSyntheticIndexSeries,
    sessionBounds,
    indexSessionIsLive,
    mostRecentCompletedIndexPeriodReference,
    clearIndexCaches,
    mergeMultiDayPreferring,
    buildAiHistoryComposite,
    selectMultiDayRows,
    multiDayHistoryCutoff,
    sliceMultiDayRows,
    projectMultiDayPayload,
    compactMinuteSeries,
    compactMinuteSnapshotEntry,
    pruneMinuteHistory,
    pruneStockMinuteSeries,
    unpackMinuteSeries,
    packMinuteSeries,
    historyMapHasRows,
    compactHistoryRows,
    loadMinuteSnapshots,
    readMinuteSnapshotStreaming,
    getCanonicalMultiDayPayload,
    loadCanonicalMultiDayCache,
    persistCanonicalMultiDayCache, persistMinuteSnapshotsSync,
    readStockKline, stockKlineWindow, fetchIndexQuoteFallback,
    __activeHeavyRequests: () => activeHeavyRequests,
    refreshCanonicalMultiDayCaches,
    lookupCanonicalMultiDayEntry,
    canonicalForegroundWaitMs,
    canonicalMultiDayTtl,
    getIndexHistoryMap,
    getAiHistoryMap,
    initContexts,
    __previousCloseCache: indexPreviousCloseCache,
    __multiDayCache: multiDayPayloadCache,
    __historyCache: indexHistoryCache,
    __aiHistoryCache: aiHistoryCache,
    __klineCache: klineCache,
    __setContexts(value) {
      futuQuoteCache = {};
      contexts = value;
    },
    __resetMinuteSnapshotState() {
      minuteSnapshotLoaded = false;
      minuteSnapshot = { indexes: {} };
    },
    __resetCanonicalMultiDayState() {
      canonicalMultiDayLoaded = false;
      canonicalMultiDayInFlight.clear();
    },
    __canonicalInFlight: canonicalMultiDayInFlight,
    __sessionCache: indexSessionSeriesCache,
    __allTimeCache: allTimeCache,
    __resetAllTimeMetaState() {
      allTimeCache.clear();
      allTimeCacheLoaded = false;
      allTimeMetaMisses.clear();
      allTimeMetaInFlight.clear();
    }
  };
} else {
  start();
}
