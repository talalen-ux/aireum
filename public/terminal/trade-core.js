/* Perp3 trade-core — self-contained Hyperliquid exchange signing.
 *
 * Implements the exact wire protocol of the Hyperliquid /exchange endpoint:
 *   L1 actions (order/cancel/updateLeverage):
 *     actionHash = keccak256( msgpack(action) ++ nonce_u64be ++ 0x00 )   [no vault]
 *     signature  = EIP-712 sign of Agent{source:'a'|'b', connectionId:actionHash}
 *                  domain {name:'Exchange', version:'1', chainId:1337, verifyingContract:0x0}
 *   User-signed actions (approveAgent): plain EIP-712 with the wallet's own chain.
 *
 * Verified byte-for-byte against @nktkas/hyperliquid SDK in test/test_trade_core.js.
 * Field order in every action literal below is the canonical (schema) order —
 * msgpack encodes keys in insertion order, so DO NOT reorder them.
 *
 * Works in browser (window.TRADECORE, needs window.ethers) and Node (module.exports).
 */
(function (root, factory) {
  // Node/tests: require(...)(ethers) — ethers is injected. Browser: window.TRADECORE via window.ethers.
  if (typeof module !== 'undefined' && module.exports) module.exports = factory;
  else root.TRADECORE = factory(root.ethers);
})(typeof self !== 'undefined' ? self : this, function (ethers) {
  'use strict';

  // ---------- minimal msgpack encoder (matches @std/msgpack for our shapes) ----------
  function mpEncode(value) {
    const chunks = [];
    enc(value, chunks);
    let len = 0; for (const c of chunks) len += c.length;
    const out = new Uint8Array(len);
    let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  function u8(...b) { return new Uint8Array(b); }
  function encUint(n, chunks) { // n: number|bigint >= 0
    const big = typeof n === 'bigint';
    if (!big && n < 128) chunks.push(u8(n));
    else if (!big && n < 256) chunks.push(u8(0xcc, n));
    else if (!big && n < 65536) chunks.push(u8(0xcd, n >> 8, n & 0xff));
    else if (!big && n < 0x100000000) { const b = new Uint8Array(5); b[0] = 0xce; new DataView(b.buffer).setUint32(1, n); chunks.push(b); }
    else { const b = new Uint8Array(9); b[0] = 0xcf; new DataView(b.buffer).setBigUint64(1, BigInt(n)); chunks.push(b); }
  }
  function encInt(n, chunks) { // negative number|bigint
    const big = typeof n === 'bigint';
    if (!big && n >= -32) chunks.push(u8(0x100 + n & 0xff | 0xe0));
    else if (!big && n >= -128) chunks.push(u8(0xd0, n & 0xff));
    else if (!big && n >= -32768) { const b = new Uint8Array(3); b[0] = 0xd1; new DataView(b.buffer).setInt16(1, n); chunks.push(b); }
    else if (!big && n >= -0x80000000) { const b = new Uint8Array(5); b[0] = 0xd2; new DataView(b.buffer).setInt32(1, n); chunks.push(b); }
    else { const b = new Uint8Array(9); b[0] = 0xd3; new DataView(b.buffer).setBigInt64(1, BigInt(n)); chunks.push(b); }
  }
  function enc(v, chunks) {
    if (v === null) { chunks.push(u8(0xc0)); return; }
    if (typeof v === 'boolean') { chunks.push(u8(v ? 0xc3 : 0xc2)); return; }
    if (typeof v === 'bigint') { (v >= 0n ? encUint : encInt)(v, chunks); return; }
    if (typeof v === 'number') {
      if (Number.isInteger(v)) {
        // mirror SDK adjust(): ints outside int32/uint32 range become 64-bit
        if (v >= 0x100000000 || v < -0x80000000) { (v >= 0 ? encUint : encInt)(BigInt(v), chunks); return; }
        (v >= 0 ? encUint : encInt)(v, chunks); return;
      }
      const b = new Uint8Array(9); b[0] = 0xcb; new DataView(b.buffer).setFloat64(1, v); chunks.push(b); return;
    }
    if (typeof v === 'string') {
      const s = new TextEncoder().encode(v);
      if (s.length < 32) chunks.push(u8(0xa0 | s.length));
      else if (s.length < 256) chunks.push(u8(0xd9, s.length));
      else if (s.length < 65536) chunks.push(u8(0xda, s.length >> 8, s.length & 0xff));
      else { const b = new Uint8Array(5); b[0] = 0xdb; new DataView(b.buffer).setUint32(1, s.length); chunks.push(b); }
      chunks.push(s); return;
    }
    if (Array.isArray(v)) {
      if (v.length < 16) chunks.push(u8(0x90 | v.length));
      else if (v.length < 65536) chunks.push(u8(0xdc, v.length >> 8, v.length & 0xff));
      else { const b = new Uint8Array(5); b[0] = 0xdd; new DataView(b.buffer).setUint32(1, v.length); chunks.push(b); }
      for (const x of v) enc(x, chunks); return;
    }
    if (typeof v === 'object') {
      const keys = Object.keys(v).filter(k => v[k] !== undefined);
      if (keys.length < 16) chunks.push(u8(0x80 | keys.length));
      else chunks.push(u8(0xde, keys.length >> 8, keys.length & 0xff));
      for (const k of keys) { enc(k, chunks); enc(v[k], chunks); }
      return;
    }
    throw new Error('msgpack: unsupported type ' + typeof v);
  }

  // ---------- L1 action hash + agent signing ----------
  function actionHash(action, nonce, vaultAddress, expiresAfter) {
    const actionBytes = mpEncode(action);
    const tail = [];
    const nb = new Uint8Array(8); new DataView(nb.buffer).setBigUint64(0, BigInt(nonce)); tail.push(nb);
    if (vaultAddress) { tail.push(u8(1)); tail.push(ethers.getBytes(vaultAddress)); }
    else tail.push(u8(0));
    if (expiresAfter !== undefined && expiresAfter !== null) {
      tail.push(u8(0));
      const eb = new Uint8Array(8); new DataView(eb.buffer).setBigUint64(0, BigInt(expiresAfter)); tail.push(eb);
    }
    let len = actionBytes.length; for (const t of tail) len += t.length;
    const all = new Uint8Array(len);
    all.set(actionBytes, 0);
    let o = actionBytes.length; for (const t of tail) { all.set(t, o); o += t.length; }
    return ethers.keccak256(all);
  }

  const L1_DOMAIN = { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: '0x0000000000000000000000000000000000000000' };
  const AGENT_TYPES = { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] };

  function signL1(agentPrivKey, action, nonce, opts) {
    opts = opts || {};
    const hash = actionHash(action, nonce, opts.vaultAddress, opts.expiresAfter);
    const message = { source: opts.isTestnet ? 'b' : 'a', connectionId: hash };
    const digest = ethers.TypedDataEncoder.hash(L1_DOMAIN, AGENT_TYPES, message);
    const sig = new ethers.SigningKey(agentPrivKey).sign(digest);
    return { r: sig.r, s: sig.s, v: sig.yParity + 27 };
  }

  // ---------- approveAgent (user-signed via the main wallet) ----------
  const APPROVE_AGENT_TYPES = {
    'HyperliquidTransaction:ApproveAgent': [
      { name: 'hyperliquidChain', type: 'string' },
      { name: 'agentAddress', type: 'address' },
      { name: 'agentName', type: 'string' },
      { name: 'nonce', type: 'uint64' },
    ],
  };

  // Build both the wire action and the eth_signTypedData_v4 payload for MetaMask.
  function approveAgentPayload(agentAddress, agentName, signatureChainIdHex, isTestnet) {
    const nonce = Date.now();
    const action = {
      type: 'approveAgent',
      signatureChainId: signatureChainIdHex,
      hyperliquidChain: isTestnet ? 'Testnet' : 'Mainnet',
      agentAddress: agentAddress,
      agentName: agentName,
      nonce: nonce,
    };
    const typedData = {
      domain: {
        name: 'HyperliquidSignTransaction', version: '1',
        chainId: parseInt(signatureChainIdHex, 16),
        verifyingContract: '0x0000000000000000000000000000000000000000',
      },
      types: Object.assign({
        EIP712Domain: [
          { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
        ],
      }, APPROVE_AGENT_TYPES),
      primaryType: 'HyperliquidTransaction:ApproveAgent',
      message: {
        hyperliquidChain: action.hyperliquidChain,
        agentAddress: agentAddress,
        agentName: agentName,
        nonce: nonce,
      },
    };
    return { action: action, typedData: typedData, nonce: nonce };
  }

  function splitSig(hexSig) {
    const s = ethers.Signature.from(hexSig);
    return { r: s.r, s: s.s, v: s.v };
  }

  // ---------- Hyperliquid price/size formatting ----------
  // Perps: price max 5 significant figures AND max (6 - szDecimals) decimal places;
  // integer prices are always allowed. Size rounded to szDecimals.
  function fmtPrice(px, szDecimals) {
    if (!(px > 0)) throw new Error('bad price');
    const maxDec = 6 - szDecimals;
    let p = Number(px.toPrecision(5));
    p = Number(p.toFixed(Math.max(maxDec, 0)));
    let s = String(p);
    if (s.includes('e')) s = p.toFixed(Math.max(maxDec, 0)).replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  function fmtSize(sz, szDecimals) {
    const s = sz.toFixed(szDecimals);
    const trimmed = szDecimals > 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
    if (Number(trimmed) <= 0) throw new Error('size rounds to zero');
    return trimmed;
  }

  // ---------- action builders (field order = canonical schema order!) ----------
  function buildOrder(assetId, isBuy, price, size, reduceOnly, t) {
    return { a: assetId, b: isBuy, p: price, s: size, r: reduceOnly, t: t };
  }

  // Single plain order (market entry via aggressive FrontendMarket, or resting limit).
  function buildSingleOrder(params) {
    const { assetId, isBuy, px, size, szDecimals, reduceOnly, tif, slippage } = params;
    const isMkt = (tif || 'FrontendMarket') === 'FrontendMarket';
    const slip = slippage || 0.02;
    const p = isMkt ? (isBuy ? px * (1 + slip) : px * (1 - slip)) : px;
    return {
      type: 'order',
      orders: [buildOrder(assetId, isBuy, fmtPrice(p, szDecimals), fmtSize(size, szDecimals), !!reduceOnly,
        { limit: { tif: tif || 'FrontendMarket' } })],
      grouping: 'na',
    };
  }

  // Entry (market via aggressive IOC limit, or resting limit) + reduce-only TP & SL triggers, atomically grouped.
  function buildEntryWithTpSl(params) {
    const { assetId, isBuy, entryPx, slPx, tpPx, size, szDecimals, slippage, entryTif } = params;
    const slip = slippage || 0.02;
    const isMkt = (entryTif || 'FrontendMarket') === 'FrontendMarket';
    const entryLimit = isMkt ? (isBuy ? entryPx * (1 + slip) : entryPx * (1 - slip)) : entryPx;
    const orders = [
      buildOrder(assetId, isBuy, fmtPrice(entryLimit, szDecimals), fmtSize(size, szDecimals), false,
        { limit: { tif: entryTif || 'FrontendMarket' } }),
    ];
    if (tpPx) orders.push(buildOrder(assetId, !isBuy, fmtPrice(isBuy ? tpPx * (1 - slip) : tpPx * (1 + slip), szDecimals), fmtSize(size, szDecimals), true,
      { trigger: { isMarket: true, triggerPx: fmtPrice(tpPx, szDecimals), tpsl: 'tp' } }));
    if (slPx) orders.push(buildOrder(assetId, !isBuy, fmtPrice(isBuy ? slPx * (1 - slip) : slPx * (1 + slip), szDecimals), fmtSize(size, szDecimals), true,
      { trigger: { isMarket: true, triggerPx: fmtPrice(slPx, szDecimals), tpsl: 'sl' } }));
    return { type: 'order', orders: orders, grouping: orders.length > 1 ? 'normalTpsl' : 'na' };
  }

  function buildUpdateLeverage(assetId, isCross, leverage) {
    return { type: 'updateLeverage', asset: assetId, isCross: isCross, leverage: leverage };
  }

  function buildCancel(assetId, oid) {
    return { type: 'cancel', cancels: [{ a: assetId, o: oid }] };
  }

  // ---------- exchange POST ----------
  async function postExchange(apiUrl, action, signature, nonce) {
    const res = await fetch(apiUrl + '/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: action, nonce: nonce, signature: signature }),
    });
    const body = await res.json().catch(() => ({ status: 'err', response: 'HTTP ' + res.status }));
    if (body.status !== 'ok') throw new Error(typeof body.response === 'string' ? body.response : JSON.stringify(body.response));
    // surface per-order errors from batched responses
    const st = body.response && body.response.data && body.response.data.statuses;
    if (Array.isArray(st)) {
      const errs = st.filter(x => x && x.error).map(x => x.error);
      if (errs.length === st.length && st.length > 0) throw new Error(errs[0]);
      return { body: body, statuses: st, partialErrors: errs };
    }
    return { body: body, statuses: [], partialErrors: [] };
  }

  return {
    mpEncode, actionHash, signL1, approveAgentPayload, splitSig,
    fmtPrice, fmtSize, buildSingleOrder, buildEntryWithTpSl, buildUpdateLeverage, buildCancel, postExchange,
    L1_DOMAIN, AGENT_TYPES, APPROVE_AGENT_TYPES,
  };
});
