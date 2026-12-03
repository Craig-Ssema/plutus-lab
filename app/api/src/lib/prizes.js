// Prize pool maths for competitions. Pure functions only, so payouts can be checked by
// reading the code and by tests. Money is moved elsewhere (credits.js).

/** Money is handled in integer cents. Floats do not add up. */
export const toCents   = (v) => Math.round(Number(v) * 100);
export const fromCents = (c) => (c / 100).toFixed(2);

/**
 * How many places share the rank prize.
 *
 * Scales with the field, like a poker tournament: paying 3 places out of 4
 * is barely a competition, and paying 3 out of 400 makes entering pointless
 * for almost everyone.
 */
export function paidPlaces(entrants) {
  if (entrants <= 0) return 0;
  if (entrants < 3)  return 1;
  if (entrants < 6)  return 2;
  if (entrants < 10) return 3;
  return Math.min(10, Math.ceil(entrants * 0.2));
}

/**
 * Relative weight of each paid place.
 *
 * w(i) = i^-0.9, normalised. The exponent is the whole design in one
 * number: 1.0 would be a harmonic series, 0 would be an equal split. 0.9
 * lands close to the familiar 50/30/20 for three places while flattening
 * sensibly as the field grows, so first place is clearly worth chasing
 * without last-paid place being a rounding error.
 */
export function placeWeights(places) {
  if (places <= 0) return [];
  const raw = Array.from({ length: places }, (_, i) => Math.pow(i + 1, -0.9));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((w) => w / sum);
}

/**
 * Split an integer number of cents by weights, losing nothing.
 *
 * Largest-remainder: floor everything, then hand the leftover cents out to
 * whoever was rounded down hardest. Naive rounding leaves the pot not
 * adding up, and "where did the last 3 cents go" is a genuinely awful bug
 * to find in a payout table.
 */
export function splitCents(totalCents, weights) {
  if (!weights.length || totalCents <= 0) return weights.map(() => 0);

  const exact     = weights.map((w) => totalCents * w);
  const floors    = exact.map(Math.floor);
  let   remainder = totalCents - floors.reduce((a, b) => a + b, 0);

  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);   // ties -> better place

  const out = [...floors];
  for (let k = 0; k < remainder; k++) out[order[k % order.length].i] += 1;
  return out;
}

/**
 * The whole prize table for a settled competition.
 *
 * `standings` is the final leaderboard, best first, each:
 *   { entry_id, username, return_pct, max_drawdown, trade_count, is_rookie }
 *
 * Returns { pot_cents, awards: [{ entry_id, category, rank, amount_cents,
 * basis }], unallocated_cents }.
 */
export function computeAwards({
  potCents,
  standings,
  rankShare   = 0.80,
  riskShare   = 0.15,
  rookieShare = 0.05,
  minTrades   = 1,
}) {
  const awards = [];
  if (potCents <= 0 || !standings?.length) {
    return { potCents: Math.max(0, potCents), awards, unallocatedCents: Math.max(0, potCents) };
  }

  // Someone who never traded is not a competitor, they are a wallet sitting still.
  const eligible = standings.filter((s) => Number(s.trade_count) >= minTrades);
  if (!eligible.length) {
    return { potCents, awards, unallocatedCents: potCents };
  }

  // Work out WHO can win the two side prizes before deciding what they are worth, so an unclaimable
  // share is never carved out of the pot.
  const riskField = eligible
    .filter((s) => Number(s.return_pct) > 0)
    .map((s) => {
      const dd = Math.max(Number(s.max_drawdown) || 0, 0.5);   // floor, no /0
      return { ...s, score: Number(s.return_pct) / dd };
    })
    .sort((a, b) => b.score - a.score);

  const places = Math.min(paidPlaces(eligible.length), eligible.length);
  const placed = new Set(eligible.slice(0, places).map((s) => s.entry_id));

  // A rookie prize that goes to someone who already won their place is not a prize for newcomers, it
  // is a second helping for the winner.
  const rookie = eligible.find((s) => s.is_rookie && !placed.has(s.entry_id));

  // Unclaimable shares fold back into the rank pot rather than evaporating.
  let effRisk   = riskField.length ? riskShare   : 0;
  let effRookie = rookie           ? rookieShare : 0;
  const effRank = 1 - effRisk - effRookie;

  let riskCents   = Math.floor(potCents * effRisk);
  let rookieCents = Math.floor(potCents * effRookie);
  // Rounding crumbs from the three shares go to the rank pot.
  let rankCents   = potCents - riskCents - rookieCents;

  // ---- 1. placing ---------------------------------------------------------
  const weights = placeWeights(places);
  const cuts    = splitCents(rankCents, weights);

  eligible.slice(0, places).forEach((s, i) => {
    if (cuts[i] <= 0) return;
    awards.push({
      entryId: s.entry_id, category: 'RANK', rank: i + 1, amountCents: cuts[i],
      basis: { return_pct: s.return_pct, trade_count: s.trade_count,
               of_entrants: eligible.length },
    });
  });

  // ---- 2. risk-adjusted ---------------------------------------------------
  // Return per unit of worst drawdown.
  if (riskField.length && riskCents > 0) {
    // Top 3 at most, on the same decaying curve.
    const n    = Math.min(3, riskField.length);
    const cut  = splitCents(riskCents, placeWeights(n));
    riskField.slice(0, n).forEach((s, i) => {
      if (cut[i] <= 0) return;
      awards.push({
        entryId: s.entry_id, category: 'RISK', rank: i + 1, amountCents: cut[i],
        basis: { return_pct: s.return_pct, max_drawdown: s.max_drawdown,
                 score: Number(s.score.toFixed(4)) },
      });
    });
  }

  // ---- 3. best newcomer ---------------------------------------------------
  if (rookie && rookieCents > 0) {
    awards.push({
      entryId: rookie.entry_id, category: 'ROOKIE', rank: 1, amountCents: rookieCents,
      basis: { return_pct: rookie.return_pct,
               finished: eligible.indexOf(rookie) + 1, of_entrants: eligible.length },
    });
  }

  const allocated = awards.reduce((a, x) => a + x.amountCents, 0);
  return { potCents, awards, unallocatedCents: potCents - allocated };
}

/**
 * What the pot is worth right now.
 * Guarantee plus fees taken, so it can be shown live while entries are open.
 */
export function potCents({ guaranteedCents = 0, entryFeeCents = 0, entrants = 0 }) {
  return guaranteedCents + entryFeeCents * entrants;
}

/** A human summary of the prize split, for the UI, before anyone has won. */
export function projectedTable({ potCents: pot, entrants, rankShare = 0.80 }) {
  const places  = Math.min(paidPlaces(entrants), Math.max(entrants, 1));
  const cuts    = splitCents(Math.floor(pot * rankShare), placeWeights(places));
  return cuts.map((c, i) => ({ place: i + 1, amountCents: c }));
}
