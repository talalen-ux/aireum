/* Arclane Aster adapter: public market data over REST, trading through
 * Aster's v3 API with an agent key generated and kept in this browser.
 *
 * Auth (asterdex/api-docs, V3 futures):
 *  - The user's wallet registers the agent once with
 *    POST /fapi/v3/registerAndApproveAgent, an EIP-712 "Message{msg}" signed
 *    under domain AsterSignTransaction v1, chainId 56.
 *  - Every trading request is the param string (insertion order, then
 *    user, signer, nonce in microseconds) signed by the agent key under the
 *    same domain with chainId 1666, sent with &signature= appended.
 * Agents can trade perps only: canWithdraw is always false.
 */
'use strict';
const ASTER = {
  URL: 'https://fapi.asterdex.com',
  KEY_PREFIX: 'arclane_aster_',
  DOMAIN: { name: 'AsterSignTransaction', version: '1', verifyingContract: '0x0000000000000000000000000000000000000000' },
  TYPES: { Message: [{ name: 'msg', type: 'string' }] },
  _info: null, _infoAt: 0, _nonceMs: 0, _nonceI: 0,

  async get(path, params) {
    const q = params ? '?' + new URLSearchParams(params).toString() : '';
    const r = await fetch(this.URL + path + q);
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(this.err(j, 'Aster ' + path + ': HTTP ' + r.status));
    return j;
  },
  err(j, fallback) {
    if (j && j.code === -5050) return 'Deposit to your Aster account first (asterdex.com), then trade here.';
    return j && j.msg ? 'Aster: ' + j.msg : fallback;
  },

  // ---- markets ----
  step(s) { const v = String(s || '1'); const i = v.indexOf('.'); return i < 0 ? 0 : v.replace(/0+$/, '').length - i - 1; },
  async exchangeInfo() {
    if (this._info && Date.now() - this._infoAt < 3600e3) return this._info;
    const j = await this.get('/fapi/v1/exchangeInfo');
    const by = {};
    (j.symbols || []).forEach(s => {
      if (s.status !== 'TRADING' || s.contractType !== 'PERPETUAL' || s.quoteAsset !== 'USDT') return;
      const f = t => (s.filters || []).find(x => x.filterType === t) || {};
      const lot = f('LOT_SIZE'), mlot = f('MARKET_LOT_SIZE'), px = f('PRICE_FILTER'), mn = f('MIN_NOTIONAL');
      by[s.symbol] = {
        symbol: s.symbol, base: s.baseAsset,
        tick: +px.tickSize || 0.01, pxDec: this.step(px.tickSize),
        stepSz: +lot.stepSize || 0.001, szDec: this.step(lot.stepSize),
        mktStep: +mlot.stepSize || +lot.stepSize || 0.001, mktDec: this.step(mlot.stepSize || lot.stepSize),
        minNotional: +mn.notional || 5,
        maxLev: Math.max(1, Math.floor(100 / (+s.requiredMarginPercent || 5))),
      };
    });
    this._info = by; this._infoAt = Date.now();
    return by;
  },
  async markets() {
    const [info, tick, prem] = await Promise.all([
      this.exchangeInfo(),
      this.get('/fapi/v1/ticker/24hr'),
      this.get('/fapi/v1/premiumIndex').catch(() => []),
    ]);
    const pm = {}; (Array.isArray(prem) ? prem : []).forEach(p => { pm[p.symbol] = p; });
    return (Array.isArray(tick) ? tick : []).filter(t => info[t.symbol]).map(t => {
      const m = info[t.symbol], p = pm[t.symbol] || {};
      const last = +t.lastPrice || 0;
      return { ...m, last, mark: +p.markPrice || last, index: +p.indexPrice || 0, prev: +t.openPrice || 0, vol: +t.quoteVolume || 0, funding: +p.lastFundingRate || 0 };
    }).filter(m => m.last > 0);
  },

  // ---- candles, book, trades ----
  TF: { '5m': ['5m', 5], '15m': ['15m', 15], '1h': ['1h', 60], '4h': ['4h', 240], '1d': ['1d', 1440] },
  async candles(symbol, tf, hours) {
    const [iv, mins] = this.TF[tf] || this.TF['1h'];
    const limit = Math.min(1500, Math.max(50, Math.ceil(hours * 60 / mins)));
    const rows = await this.get('/fapi/v1/klines', { symbol, interval: iv, limit });
    return (rows || []).map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] })).filter(c => c.o > 0);
  },
  async book(symbol) {
    const d = await this.get('/fapi/v1/depth', { symbol, limit: 20 });
    const side = rows => (rows || []).map(r => ({ px: +r[0], sz: +r[1] }));
    return { bids: side(d.bids), asks: side(d.asks) };
  },

  // ---- agent key ----
  agentKey(user) { return this.KEY_PREFIX + String(user || '').toLowerCase(); },
  agent(user) { try { const j = JSON.parse(localStorage.getItem(this.agentKey(user))); return j && j.priv && j.exp > Date.now() ? j : null; } catch (e) { return null; } },
  forget(user) { try { localStorage.removeItem(this.agentKey(user)); } catch (e) {} },
  nonce() {
    const ms = Date.now();
    if (ms === this._nonceMs) this._nonceI++; else { this._nonceMs = ms; this._nonceI = 0; }
    return String(ms * 1000 + Math.min(this._nonceI, 999));
  },
  async switchChain(hex, add) {
    try { await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] }); }
    catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not added/i.test(e.message || '')) && add) {
        await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [add] });
      } else throw e;
    }
  },
  // one wallet signature registers a perps-only agent for 180 days
  async ensureAgent(user, status) {
    const have = this.agent(user);
    if (have) return have;
    status && status('Switch to BNB Chain to approve your Aster trading key…');
    await this.switchChain('0x38', { chainId: '0x38', chainName: 'BNB Smart Chain', nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 }, rpcUrls: ['https://bsc-dataseed.binance.org'], blockExplorerUrls: ['https://bscscan.com'] });
    const w = ethers.Wallet.createRandom();
    const exp = Date.now() + 180 * 864e5;
    const msg = [
      ['user', user], ['nonce', this.nonce()], ['agentName', 'arclane'], ['agentAddress', w.address],
      ['expired', exp], ['signatureChainId', 56], ['canSpotTrade', 'false'], ['canPerpTrade', 'true'],
      ['canWithdraw', 'false'], ['ipWhitelist', ''],
    ].map(([k, v]) => k + '=' + v).join('&');
    const typed = {
      types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...this.TYPES },
      primaryType: 'Message', domain: { ...this.DOMAIN, chainId: 56 }, message: { msg },
    };
    status && status('Approve the Aster trading key in your wallet… (one-time)');
    const sig = await window.ethereum.request({ method: 'eth_signTypedData_v4', params: [user, JSON.stringify(typed)] });
    status && status('Registering the trading key with Aster…');
    const r = await fetch(this.URL + '/fapi/v3/registerAndApproveAgent', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: msg + '&signature=' + sig,
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || (j && j.code && j.code !== 200)) throw new Error(this.err(j, 'Aster agent registration failed (HTTP ' + r.status + ')'));
    const rec = { priv: w.privateKey, addr: w.address, exp, t: Date.now() };
    try { localStorage.setItem(this.agentKey(user), JSON.stringify(rec)); } catch (e) {}
    return rec;
  },
  // signed request with the agent key (TRADE / USER_DATA)
  async signed(method, path, params, user) {
    const ag = this.agent(user);
    if (!ag) { const e = new Error('ASTER_AGENT'); e.agent = true; throw e; }
    const all = [...Object.entries(params), ['user', user], ['signer', ag.addr], ['nonce', this.nonce()]];
    const msg = all.map(([k, v]) => k + '=' + v).join('&');
    const sig = await new ethers.Wallet(ag.priv).signTypedData({ ...this.DOMAIN, chainId: 1666 }, this.TYPES, { msg });
    const body = msg + '&signature=' + sig;
    const r = method === 'GET'
      ? await fetch(this.URL + path + '?' + body)
      : await fetch(this.URL + path, { method, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json().catch(() => null);
    if (!r.ok || (j && typeof j.code === 'number' && j.code < 0)) {
      if (j && (j.code === -1022 || /signer|agent|signature/i.test(j.msg || ''))) this.forget(user);
      throw new Error(this.err(j, 'Aster ' + path + ': HTTP ' + r.status));
    }
    return j;
  },

  // ---- trading ----
  fmt(v, dec) { return (Math.floor(v * Math.pow(10, dec) + 1e-9) / Math.pow(10, dec)).toFixed(dec); },
  // side 'LONG'|'SHORT', type 'market'|'limit', size in coin
  async place(m, user, side, type, px, size, lev, reduceOnly, status) {
    await this.ensureAgent(user, status);
    if (!reduceOnly && lev) {
      status && status('Setting ' + lev + 'x leverage on Aster…');
      await this.signed('POST', '/fapi/v3/leverage', { symbol: m.symbol, leverage: Math.min(lev, m.maxLev) }, user);
    }
    const p = [['symbol', m.symbol], ['side', side === 'LONG' ? 'BUY' : 'SELL'], ['type', type === 'market' ? 'MARKET' : 'LIMIT']];
    const qty = type === 'market' ? this.fmt(size, m.mktDec) : this.fmt(size, m.szDec);
    if (!(+qty > 0)) throw new Error('Size is below the minimum step for ' + m.symbol);
    p.push(['quantity', qty]);
    if (type !== 'market') { p.push(['price', (Math.round(px / m.tick) * m.tick).toFixed(m.pxDec)]); p.push(['timeInForce', 'GTC']); }
    if (reduceOnly) p.push(['reduceOnly', 'true']);
    p.push(['newOrderRespType', 'RESULT']);
    status && status('Signing the Aster order…');
    return this.signed('POST', '/fapi/v3/order', Object.fromEntries(p), user);
  },
  async positions(user) {
    if (!this.agent(user)) return [];
    const rows = await this.signed('GET', '/fapi/v3/positionRisk', {}, user);
    return (Array.isArray(rows) ? rows : []).filter(r => +r.positionAmt !== 0);
  },
};
