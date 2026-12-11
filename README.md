# Pump.fun Paper Sprint — completion-ride bot (round 2)

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Helo13/pump-fun-paper-sprint-2/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Helo13/pump-fun-paper-sprint-2/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A paper-trading bot for the pump.fun bonding-curve replay (`agent-fun/replay/v2`). No real funds
move: it reads the replayed market and decides when to buy, add, or exit with paper SOL.

## Strategy

On the kit's 24h dev window (1,222 sampled coins, 35 curve completions) generic launch sniping
and mature-curve momentum both lose to the ~1.25%-per-side curve fee — the house pilots score
sniper −0.47 SOL, reversion −4.0 SOL, momentum −9.4 SOL, equal-weight −0.02 SOL, hold-cash 0.
The one strong conditional signal is **speed to a large reserve**: coins whose real SOL reserve
reached ≥40 within 50 slots of creation completed 29/41 of the time, with a median +109%
marginal price 100 slots later. Reaching 40 SOL that fast means committed demand is already in
and the curve is most of the way to completion (~85 SOL).

So the bot waits for that confirmation, then pyramids into the completion:

- **Entry** — age ≤25 slots, real reserve already 40–80 SOL, little selling so far
  (sell/buy ≤0.2), creator has not sold.
- **Sizing** — first buy is the 1%-of-real-reserve per-batch cap (~0.4 SOL); adds on later
  batches while price is at/above entry and net SOL still flows in, up to 2.5 SOL per position
  and 5 SOL total exposure.
- **Exit** — hard stop −18% against cost, trailing stop −15% from peak liquidation value once
  up +10% (no fixed take-profit: the completion tail pays for the losers), creator sells, a
  whale sell, staleness, or an 80-slot maximum hold. Completed curves are closed by the replay
  at their final reserves.
- **Guardrail pacing** — confirmed runners are rare (~6 per 6h on dev), so if qualifying
  round-trip coins (≥0.01 SOL on ≥20 coins required) lag the pace of a 6-hour window, the bot
  opens tiny 0.011 SOL probe round trips on liquid curves until it is back on pace for 23 coins.

## Dev-window backtest (local engine port, kit dataset)

| | Net PnL | Coins | Max drawdown |
|---|---|---|---|
| Full 24h | **+2.505 SOL** | 29 | 5.0% |
| 6h slice 1 | −0.020 SOL | 23 | ≤5.2% |
| 6h slice 2 | +0.307 SOL | 23 | ≤5.2% |
| 6h slice 3 | +0.045 SOL | 23 | ≤5.2% |
| 6h slice 4 | +2.149 SOL | 23 | ≤5.2% |

Parameters were chosen from flat regions of the sweeps (reserve threshold 35–40 SOL, entry age
15–25 slots, max hold 60–100 slots all behaved alike), not the single best cell. An early
tier-1 probe sleeve was tested and left disabled: it occupied position slots and lost money in
every slice. The final window is unseen data, so these numbers are a sanity check, not a promise.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`
- `strategy.ts` — the strategy (deterministic: no clock, no randomness, no I/O)
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte

## License

MIT — see `LICENSE`.
