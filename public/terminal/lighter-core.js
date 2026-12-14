/* Perp3 Lighter adapter — market data over plain REST, order signing via
 * the vendored Lighter SDK browser bundle (Go-WASM signer, keys stay in
 * this browser). Every read is shape-tolerant: Lighter's API evolves, so
 * each mapper accepts the documented field names and their variants.
 *
 * Trading needs a Lighter API key: create one in the Lighter app (key
 * indices 4-254 are for API use), then enter account index + key here.
 */
'use strict';
const LIGHTER = {
  URL: 'https://mainnet.zklighter.elliot.ai',
  CFG_KEY: 'perp3_lighter',
  _mkts: null, _signer: null, _signerFor: '',

  cfg() {
    try { const j = JSON.parse(localStorage.getItem(this.CFG_KEY)); return j && j.priv ? j : null; }
    catch (e) { return null; }
  },
  save(c) { try { localStorage.setItem(this.CFG_KEY, JSON.stringify(c)); } catch (e) {} this._signer = null; },
  clear() { try { localStorage.removeItem(this.CFG_KEY); } catch (e) {} this._signer = null; },

  async get(path, params) {
    const q = params ? '?' + new URLSearchParams(params).toString() : '';
    const r = await fetch(this.URL + path + q, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('Lighter ' + path + ': HTTP ' + r.status);
    return r.json();
  },

  // ---- markets: one call for the list, one for the day stats ----
  async markets() {
    const [books, details] = await Promise.all([
      this.get('/api/v1/orderBooks'),
      this.get('/api/v1/orderBookDetails').catch(() => null),
    ]);
    const list = books.order_books || books.orderBooks || books.markets || (Array.isArray(books) ? books : []);
    const dts = details ? (details.order_book_details || details.orderBookDetails || (Array.isArray(details) ? details : [])) : [];
    const byId = {}; dts.forEach(d => { byId[d.market_id != null ? d.market_id : d.marketId] = d; });
    this._mkts = list.map(m => {
      const id = m.market_id != null ? m.market_id : m.marketId;
      const d = byId[id] || m;
      const last = +(d.last_trade_price || d.lastTradePrice || d.last_price || 0);
      const prev24 = +(d.daily_price_change != null ? last / (1 + (+d.daily_price_change) / 100) : 0);
      return {
        marketId: id,
        symbol: String(m.symbol || m.name || ('M' + id)).toUpperCase(),
        szDec: +(m.supported_size_decimals != null ? m.supported_size_decimals : (m.size_decimals != null ? m.size_decimals : 4)),
        pxDec: +(m.supported_price_decimals != null ? m.supported_price_decimals : (m.price_decimals != null ? m.price_decimals : 2)),
        last, prev: prev24 > 0 ? prev24 : 0,
        vol: +(d.daily_quote_token_volume || d.daily_volume || d.dailyQuoteTokenVolume || 0),
        oiUsd: +(d.open_interest || 0) * (last || 1),
        funding: +(d.funding_rate || d.current_funding_rate || 0),
        maxLev: +(m.max_leverage || d.max_leverage || 20),
      };
    }).filter(m => m.symbol && m.marketId != null);
    return this._mkts;
  },

  // ---- candles ----
  RES: { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' },
  async candles(marketId, tf, hours) {
    const now = Date.now();
    const d = await this.get('/api/v1/candlesticks', {
      market_id: marketId, resolution: this.RES[tf] || '1h',
      start_timestamp: now - hours * 3600e3, end_timestamp: now, count_back: 500,
    });
    const rows = d.candlesticks || d.candles || (Array.isArray(d) ? d : []);
    return rows.map(c => ({
      t: +(c.timestamp || c.t || 0) * ((+(c.timestamp || c.t || 0)) < 1e12 ? 1000 : 1),
      o: +(c.open || c.o), h: +(c.high || c.h), l: +(c.low || c.l), c: +(c.close || c.c),
      v: +(c.base_token_volume || c.volume0 || c.volume || c.v || 0),
    })).filter(c => c.o > 0 && c.c > 0).sort((a, b) => a.t - b.t);
  },

  // ---- book + trades ----
  async book(marketId) {
    const d = await this.get('/api/v1/orderBookOrders', { market_id: marketId, limit: 25 });
    const side = rows => (rows || []).map(r => ({
      px: +(r.price || r.px), sz: +(r.remaining_base_amount || r.size || r.sz || 0),
    })).filter(r => r.px > 0);
    return { asks: side(d.asks), bids: side(d.bids) };
  },
  async trades(marketId) {
    const d = await this.get('/api/v1/recentTrades', { market_id: marketId, limit: 30 });
    const rows = d.trades || (Array.isArray(d) ? d : []);
    return rows.map(t => ({
      px: +(t.price || t.px), sz: +(t.size || t.sz || 0),
      time: +(t.timestamp || t.time || 0), isBuy: !(t.is_maker_ask === false) ? !!t.is_maker_ask : !!t.ask,
    }));
  },

  // ---- trading: SDK signer, lazy, re-built when the key changes ----
  async signer(status) {
    const c = this.cfg();
    if (!c) { const e = new Error('LIGHTER_SETUP'); e.setup = true; throw e; }
    const tag = c.priv + ':' + c.account + ':' + c.keyIndex;
    if (this._signer && this._signerFor === tag) return this._signer;
    if (typeof LighterSDK === 'undefined') throw new Error('Lighter SDK failed to load');
    status && status('Starting the Lighter signer…');
    const s = new LighterSDK.SignerClient({
      url: this.URL, privateKey: c.priv,
      accountIndex: +c.account, apiKeyIndex: +(c.keyIndex || 4),
      wasmPath: 'vendor/lighter/lighter-signer.wasm',
      wasmExecPath: 'vendor/lighter/wasm_exec.js',
    });
    await s.initialize();
    if (s.ensureWasmClient) await s.ensureWasmClient();
    this._signer = s; this._signerFor = tag;
    return s;
  },
  async helper(marketId) {
    const api = new LighterSDK.ApiClient({ host: this.URL });
    const h = new LighterSDK.MarketHelper(marketId, new LighterSDK.OrderApi(api));
    await h.initialize();
    return h;
  },
  // side: 'LONG'|'SHORT'; type: 'market'|'limit'; size in coin, px in quote
  async place(a, side, type, px, size, reduceOnly, status) {
    const s = await this.signer(status);
    const h = await this.helper(a.marketId !== undefined ? a.marketId : a.assetId);
    status && status('Signing the Lighter order…');
    const params = {
      marketIndex: a.marketId !== undefined ? a.marketId : a.assetId,
      clientOrderIndex: Date.now(),
      baseAmount: h.amountToUnits(size),
      idealPrice: h.priceToUnits(px),
      isAsk: side === 'SHORT',
      orderType: type === 'market' ? LighterSDK.OrderType.MARKET : LighterSDK.OrderType.LIMIT,
      reduceOnly: !!reduceOnly,
    };
    if (type === 'market') params.maxSlippage = 0.02;
    const res = await s.createUnifiedOrder(params);
    return res;
  },
  async setLeverage(a, lev, cross, status) {
    const s = await this.signer(status);
    if (typeof s.updateLeverage === 'function') {
      return s.updateLeverage({ marketIndex: a.marketId !== undefined ? a.marketId : a.assetId, leverage: lev, marginMode: cross ? 0 : 1 });
    }
    return null; // older SDK: leverage set at the venue UI
  },
};
