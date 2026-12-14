/* Arclane gTrade (Gains Network) adapter. Market data from the public
 * backend; trades are sent from the user's own wallet to the gTrade Diamond
 * on Arbitrum. Oracle-priced against a liquidity vault: there is no order
 * book, and market orders fill when the oracle answers (a few seconds).
 *
 * Sources: @gainsnetwork/sdk (addresses.json, GNSMultiCollatDiamond ABI,
 * tradingVariables converter): leverage x1e3, prices x1e10, maxSlippageP
 * x1e3, minPositionSizeUsd x1e3; TradeType 0 market, 1 limit, 2 stop.
 */
'use strict';
const GTRADE = {
  BACKEND: 'https://backend-arbitrum.gains.trade',
  PRICING: 'https://backend-pricing.eu.gains.trade',
  CHAIN: 42161, CHAIN_HEX: '0xa4b1',
  DIAMOND: '0xFF162c694eAA571f685030649814282eA457f169',
  REFERRER: '0x0000000000000000000000000000000000000000',
  SLIPPAGE_P: 1,                       // percent, sent as x1e3
  DELISTED: new Set([4,6,12,15,24,25,27,28,30,31,36,41,52,53,54,59,60,61,63,66,67,68,69,70,71,72,73,75,76,77,78,79,95,96,97,98,99,101,106,111,113,114,116,118,120,122,123,125,127,130,147,152,160,163,170,179,182,183,186,198,208,209,221,224,225,227,229,230,231,234,238,239,241,247,250,253,254,255,258,261,268,270,272,273,275,276,278,279,280,281,284,285,290,291,292,294,296,298,303,305,306,311,312,322,323,330,333,335,336,337,341,342,343,344,346,347,349,350,351,352,353,354,355,357,362,365,366,372,379,380,387,395,396,400,401,408,423,427,428,430,435,436,437,438,441]),
  CLASS: { 0: 'crypto', 10: 'crypto', 11: 'crypto', 1: 'forex', 8: 'forex', 9: 'forex', 2: 'stocks', 3: 'stocks', 4: 'stocks', 5: 'indices', 6: 'commodities', 7: 'commodities' },
  OPEN_FLAG: { forex: 'isForexOpen', stocks: 'isStocksOpen', indices: 'isIndicesOpen', commodities: 'isCommoditiesOpen' },
  ABI: [
    'function openTrade(tuple(address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, bool isCounterTrade, uint160 positionSizeToken, uint24 __placeholder) _trade, uint16 _maxSlippageP, address _referrer)',
    'function closeTradeMarket(uint32 _index, uint64 _expectedPrice)',
  ],
  ERC20: ['function allowance(address owner, address spender) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)', 'function balanceOf(address) view returns (uint256)'],
  _vars: null, _varsAt: 0, _prices: null,

  async json(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('gTrade: HTTP ' + r.status);
    return r.json();
  },
  // the variables file is large; refresh it every 5 minutes, prices every call
  async vars() {
    if (!this._vars || Date.now() - this._varsAt > 300e3) { this._vars = await this.json(this.BACKEND + '/trading-variables'); this._varsAt = Date.now(); }
    return this._vars;
  },
  async prices() {
    const j = await this.json(this.PRICING + '/charts');
    this._prices = j && Array.isArray(j.opens) ? j.opens : [];
    return this._prices;
  },
  isOpen(v, cls) { const f = this.OPEN_FLAG[cls]; return !f || v[f] !== false; },

  async markets() {
    const [v, px] = await Promise.all([this.vars(), this.prices()]);
    const groups = v.groups || [], fees = v.fees || [];
    const pairMax = (v.pairInfos && v.pairInfos.maxLeverages) || [];
    const out = [];
    (v.pairs || []).forEach((p, i) => {
      if (!p.from || this.DELISTED.has(i)) return;
      const gi = +p.groupIndex, g = groups[gi];
      if (!g) return;
      const gMin = +g.minLeverage / 1e3, gMax = +g.maxLeverage / 1e3;
      const pm = +(pairMax[i] || 0) / 1e3;
      const maxLev = pm === 0 ? gMax : pm;
      if (maxLev < gMin) return;              // pair disabled
      const last = +px[i] || 0;
      if (!(last > 0)) return;
      const cls = this.CLASS[gi] || 'crypto';
      const fee = fees[+p.feeIndex] || {};
      out.push({
        pairIndex: i, from: p.from, to: p.to, cls,
        name: p.to === 'USD' ? p.from : p.from + p.to,
        label: p.from + '/' + p.to,
        last, minLev: gMin, maxLev: Math.floor(maxLev),
        minPosUsd: +(fee.minPositionSizeUsd || 0) / 1e3,
        feeP: +(fee.totalPositionSizeFeeP || 0) / 1e10,
        open: this.isOpen(v, cls),
      });
    });
    return out;
  },

  RES: { '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 },
  async candles(pairIndex, tf, hours) {
    const res = this.RES[tf] || 60;
    const to = Math.floor(Date.now() / 1000), from = to - Math.min(hours, res * 1000 / 60) * 3600;
    const load = async r => {
      const j = await this.json(`${this.PRICING}/charts/${pairIndex}/${from}/${to}/${r}`);
      return ((j && j.table) || []).map(c => ({ t: +c.time, o: +c.open, h: +c.high, l: +c.low, c: +c.close, v: 0 })).filter(c => c.o > 0);
    };
    let rows = await load(res).catch(() => []);
    if (!rows.length && res > 60) {
      // fall back to hourly bars folded into the requested width
      const hr = await load(60), w = res * 60e3, m = new Map();
      hr.forEach(c => {
        const k = Math.floor(c.t / w) * w, b = m.get(k);
        if (!b) m.set(k, { ...c, t: k }); else { b.h = Math.max(b.h, c.h); b.l = Math.min(b.l, c.l); b.c = c.c; }
      });
      rows = [...m.values()];
    }
    return rows.sort((a, b) => a.t - b.t);
  },

  async collateral() {
    const v = await this.vars();
    const c = (v.collaterals || []).find(x => x.symbol === 'USDC' && x.isActive);
    if (!c) throw new Error('gTrade USDC collateral is not available right now');
    return { index: +c.collateralIndex, token: c.collateral, decimals: +(c.collateralConfig && c.collateralConfig.decimals) || 6, usd: +(c.prices && c.prices.collateralPriceUsd) || 1 };
  },
  async ensureChain(status) {
    const cur = await window.ethereum.request({ method: 'eth_chainId' });
    if (parseInt(cur, 16) === this.CHAIN) return;
    status && status('Switch your wallet to Arbitrum for gTrade…');
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: this.CHAIN_HEX }] });
  },

  // m: market from markets(); side 'LONG'|'SHORT'; type 'market'|'limit';
  // notional in USD; tp/sl prices (0 = none)
  async place(m, user, side, type, px, notional, lev, tp, sl, status) {
    if (!m.open) throw new Error(m.label + ' is outside market hours on gTrade.');
    if (lev < m.minLev || lev > m.maxLev) throw new Error(`gTrade allows ${m.minLev}x to ${m.maxLev}x on ${m.label}.`);
    if (m.minPosUsd && notional < m.minPosUsd) throw new Error(`Minimum position on ${m.label} is $${Math.ceil(m.minPosUsd)} (size x leverage).`);
    await this.ensureChain(status);
    const col = await this.collateral();
    const provider = new ethers.BrowserProvider(window.ethereum);
    const signer = await provider.getSigner();
    const margin = notional / lev / col.usd;
    const amount = BigInt(Math.floor(margin * Math.pow(10, col.decimals)));
    const token = new ethers.Contract(col.token, this.ERC20, signer);
    const bal = await token.balanceOf(user);
    if (bal < amount) throw new Error(`Not enough USDC on Arbitrum: need ${margin.toFixed(2)}, have ${(Number(bal) / Math.pow(10, col.decimals)).toFixed(2)}.`);
    const allowance = await token.allowance(user, this.DIAMOND);
    if (allowance < amount) {
      status && status('Approve USDC for gTrade in your wallet…');
      const tx = await token.approve(this.DIAMOND, amount);
      status && status('Waiting for the approval to confirm…');
      await tx.wait();
    }
    const p10 = v => BigInt(Math.round(v * 1e10));
    const trade = {
      user, index: 0, pairIndex: m.pairIndex, leverage: Math.round(lev * 1e3), long: side === 'LONG', isOpen: true,
      collateralIndex: col.index, tradeType: type === 'market' ? 0 : 1, collateralAmount: amount,
      openPrice: p10(px), tp: tp > 0 ? p10(tp) : 0n, sl: sl > 0 ? p10(sl) : 0n,
      isCounterTrade: false, positionSizeToken: 0n, __placeholder: 0,
    };
    status && status('Confirm the gTrade order in your wallet…');
    const diamond = new ethers.Contract(this.DIAMOND, this.ABI, signer);
    const tx = await diamond.openTrade(trade, Math.round(this.SLIPPAGE_P * 1e3), this.REFERRER);
    status && status('Waiting for the order to confirm on Arbitrum…');
    const rc = await tx.wait();
    return { hash: tx.hash, status: rc && rc.status };
  },
  async openTrades(user) {
    const j = await this.json(this.BACKEND + '/open-trades/' + user);
    return Array.isArray(j) ? j : [];
  },
};
