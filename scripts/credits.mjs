/**
 * Prints what credits cost and earn. Run `npm run credits` after changing pricing.ts.
 * "Worst case" means a customer spends every credit on the least profitable feature.
 */
import { FEATURES, MAX_USD_PER_CREDIT, netUsd, PLANS, TOPUPS } from '../supabase/functions/_shared/pricing.ts';

const usd = (n) => `$${n.toFixed(2)}`;
const pct = (n) => `${Math.round(n * 100)}%`;

console.log('\nCost of each feature');
console.table(Object.fromEntries(Object.values(FEATURES).map((f) => [f.label, {
  credits: `${f.credits} per ${f.unit}`, 'our cost': `$${f.usd.toFixed(4)}`, 'cost per credit': `$${(f.usd / f.credits).toFixed(4)}`,
}])));

const row = (credits, net) => {
  const cost = credits * MAX_USD_PER_CREDIT;
  return { credits, 'after fees': usd(net), 'worst-case cost': usd(cost), 'worst-case profit': `${usd(net - cost)} (${pct(1 - cost / net)})` };
};

console.log(`\nPlans, per month (worst case: $${MAX_USD_PER_CREDIT} per credit)`);
const fees = { subscription: true, international: true };
console.table(Object.fromEntries(Object.entries(PLANS).flatMap(([tier, p]) => [
  [`${tier}, monthly`, row(p.monthlyCredits, netUsd(p.monthlyUsd, fees))],
  [`${tier}, annual`, row(p.monthlyCredits, netUsd(p.annualUsd, fees) / 12)],
])));

console.log('\nTop-ups');
console.table(Object.fromEntries(Object.entries(TOPUPS).map(([pack, t]) => [`${pack} (${usd(t.usd)})`, row(t.credits, netUsd(t.usd, { subscription: false, international: true }))])));

console.log('\nWhat one month buys');
console.table(Object.fromEntries(Object.entries(PLANS).map(([tier, p]) => [tier, Object.fromEntries(
  ['panel', 'character_panel', 'best_panel', 'motion', 'motion_premium'].map((f) => [FEATURES[f].label, Math.floor(p.monthlyCredits / FEATURES[f].credits)]),
)])));
