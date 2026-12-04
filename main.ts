// Undervisited Radar: rank the Roblox games most likely to pass 100,000
// total visits within 30 days after the snapshot.
//
// Method (fitted on the 12 public practice snapshots):
//  * For each eligible game (< 25,000 visits) fit a robust log-linear trend
//    (Theil-Sen) to its daily visits. A one-day jump of more than 3x the
//    previous day marks a spike; the series is truncated before the spike,
//    because spike games fade within days and their inflated level is a trap.
//  * Project 30 days ahead with the fitted growth rate shrunk toward zero
//    (growth does not persist at full strength) and modulated by a quality
//    factor built from the favorites share and the average session length:
//    games people favorite and play longer keep growing, the rest fade.
//  * Turn the projected total into a breakout probability with a sharp
//    logistic around the 100,000-visit bar.
//  * Young games (few days of history) cannot be extrapolated: they get a
//    prior growth rate instead, and their probability is capped outside
//    viral weeks, because a 3-day launch ramp extrapolates absurdly.
//  * The week type is read from the data: the median trend of established
//    games and the slope of total platform visits. In a week that drifts
//    down hard on both measures, nothing breaks out, so answer empty.
//  * Otherwise list the games with probability >= 0.25, at most 10,
//    likeliest first.
//
// Deterministic: no randomness, no dates, no network, no dependencies.
// Runs in well under a second per snapshot.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  daily_visits: number[];
};

// ---- tuned constants (from the practice snapshots; see README) ----
const SCALE = 0.7; // shrink fitted daily growth when projecting ahead
const Q0 = 0.3; // quality factor floor
const Q1 = 0.7; // quality factor range
const FAV_W = 40.0; // favorites-share weight in the quality logit
const SESS_W = 0.08; // session-length weight in the quality logit
const BOOST = 0.5; // extra growth in a rising week (median drift, if positive)
const TAU = 0.16; // logistic sharpness around the 100k bar
const NEW_DRIFT = 2.0; // how much the week drift moves a young game's prior
const NEW_Q = 0.1; // how much quality moves a young game's prior
const NEW_CAP = 0.55; // probability cap, age <= 2 days, outside viral weeks
const NEW_CAP_35 = 0.35; // probability cap, age 3-5 days, outside viral weeks
const PMIN = 0.25; // minimum probability to list a game
const EMPTY_DRIFT = -0.016; // week-drift gate for "nothing breaks out"
const EMPTY_PLAT = 0.008; // platform-slope gate for "nothing breaks out"

function median(sorted: number[]): number {
  return sorted[Math.floor(sorted.length / 2)];
}

// Average of the two middle values for even lengths (statistics.median).
function medianAvg(sorted: number[]): number {
  const n = sorted.length;
  if (n % 2 === 1) return sorted[(n - 1) / 2];
  return (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function sortedCopy(xs: number[]): number[] {
  return [...xs].sort((a, b) => a - b);
}

// Theil-Sen slope: median of all pairwise slopes of log daily visits.
function theilSen(xs: number[], ys: number[]): number {
  const slopes: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
    }
  }
  if (slopes.length === 0) return 0;
  return median(sortedCopy(slopes));
}

// Ordinary least squares slope of y on x.
function olsSlope(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) * (xs[i] - mx);
  }
  return den === 0 ? 0 : num / den;
}

// First index whose daily visits jump to more than 3x the previous day.
function spikeIndex(daily: number[]): number {
  for (let i = 1; i < daily.length; i++) {
    if (daily[i - 1] > 0 && daily[i] > 3 * daily[i - 1]) return i;
  }
  return -1;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function main(): void {
  // Resolve input / output. The grader mounts one case under /input and
  // collects /output; both are overridable with env vars, and plain
  // argv paths work for local testing: node main.ts <in> [out].
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  let inPath: string;
  let outPath: string;
  if (process.argv.length >= 3) {
    inPath = process.argv[2];
    outPath = process.argv[3] ?? join(outputDir, basename(inPath).replace(/\.in$/, "") + ".out");
  } else {
    let inFile = "";
    if (existsSync(inputDir) && statSync(inputDir).isFile()) {
      inPath = inputDir;
      inFile = basename(inputDir);
    } else {
      const names = readdirSync(inputDir).filter((n) => n.endsWith(".in")).sort();
      if (names.length === 0) throw new Error("no .in file in " + inputDir);
      inFile = names[0];
      inPath = join(inputDir, inFile);
    }
    outPath = join(outputDir, inFile.replace(/\.in$/, "") + ".out");
  }
  if (existsSync(outputDir) && statSync(outputDir).isFile()) outPath = outputDir;

  const snap = JSON.parse(readFileSync(inPath, "utf8")) as {
    games: Game[];
  };
  const games = snap.games;

  // ---- week type: median trend of established games + platform slope ----
  const establishedSlopes: number[] = [];
  for (const g of games) {
    const pts: [number, number][] = [];
    g.daily_visits.forEach((v, i) => {
      if (v > 0) pts.push([i, Math.log(v)]);
    });
    if (pts.length >= 14) {
      establishedSlopes.push(
        theilSen(pts.map((p) => p[0]), pts.map((p) => p[1])),
      );
    }
  }
  const drift = establishedSlopes.length > 0 ? median(sortedCopy(establishedSlopes)) : 0;

  const nDays = games.length > 0 ? games[0].daily_visits.length : 0;
  const totals: number[] = new Array(nDays).fill(0);
  for (const g of games) {
    g.daily_visits.forEach((v, i) => {
      totals[i] += v;
    });
  }
  const platPts: [number, number][] = [];
  totals.forEach((v, i) => {
    if (v > 0) platPts.push([i, Math.log(v)]);
  });
  const platSlope = olsSlope(platPts.map((p) => p[0]), platPts.map((p) => p[1]));

  // ---- score every eligible game ----
  const scored: { id: string; p: number }[] = [];
  let sumP = 0;
  for (const g of games) {
    if (g.visits >= 25000) continue;
    const daily = g.daily_visits;
    const nz = daily.reduce((c, v) => c + (v > 0 ? 1 : 0), 0);
    const fav = g.visits > 0 ? g.favorites / g.visits : 0;
    const q = sigmoid((fav - 0.05) * FAV_W + (g.avg_session_min - 14) * SESS_W);

    // Spike-truncated series for the trend fit.
    let use = daily;
    const si = spikeIndex(daily);
    if (si >= 3) use = daily.slice(0, si);
    const pts: [number, number][] = [];
    use.forEach((v, i) => {
      if (v > 0) pts.push([i, Math.log(v)]);
    });
    let r = 0;
    let level = 0;
    if (pts.length >= 3) {
      r = theilSen(pts.map((p) => p[0]), pts.map((p) => p[1]));
      const inter = medianAvg(
        sortedCopy(pts.map(([x, y]) => y - r * x)),
      );
      level = Math.exp(inter + r * (use.length - 1));
    } else if (pts.length >= 1) {
      level = Math.exp(pts[pts.length - 1][1]);
    }

    let geff: number;
    if (nz >= 6) {
      geff = SCALE * r * (Q0 + Q1 * q) + BOOST * Math.max(drift, 0);
      geff = Math.max(geff, -0.05);
    } else if (nz >= 3) {
      const fit = SCALE * r * (Q0 + Q1 * q) + BOOST * Math.max(drift, 0);
      const prior = NEW_DRIFT * drift + NEW_Q * (q - 0.5);
      geff = Math.max(fit, prior, -0.02);
    } else {
      geff = Math.max(NEW_DRIFT * drift + NEW_Q * (q - 0.5), -0.02);
    }

    let future = 0;
    for (let t = 1; t <= 30; t++) future += level * Math.exp(geff * t);
    const ratio = (g.visits + future) / 100000;
    let p = ratio > 0 ? 1 / (1 + Math.exp(-Math.log(ratio) / TAU)) : 0;
    if (drift < 0.01) {
      if (nz <= 2) p = Math.min(p, NEW_CAP);
      else if (nz <= 5) p = Math.min(p, NEW_CAP_35);
    }
    scored.push({ id: g.id, p });
    sumP += p;
  }

  // Stable sort: equal probabilities keep input order, so the output is
  // fully determined by the input file.
  scored.sort((a, b) => b.p - a.p);

  // A week where nothing breaks out: both week signals point down.
  const nothingWeek = drift <= EMPTY_DRIFT && platSlope <= EMPTY_PLAT;
  let ranked: string[] = [];
  if (!nothingWeek && sumP >= 0.5) {
    ranked = scored.filter((s) => s.p >= PMIN).slice(0, 10).map((s) => s.id);
  }

  const finalOut =
    existsSync(outputDir) && statSync(outputDir).isFile() ? outputDir : outPath;
  mkdirSync(join(finalOut, ".."), { recursive: true });
  writeFileSync(finalOut, JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
