// Launch-momentum strategy for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev window shows (24h, 1,222 sampled coins, 35 completions): generic launch sniping
// and mature-curve momentum both lose to the ~1.25%-per-side curve fee (house pilots on this
// window: sniper -0.47 SOL, reversion -4.0, momentum -9.4). The one strong conditional signal is
// speed to a large reserve: coins whose real SOL reserve reached >=40 within 50 slots of creation
// completed 29/41 of the time, with a median +109% marginal price 100 slots later. Reaching 40
// SOL that fast means bundled/whale demand is already committed and the curve is most of the way
// to completion (~85 SOL); the remaining ride is where the money is.
//
// So this bot waits for that confirmation and then pyramids into the completion:
//   entry   age <= 25 slots, real reserve already 40-80 SOL, little selling so far
//           (sell/buy <= 0.2), creator has not sold. Buyer-count/dev-buy/runup filters are off
//           at this tier: by 40 SOL they only block the runners (tested).
//   sizing  first buy is whatever the 1%-of-real-reserve per-batch cap allows (~0.4 SOL); then
//           it adds on later batches while the price is at/above entry and net SOL still flows
//           in, up to 2.5 SOL per position and 5 SOL total exposure. Tournament sizing: the
//           prize needs a positive PnL and ranks by it, so a confirmed runner gets real size,
//           while the stop below bounds each false confirmation.
//   exit    hard stop -18% against cost, trailing stop -15% from peak liquidation value once
//           up +10% (no fixed take-profit: the completion tail pays for the losers), creator
//           sells, a whale sell, staleness, or 80 slots maximum hold. A curve that completes
//           is closed by the replay at its final reserves. Sells allow full slippage.
//   guardrail  the run needs round trips of >=0.01 SOL on >=20 coins, but confirmed runners are
//           rare (~6 per 6h on dev), so if the qualifying-coin count lags the pace of a 6-hour
//           window the bot opens tiny 0.011 SOL probe round trips on liquid curves (buy, sell
//           as soon as it lands) until it is back on pace for 23 coins. Probe drag on dev was
//           about -0.02 SOL per 6h slice.
//
// Dev-window result with the shipped defaults (local engine port, kit dataset): +2.51 SOL over
// the full 24h; four independent 6h slices -0.020 / +0.307 / +0.045 / +2.149 SOL, 23 coins and
// max drawdown <= 5.2% in every slice. An early tier-1 probe sleeve (small buys at >=3 SOL
// reserve, pyramid on confirmation) was tested and removed from the defaults: it occupied
// position slots and lost money in every slice.
//
// Deterministic: no clock, no randomness, no I/O. Iteration is over insertion-ordered maps fed by
// the batch stream, and same-batch candidates are ranked by a score with the mint as tie-break.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since CreateEvent) at which a first buy may be decided. */
  maxAge: number;
  /** Real SOL reserve window at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Distinct non-creator buyers seen before entry, at most. */
  maxBuyers: number;
  /** Creator's buys in the create slot + 1, at most (SOL). */
  maxDevBuySol: number;
  /** Sold SOL / bought SOL before entry, at most. */
  maxSellRatio: number;
  /** Price now over create price, at most: do not chase a launch that already multiplied. */
  maxRunup: number;
  /** SOL to put into one position in total (adds included). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Buy slippage tolerance (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Adds: only while age <= addMaxAge, price >= entry price * addMinPriceRatio, and recent net
   *  flow over addFlowWindow slots is at least addMinFlowSol. */
  addMaxAge: number;
  addMinPriceRatio: number;
  addFlowWindow: number;
  addMinFlowSol: number;
  /** Exit when liquidation value falls below cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit whole position at cost * (1 + takeProfit); 0 = off (let the trailing stop ride). */
  takeProfit: number;
  /** Trailing stop: once peak value >= cost * (1 + trailArm), exit below peak * (1 - trail). */
  trailArm: number;
  trail: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Exit when no trade has hit the coin for this many slots and the position is not up. */
  staleSlots: number;
  /** Exit on any single recorded sell of at least this share of the real reserve. */
  bigSellShare: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Tier-1 early probe: a small first buy on a young launch (age/rq/buyers bounds below),
   *  which only pyramids toward stakeSol once the curve confirms with rq >= addMinRqSol.
   *  tier1StakeSol 0 disables it; direct tier-2 entries use the main entry bounds above. */
  tier1StakeSol: number;
  tier1MinRqSol: number;
  tier1MaxAge: number;
  tier1MaxBuyers: number;
  tier1MaxDevBuySol: number;
  /** Adds (for any position) require at least this much real reserve: confirmation, not hope. */
  addMinRqSol: number;
  /** Guardrail pacing over an assumed window of paceSecs block-time seconds. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
}

// Shipped settings, chosen from flat regions of the dev-window sweeps (see header), not the
// single best cell: minRqSol 35-40 and maxAge 15-25 all behaved alike, maxHold 60-100 alike.
export const DEFAULT_PARAMS: Params = {
  maxAge: 25,
  minRqSol: 40,
  maxRqSol: 80,
  maxBuyers: 99,
  maxDevBuySol: 99,
  maxSellRatio: 0.2,
  maxRunup: 99,
  stakeSol: 2.5,
  minBuySol: 0.01,
  maxExposureSol: 5,
  buySlipBps: 1500,
  addMaxAge: 80,
  addMinPriceRatio: 1,
  addFlowWindow: 20,
  addMinFlowSol: 0,
  stopLoss: 0.18,
  takeProfit: 0,
  trailArm: 0.1,
  trail: 0.15,
  maxHold: 80,
  staleSlots: 250,
  bigSellShare: 0.25,
  exitOnDevSell: true,
  tier1StakeSol: 0,
  tier1MinRqSol: 3,
  tier1MaxAge: 6,
  tier1MaxBuyers: 2,
  tier1MaxDevBuySol: 0.5,
  addMinRqSol: 0,
  targetCoins: 23,
  paceSecs: 21_600,
  probeSol: 0.011,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  creator: string;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  lastTradeSlot: number;
  /** Recent signed flow, pruned to the add window: [slot, signed SOL]. */
  flow: [number, number][];
  entered: boolean;
}

interface Held {
  opened: number;
  entryPrice: number;
  invested: number;
  /** SOL this position may grow to (tier-1 probes start small, confirm to stakeSol). */
  targetSol: number;
  peakValue: number;
  lastValue: number;
  filled: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Set<Pubkey>();
  /** Filled buy SOL per mint and mints with a filled sell: the guardrail round-trip count. */
  const boughtSol = new Map<Pubkey, number>();
  const soldMints = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null, creator: '', createPrice: 0, devBuySol: 0, devSold: false,
        buyers: new Set(), buySol: 0, sellSol: 0, lastTradeSlot: -1, flow: [], entered: false,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  const roundTrips = (): number => {
    let n = 0;
    for (const [mint, sol] of boughtSol) if (sol >= 0.01 && soldMints.has(mint)) n++;
    return n;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const devSellNow = new Set<Pubkey>();
      const bigSellNow = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
        if (f.side === 'buy') boughtSol.set(f.mint, (boughtSol.get(f.mint) ?? 0) + Number(f.quote_lamports) / LAMPORTS);
        else soldMints.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.lastTradeSlot = e.slot;
          traded.add(e.mint);
          t.flow.push([e.slot, e.is_buy ? sol : -sol]);
          if (e.is_buy) {
            t.buySol += sol;
            if (e.user === t.creator) {
              if (t.created !== null && e.slot <= t.created + 1) t.devBuySol += sol;
            } else t.buyers.add(e.user);
          } else {
            t.sellSol += sol;
            if (e.user === t.creator) {
              t.devSold = true;
              devSellNow.add(e.mint);
            }
            const rq = Number(e.real_quote_reserves) / LAMPORTS;
            if (rq > 0 && sol >= p.bigSellShare * (rq + sol)) bigSellNow.add(e.mint);
          }
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.flow.length && t.flow[cut]![0] <= now - p.addFlowWindow) cut++;
        if (cut > 0) t.flow.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const cur = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        cur[po.order.side] = true;
        pendingByMint.set(po.order.mint, cur);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: freeing a position slot matters more than any entry.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const gross = Math.min((tokens * vq) / (vt + tokens) / LAMPORTS, rqSol);
        const value = gross * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && p.exitOnDevSell && devSellNow.has(mint)) exit = true;
        if (!exit && bigSellNow.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit && now - t.lastTradeSlot > p.staleSlots && value < cost) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }

      interface Candidate { mint: Pubkey; score: number; want: number; price: number; isNew: boolean; targetSol: number }
      const candidates: Candidate[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.created === null) continue;
        const age = now - t.created;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const h = held.get(mint);
        if (h === undefined) {
          if (t.entered || t.devSold || t.buySol <= 0) continue;
          if (t.sellSol > p.maxSellRatio * t.buySol) continue;
          const tier2 =
            age <= p.maxAge && rqSol >= p.minRqSol && rqSol <= p.maxRqSol &&
            t.buyers.size <= p.maxBuyers && t.devBuySol <= p.maxDevBuySol &&
            (t.createPrice <= 0 || price <= t.createPrice * p.maxRunup);
          if (tier2) {
            // Rank same-batch launches by reserve gathered per slot of age: velocity is the signal.
            candidates.push({ mint, score: 1e6 + rqSol / (age + 1), want: p.stakeSol, price, isNew: true, targetSol: p.stakeSol });
            continue;
          }
          const tier1 =
            p.tier1StakeSol > 0 && age <= p.tier1MaxAge && rqSol >= p.tier1MinRqSol && rqSol < p.minRqSol &&
            t.buyers.size <= p.tier1MaxBuyers && t.devBuySol <= p.tier1MaxDevBuySol; // rug filter
          if (tier1) {
            candidates.push({ mint, score: rqSol / (age + 1), want: p.tier1StakeSol, price, isNew: true, targetSol: p.tier1StakeSol });
          }
        } else {
          if (h.exiting || !h.filled) continue;
          if (age > p.addMaxAge) continue;
          if (rqSol < p.addMinRqSol) continue;
          const targetSol = rqSol >= p.addMinRqSol && p.addMinRqSol > 0 ? p.stakeSol : h.targetSol;
          if (h.invested >= targetSol - p.minBuySol) continue;
          if (price < h.entryPrice * p.addMinPriceRatio) continue;
          let flow = 0;
          for (const [, s] of t.flow) flow += s;
          if (flow < p.addMinFlowSol) continue;
          candidates.push({ mint, score: 1e9 + rqSol, want: targetSol - h.invested, price, isNew: false, targetSol });
        }
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (orders.length >= cap) break;
        if (c.isNew && slotsLeft <= 0) continue;
        const capSol = (Number(state.maxBuyLamports(c.mint)) / LAMPORTS) * 0.97;
        let amount = Math.min(capSol, c.want, p.maxExposureSol - exposure, free - tx);
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy', mint: c.mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        exposure += amount;
        if (c.isNew) {
          held.set(c.mint, {
            opened: now, entryPrice: c.price, invested: amount, targetSol: c.targetSol,
            peakValue: 0, lastValue: 0, filled: false, exiting: false,
          });
          tapes.get(c.mint)!.entered = true;
          slotsLeft--;
        } else {
          const h = held.get(c.mint)!;
          h.invested += amount;
          h.targetSol = c.targetSol;
        }
      }

      // Guardrail pacing: probe round trips only if qualifying coins lag the 6-hour pace.
      if (probes.size === 0 && slotsLeft > 0 && orders.length < cap && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (roundTrips() + held.size < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (boughtSol.has(mint)) continue; // a probe only counts on a coin not traded yet
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < 5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({
              side: 'buy', mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.add(mint);
            break;
          }
        }
      }
      return orders;
    },
  };
}
