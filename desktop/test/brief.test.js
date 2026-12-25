const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildSessionBrief } = require('../src/shared/brief');
const contribution = require('../src/shared/contribution');

describe('session brief', () => {
  it('includes official close replay wording and SOX leaders', () => {
    const brief = buildSessionBrief(
      {
        session: 'closed',
        sessionLabel: '休市',
        badge: '回放 12/24',
        boards: {
          sox: {
            displayQuote: { price: 9743.25, changePct: -0.9 },
            data: {
              stocks: [
                { symbol: 'NVDA', name: '英伟达', indexWeight: 0.1, full: { changePct: 0.72 } },
                { symbol: 'AVGO', name: '博通', indexWeight: 0.08, full: { changePct: -1.2 } }
              ]
            }
          },
          ndx: { displayQuote: { price: 28003.51, changePct: 0.5 }, data: { stocks: [] } },
          ai: { displayQuote: { price: 998.9, changePct: -0.11 }, data: { stocks: [] } }
        }
      },
      contribution
    );
    assert.match(brief.text, /回放 12\/24/);
    assert.match(brief.text, /官方收盘价/);
    assert.match(brief.text, /9743.25/);
    assert.equal(brief.leaders[0].symbol, 'NVDA');
    assert.equal(brief.laggards[0].symbol, 'AVGO');
  });
});
