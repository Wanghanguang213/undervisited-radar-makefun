# Undervisited Radar — Rank the Next Roblox Breakout

A Node 22 program (`main.ts`, no dependencies) that reads one snapshot of
Roblox game records and writes a ranked shortlist (at most 10 ids) of the
eligible games (< 25,000 visits) most likely to pass 100,000 total visits
within the 30 days after the snapshot.

## Run

The grader mounts one case at `/input/<id>.in` and collects
`/output/<id>.out` (overridable with `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR`):

```
node main.ts
```

Local testing with explicit paths also works:

```
node main.ts examples/input/p01.in /tmp/p01.out
```

## Method

1. **Robust trend.** For each game, fit a Theil–Sen log-linear trend to its
   daily visits. A day that jumps to more than 3× the previous day marks a
   spike; the series is truncated before the spike, because spike games
   fade within days and their inflated level is a trap. (In the practice
   data no true breakout ever jumps more than 2.43× day-to-day.)
2. **Projection.** Project 30 days ahead with the fitted daily growth
   shrunk by 0.7 (growth does not persist at full strength) and modulated
   by a quality factor from the favorites share and the average session
   length — games people favorite and play longer keep growing, the rest
   fade. A rising week (positive median drift) adds a small boost.
3. **Probability.** Turn the projected total into a breakout probability
   with a sharp logistic (τ = 0.16) around the 100,000-visit bar.
4. **Young games.** Games with ≤ 5 days of history cannot be extrapolated:
   they get a prior growth rate driven by the week drift and quality, and
   their probability is capped outside viral weeks (0.55 for ≤ 2 days,
   0.35 for 3–5 days), because a 3-day launch ramp extrapolates absurdly.
5. **Empty weeks.** The week type is read from the data: the median trend
   of established games and the slope of total platform visits. When both
   point down hard (drift ≤ −0.016 and platform slope ≤ 0.008), nothing
   breaks out, so the answer is the empty list.
6. **List.** Otherwise list games with probability ≥ 0.25, at most 10,
   likeliest first.

Deterministic: no randomness, no network, no clock. Runs in ~0.1 s per
snapshot locally, far inside the 2 s cap.

## Practice results (official checker)

13/13 cases pass (100/100 dev points):

| case | score | case | score |
| ---- | ----- | ---- | ----- |
| ex1  | 1.00  | p07  | 0.79  |
| p01  | 0.47  | p08  | 0.86  |
| p02  | 0.77  | p09  | 0.64  |
| p03  | 0.64  | p10  | 1.00 (empty) |
| p04  | 0.55  | p11  | 1.00 (empty) |
| p05  | 0.55  | p12  | 1.00 (empty) |
| p06  | 0.45  |      |       |

(Bar: ex1 needs 1.0, p01–p12 need ≥ 0.4.)

## Known limits

- A few breakouts are flat at the snapshot and only start rising inside
  the 30 days after it; nothing in the snapshot shows that, so they are
  missed by design.
- New launches are high-variance: in quiet weeks a new game can explode
  or collapse with little visible difference, so young games are capped
  rather than trusted.
