(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function formatPct(value) {
    if (!Number.isFinite(value)) return '--';
    return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
  }

  function formatPrice(value) {
    return Number.isFinite(value) ? value.toFixed(2) : '--';
  }

  function boardLine(key, board, period) {
    const quote = board?.displayQuote || {};
    const data = board?.data || {};
    const session = period || 'full';
    const stockChange = (stock) => {
      if (typeof require === 'function') {
        try {
          return require('./stock-quote').displayStockQuote(stock, session).changePct;
        } catch {
          // Renderer falls through to the shared browser helper.
        }
      }
      if (typeof ZPW !== 'undefined' && typeof ZPW.displayStockQuote === 'function') {
        return ZPW.displayStockQuote(stock, session).changePct;
      }
      return (stock[session] || stock.full)?.changePct;
    };
    return `${key.toUpperCase()} ${formatPrice(quote.price)} ${formatPct(quote.changePct)} · 涨 ${data.stocks ? data.stocks.filter((s) => (stockChange(s) || 0) > 0).length : '--'} / 跌 ${data.stocks ? data.stocks.filter((s) => (stockChange(s) || 0) < 0).length : '--'}`;
  }

  function snapshotEtStamp(snapshot) {
    const data = snapshot?.boards?.sox?.data || {};
    const kline = snapshot?.boards?.sox?.kline || {};
    const lastTs = kline?.rows?.length ? kline.rows[kline.rows.length - 1].ts : null;
    const stamp = Number.isFinite(lastTs)
      ? new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/New_York',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        }).format(new Date(lastTs))
      : data.etTime || '';
    if (snapshot?.session === 'closed' || kline?.tradingDay === false) {
      return stamp ? `美东回放 ${stamp}` : '美东回放 --';
    }
    return stamp ? `美东 ${stamp}` : data.etTime ? `美东 ${data.etTime}` : '美东 --';
  }

  function buildSessionBrief(snapshot, contributionApi) {
    const session = snapshot?.sessionLabel || '休市';
    const badge = snapshot?.badge || session;
    const period = ['pre', 'regular', 'post', 'overnight', 'full'].includes(snapshot?.session) ? snapshot.session : 'full';
    const etStamp = snapshotEtStamp(snapshot);
    const lines = [
      `零点波动 · ${session}盯盘简报`,
      `口径 ${badge}`,
      etStamp,
      boardLine('sox', snapshot?.boards?.sox, period),
      boardLine('ndx', snapshot?.boards?.ndx, period),
      boardLine('ai', snapshot?.boards?.ai, period)
    ];
    const soxStocks = snapshot?.boards?.sox?.data?.stocks || [];
    const ranked = contributionApi?.rankContributions
      ? contributionApi.rankContributions(soxStocks, period)
      : { topLeaders: [], topLaggards: [] };
    if (ranked.topLeaders[0]) {
      lines.push(`SOX 最大拉升 ${ranked.topLeaders[0].symbol} ${formatPct(ranked.topLeaders[0].changePct)} · 贡献 ${ranked.topLeaders[0].contribution.toFixed(3)} 百分点`);
    }
    if (ranked.topLaggards[0]) {
      lines.push(`SOX 最大拖累 ${ranked.topLaggards[0].symbol} ${formatPct(ranked.topLaggards[0].changePct)} · 贡献 ${ranked.topLaggards[0].contribution.toFixed(3)} 百分点`);
    }
    if (snapshot?.session === 'closed') {
      lines.push('休市回放：默认全天主数值取官方收盘价');
    }
    lines.push('本简报仅为信息展示，不构成投资建议。');
    return {
      title: `零点波动 · ${session}盯盘简报`,
      badge,
      etStamp,
      text: lines.join('\n'),
      lines,
      leaders: ranked.topLeaders.slice(0, 3),
      laggards: ranked.topLaggards.slice(0, 3)
    };
  }

  function drawShareCard(canvas, brief, snapshot) {
    const width = 1200;
    const height = 1600;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#070d12';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#101820';
    ctx.fillRect(48, 48, width - 96, height - 96);
    ctx.fillStyle = '#37dfa0';
    ctx.font = '28px "Microsoft YaHei", sans-serif';
    ctx.fillText('零点波动 · ZERO POINT WAVE', 88, 120);
    ctx.fillStyle = '#edf2f7';
    ctx.font = '54px "Microsoft YaHei", sans-serif';
    ctx.fillText(brief.title, 88, 200);
    ctx.fillStyle = '#ffbf4a';
    ctx.font = '28px "Microsoft YaHei", sans-serif';
    ctx.fillText(brief.badge || '', 88, 250);
    ctx.fillStyle = '#8ea0b3';
    ctx.font = '26px "Microsoft YaHei", sans-serif';
    ctx.fillText(brief.etStamp || snapshotEtStamp(snapshot), 88, 292);

    const boards = [
      ['SOX', snapshot?.boards?.sox?.displayQuote],
      ['NDX', snapshot?.boards?.ndx?.displayQuote],
      ['AI', snapshot?.boards?.ai?.displayQuote]
    ];
    boards.forEach((item, index) => {
      const y = 340 + index * 150;
      ctx.fillStyle = '#15202b';
      ctx.fillRect(88, y, width - 176, 126);
      ctx.fillStyle = '#8ea0b3';
      ctx.font = '26px "Microsoft YaHei", sans-serif';
      ctx.fillText(item[0], 120, y + 48);
      ctx.fillStyle = '#edf2f7';
      ctx.font = '48px "Microsoft YaHei", sans-serif';
      ctx.fillText(formatPrice(item[1]?.price), 120, y + 100);
      const change = item[1]?.changePct;
      ctx.fillStyle = !Number.isFinite(change) || change === 0 ? '#8ea0b3' : change > 0 ? '#1fc07f' : '#ff5964';
      ctx.fillText(formatPct(change), 520, y + 100);
    });

    ctx.fillStyle = '#edf2f7';
    ctx.font = '28px "Microsoft YaHei", sans-serif';
    ctx.fillText('SOX 权重贡献（百分点）', 88, 860);
    const paintRows = (rows, startY, color) => {
      rows.forEach((row, index) => {
        ctx.fillStyle = color;
        ctx.font = '28px "Microsoft YaHei", sans-serif';
        ctx.fillText(`${row.symbol}  ${formatPct(row.changePct)}  贡献 ${row.contribution.toFixed(3)} 百分点`, 88, startY + index * 48);
      });
    };
    paintRows(brief.leaders || [], 920, '#1fc07f');
    paintRows(brief.laggards || [], 1100, '#ff5964');
    ctx.fillStyle = '#8ea0b3';
    ctx.font = '22px "Microsoft YaHei", sans-serif';
    ctx.fillText('行情仅为信息展示，不构成投资建议。', 88, 1480);
    return canvas;
  }

  return { buildSessionBrief, drawShareCard, snapshotEtStamp };
});
