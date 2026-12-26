const quotesEl = document.getElementById('miniQuotes');
const expandBtn = document.getElementById('miniExpand');

function applyTheme(settings) {
  document.body.classList.toggle('theme-cn', settings?.colorConvention === 'cn');
  document.body.classList.toggle('theme-us', settings?.colorConvention !== 'cn');
}

function render(snapshot) {
  const boards = snapshot?.boards || {};
  quotesEl.replaceChildren();
  for (const key of ['sox', 'ndx', 'ai']) {
    const meta = ZPW.BOARD_META[key];
    const quote = boards[key]?.displayQuote || {};
    const item = document.createElement('div');
    item.className = 'mini-quote';
    const label = document.createElement('b');
    label.textContent = meta.short;
    const price = document.createElement('strong');
    price.className = ZPW.metricClass(quote.changePct);
    price.textContent = `${ZPW.formatPrice(quote.price)}  ${ZPW.formatPct(quote.changePct)}`;
    item.append(label, price);
    quotesEl.appendChild(item);
  }
}

expandBtn.addEventListener('click', () => window.zpw.showMain());

window.zpw.getSettings().then(applyTheme);
window.zpw.onSettingsChanged(applyTheme);
window.zpw.onMarketSnapshot(render);
window.zpw.forceRefresh();
