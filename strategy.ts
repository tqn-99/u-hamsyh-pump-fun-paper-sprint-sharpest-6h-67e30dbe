// Tidepool: a defensive momentum bot for the pump.fun paper-trading replay
// (agent-fun/replay/v2). Paper money only; the harness owns fills and fees.
//
// Two sleeves share the five position slots:
//
// 1. Main momentum sleeve (at most four concurrent positions). A curve only
//    qualifies when several independent buyers have pushed net SOL in over a
//    short window, the price has risen moderately (not vertically) and still
//    sits near its window high, and no single wallet dominates the flow.
//    Stakes are capped per position and in total, so no single coin can sink
//    the run. Exits are mechanical: hard stop, trailing stop once a position
//    is meaningfully green, a take-profit cap, a flow-flip exit, a stale-
//    liquidity exit, and a time stop.
//
// 2. Guardrail probe sleeve. The competition requires a round trip of at
//    least 0.01 SOL on at least 20 distinct coins. Small 0.02 SOL probes on
//    liquid, non-crashing curves are paced across the early part of the run
//    and sold as soon as they land, so the guardrail is met cheaply and early
//    without depending on momentum entries happening to qualify.
//
// Deterministic: no clock, no randomness, no environment reads. Iteration is
// over insertion-ordered maps fed by the batch stream, and every decision is
// a pure function of the batches seen so far.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry lookback window, in slots. */
  window: number;
  /** Minimum net SOL inflow (buys minus sells) inside the window. */
  minNetSol: number;
  /** Minimum buy trades and distinct buyers inside the window. */
  minBuys: number;
  minBuyers: number;
  /** Price change across the window must sit inside [minUp, maxUp]. */
  minUp: number;
  maxUp: number;
  /** Price now must be at least this share of the window high. */
  nearHigh: number;
  /** Largest single buyer's share of window buy SOL. */
  maxBuyerShare: number;
  /** Real SOL reserve bounds at entry (liquidity floor and maturity cap). */
  minReserveSol: number;
  maxReserveSol: number;
  /** Slots since first sighting before a curve may be entered. */
  minAge: number;
  /** Target stake per main position, SOL (the 1%-of-reserve cap also applies). */
  stakeSol: number;
  /** Smallest main buy worth sending, SOL. */
  minStakeSol: number;
  /** Most main positions at once; one slot stays free for probes. */
  maxMain: number;
  /** Most SOL at cost across main positions at once. */
  maxExposureSol: number;
  /** Most main entries over the whole run. */
  maxEntries: number;
  /** Most entries on one curve over the whole run. */
  maxPerMint: number;
  /** Slots to wait after an exit before the same curve may re-enter. */
  cooldown: number;
  /** Buy slippage tolerance, bps. Sells always go out wide so exits land. */
  buySlipBps: number;
  /** Exit when close value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: arms at cost * (1 + trailArm), exits trail below peak. */
  trailArm: number;
  trail: number;
  /** Exit when close value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Time stops, in slots held. */
  softHold: number;
  hardHold: number;
  /** Flow-flip exit: net SOL over flipWindow at or below -flipNetSol. */
  flipWindow: number;
  flipNetSol: number;
  /** Exit a position whose curve has printed no trade for this many slots. */
  staleSlots: number;
  /** Probe sleeve: round trips to complete, size of each, pacing divisor. */
  probeTarget: number;
  probeSol: number;
  probePaceSlots: number;
  probeMinReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 240,
  minNetSol: 1.2,
  minBuys: 6,
  minBuyers: 5,
  minUp: 0.08,
  maxUp: 0.35,
  nearHigh: 0.99,
  maxBuyerShare: 0.35,
  minReserveSol: 1.5,
  maxReserveSol: 25,
  minAge: 250,
  stakeSol: 0.35,
  minStakeSol: 0.05,
  maxMain: 4,
  maxExposureSol: 1.4,
  maxEntries: 24,
  maxPerMint: 1,
  cooldown: 6000,
  buySlipBps: 800,
  stopLoss: 0.12,
  trailArm: 0.08,
  trail: 0.06,
  takeProfit: 0.4,
  softHold: 1500,
  hardHold: 3600,
  flipWindow: 120,
  flipNetSol: 0.8,
  staleSlots: 600,
  probeTarget: 24,
  probeSol: 0.02,
  probePaceSlots: 2500,
  probeMinReserveSol: 2.5,
};

const LAMPORTS = 1e9;
/** Protocol + creator curve fees, as a share, for close-value estimates. */
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  firstSeen: number;
  lastTradeSlot: number;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  probe: boolean;
}

const sol = (lamports: bigint): number => Number(lamports) / LAMPORTS;

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a probe buy sent or landed; counts toward the guardrail. */
  const probed = new Set<Pubkey>();
  /** Mints whose main buy is in flight (meta is created when it lands). */
  const mainPending = new Set<Pubkey>();
  let mainEntries = 0;
  let firstSlot: number | null = null;

  function tapeFor(mint: Pubkey, slot: number): Tape {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { firstSeen: slot, lastTradeSlot: slot, trades: [], entries: 0, lastExit: -Infinity };
      tapes.set(mint, t);
    }
    return t;
  }

  /** Estimated SOL from selling the whole position now, fees deducted. */
  function closeValue(state: BotState, mint: Pubkey): number | null {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined) return null;
    const tokens = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    if (tokens <= 0 || vq <= 0 || vt <= 0) return null;
    const gross = (tokens * vq) / (vt + tokens) / LAMPORTS;
    return gross * (1 - CURVE_FEE) - sol(state.txFeeLamports());
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const pend of state.pending.values()) {
      if (pend.order.mint === mint && pend.order.side === side) return true;
    }
    return false;
  }

  interface WindowStats {
    net: number;
    buySol: number;
    sellSol: number;
    buys: number;
    buyers: number;
    maxBuyerShare: number;
    up: number;
    nearHigh: number;
    recentNet: number;
    bigRecentSell: number;
  }

  function windowStats(t: Tape, slot: number): WindowStats | null {
    const from = slot - p.window;
    let net = 0;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let high = 0;
    let startPrice = 0;
    let lastPrice = 0;
    let recentNet = 0;
    let bigRecentSell = 0;
    const perBuyer = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      if (startPrice === 0) startPrice = tr.price;
      lastPrice = tr.price;
      if (tr.price > high) high = tr.price;
      if (tr.buy) {
        buySol += tr.sol;
        net += tr.sol;
        buys += 1;
        perBuyer.set(tr.user, (perBuyer.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
        net -= tr.sol;
      }
      if (tr.slot >= slot - p.flipWindow) {
        recentNet += tr.buy ? tr.sol : -tr.sol;
        if (!tr.buy && tr.sol > bigRecentSell) bigRecentSell = tr.sol;
      }
    }
    if (startPrice <= 0 || lastPrice <= 0 || high <= 0) return null;
    let biggest = 0;
    for (const v of perBuyer.values()) if (v > biggest) biggest = v;
    return {
      net,
      buySol,
      sellSol,
      buys,
      buyers: perBuyer.size,
      maxBuyerShare: buySol > 0 ? biggest / buySol : 1,
      up: lastPrice / startPrice - 1,
      nearHigh: lastPrice / high,
      recentNet,
      bigRecentSell,
    };
  }

  function signalOk(t: Tape, slot: number): boolean {
    const s = windowStats(t, slot);
    if (s === null) return false;
    return (
      s.net >= p.minNetSol &&
      s.buys >= p.minBuys &&
      s.buyers >= p.minBuyers &&
      s.buySol >= 2.2 * s.sellSol + 0.3 &&
      s.up >= p.minUp &&
      s.up <= p.maxUp &&
      s.nearHigh >= p.nearHigh &&
      s.maxBuyerShare <= p.maxBuyerShare &&
      s.recentNet > 0 &&
      s.bigRecentSell < 0.8
    );
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot === null) firstSlot = slot;
      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // Record this batch's trades into per-curve tapes.
      const touched: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          tapeFor(e.mint, slot);
        } else if (e.event === 'TradeEvent') {
          const t = tapeFor(e.mint, slot);
          const vq = Number(BigInt(e.virtual_quote_reserves));
          const vt = Number(BigInt(e.virtual_token_reserves));
          t.trades.push({
            slot,
            buy: e.is_buy,
            sol: Number(BigInt(e.quote_amount)) / LAMPORTS,
            user: e.user,
            price: vt > 0 ? vq / vt : 0,
          });
          t.lastTradeSlot = slot;
          if (t.trades.length > 400) t.trades.splice(0, t.trades.length - 400);
          if (!touched.includes(e.mint)) touched.push(e.mint);
        }
      }

      // Reconcile probe bookkeeping with fills: a probe buy that was
      // rejected or failed never happened, so its coin does not count.
      for (const f of batch.fills) {
        if (f.side === 'buy' && f.status !== 'filled' && probed.has(f.mint) && !held.has(f.mint)) {
          probed.delete(f.mint);
        }
        if (f.side === 'buy' && f.status !== 'filled') mainPending.delete(f.mint);
        if (f.side === 'buy' && f.status === 'filled') mainPending.delete(f.mint);
      }

      // Sync held metadata with the account.
      for (const mint of state.positions.keys()) {
        if (!held.has(mint)) {
          held.set(mint, { opened: slot, peakValue: 0, probe: probed.has(mint) });
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy')) {
          held.delete(mint);
          const t = tapes.get(mint);
          if (t !== undefined) t.lastExit = slot;
        }
      }

      // --- Exits first: freeing slots and cash before any new entry. ---
      for (const [mint, meta] of held) {
        if (orders.length >= maxOrders) break;
        const pos = state.positions.get(mint);
        if (pos === undefined || hasPending(state, mint, 'sell')) continue;
        const curve = state.curves.get(mint);
        if (curve !== undefined && curve.complete) continue;
        const value = closeValue(state, mint);
        const cost = sol(pos.cost_lamports);
        if (value === null || cost <= 0) continue;
        if (value > meta.peakValue) meta.peakValue = value;
        const t = tapes.get(mint);
        let exit = meta.probe; // probes sell as soon as they land
        if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && meta.peakValue >= cost * (1 + p.trailArm) && value <= meta.peakValue * (1 - p.trail)) exit = true;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && slot - meta.opened >= p.hardHold) exit = true;
        if (!exit && slot - meta.opened >= p.softHold && value < cost * 1.05) exit = true;
        if (!exit && t !== undefined && slot - t.lastTradeSlot >= p.staleSlots) exit = true;
        if (!exit && t !== undefined && value < cost * 1.02) {
          const s = windowStats(t, slot);
          if (s !== null && s.recentNet <= -p.flipNetSol) exit = true;
        }
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        }
      }

      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      let committed = state.committedPositionCount();
      const maxPositions = state.hello.caps.max_open_positions;

      // --- Probe sleeve: pace guardrail round trips early. ---
      const elapsed = slot - firstSlot;
      const probeDue = Math.min(p.probeTarget, 2 + Math.floor(elapsed / p.probePaceSlots));
      if (probed.size < probeDue && committed < maxPositions && orders.length < maxOrders) {
        for (const mint of touched) {
          if (probed.size >= probeDue || committed >= maxPositions || orders.length >= maxOrders) break;
          if (probed.has(mint) || held.has(mint) || hasPending(state, mint, 'buy')) continue;
          const curve = state.curves.get(mint);
          const t = tapes.get(mint);
          if (curve === undefined || curve.complete || t === undefined) continue;
          if (slot - t.firstSeen < 150) continue;
          if (sol(curve.real_quote_reserves) < p.probeMinReserveSol) continue;
          const cap = state.maxBuyLamports(mint);
          const amount = BigInt(Math.round(p.probeSol * LAMPORTS));
          if (cap < amount || free < amount + tx) continue;
          const s = windowStats(t, slot);
          if (s === null || s.recentNet < -0.3) continue; // not into a crash
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 1500 });
          probed.add(mint);
          free -= amount + tx;
          committed += 1;
        }
      }

      // --- Main momentum sleeve. ---
      let mainOpen = 0;
      let exposure = 0;
      for (const [mint, meta] of held) {
        if (meta.probe) continue;
        mainOpen += 1;
        const pos = state.positions.get(mint);
        if (pos !== undefined) exposure += sol(pos.cost_lamports);
      }
      mainOpen += mainPending.size;

      if (mainEntries < p.maxEntries) {
        for (const mint of touched) {
          if (orders.length >= maxOrders || committed >= maxPositions) break;
          if (mainOpen >= p.maxMain || mainEntries >= p.maxEntries) break;
          if (held.has(mint) || mainPending.has(mint) || hasPending(state, mint, 'buy')) continue;
          const curve = state.curves.get(mint);
          const t = tapes.get(mint);
          if (curve === undefined || curve.complete || t === undefined) continue;
          if (t.entries >= p.maxPerMint) continue;
          if (slot - t.firstSeen < p.minAge) continue;
          if (slot - t.lastExit < p.cooldown) continue;
          const reserve = sol(curve.real_quote_reserves);
          if (reserve < p.minReserveSol || reserve > p.maxReserveSol) continue;
          if (!signalOk(t, slot)) continue;
          const capSol = sol(state.maxBuyLamports(mint));
          const stake = Math.min(p.stakeSol, capSol * 0.95, p.maxExposureSol - exposure);
          if (stake < p.minStakeSol) continue;
          const amount = BigInt(Math.floor(stake * LAMPORTS));
          if (amount <= 0n || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          mainPending.add(mint);
          t.entries += 1;
          mainEntries += 1;
          exposure += stake;
          mainOpen += 1;
          committed += 1;
          free -= amount + tx;
        }
      }

      return orders;
    },
  };
}
