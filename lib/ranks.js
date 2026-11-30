// Rank system (same order as Valorant): Iron 1 -> Radiant.
// A rank belongs to ONE site and is based on the total time you spent on it.
// Nothing changes until a site reaches the first rank (10 hours).
//
// To make ranks easier or harder, change the hours in LADDER below.

const HOUR = 3600000;

const TIERS = {
  iron: { name: 'Iron', color: '#8a9499' },
  bronze: { name: 'Bronze', color: '#b07d3b' },
  silver: { name: 'Silver', color: '#b4c0be' },
  gold: { name: 'Gold', color: '#e8a62d' },
  platinum: { name: 'Platinum', color: '#3fb4c8' },
  diamond: { name: 'Diamond', color: '#c47ee8' },
  ascendant: { name: 'Ascendant', color: '#3cb878' },
  immortal: { name: 'Immortal', color: '#d44a74' },
  radiant: { name: 'Radiant', color: '#f3d27a' },
};

// [tier, division, total hours on one site needed to reach it]
const LADDER = [
  ['iron', 1, 10], ['iron', 2, 20], ['iron', 3, 35],
  ['bronze', 1, 50], ['bronze', 2, 75], ['bronze', 3, 100],
  ['silver', 1, 140], ['silver', 2, 190], ['silver', 3, 250],
  ['gold', 1, 320], ['gold', 2, 400], ['gold', 3, 500],
  ['platinum', 1, 620], ['platinum', 2, 760], ['platinum', 3, 920],
  ['diamond', 1, 1100], ['diamond', 2, 1320], ['diamond', 3, 1580],
  ['ascendant', 1, 1880], ['ascendant', 2, 2230], ['ascendant', 3, 2630],
  ['immortal', 1, 3100], ['immortal', 2, 3650], ['immortal', 3, 4300],
  ['radiant', 0, 5000],
];

const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');

export const RANKS = LADDER.map(([tier, division, hours]) => {
  const id = division ? `${tier}_${division}` : tier;
  const { name, color } = TIERS[tier];
  return {
    id,
    tier,
    name: division ? `${name} ${division}` : name,
    hours,
    color,
    rgb: toRgb(color),          // "232,166,45" (used for the gradients)
    image: `ranks/${id}.png`,
  };
});

// Rank for a site that has `ms` milliseconds in total. Returns null before the first rank.
export function rankFor(ms) {
  if (ms < RANKS[0].hours * HOUR) return null;

  let i = 0;
  while (i + 1 < RANKS.length && ms >= RANKS[i + 1].hours * HOUR) i++;

  const current = RANKS[i];
  const next = RANKS[i + 1] || null;
  if (!next) return { index: i, current, next: null, progress: 1, remainingMs: 0 };

  const from = current.hours * HOUR;
  const to = next.hours * HOUR;
  return { index: i, current, next, progress: Math.min(1, (ms - from) / (to - from)), remainingMs: to - ms };
}

// Like rankFor, but before the first rank it describes the way to the first rank (current = null)
export function rankStatus(ms) {
  const ranked = rankFor(ms);
  if (ranked) return ranked;
  const first = RANKS[0];
  const to = first.hours * HOUR;
  return { index: -1, current: null, next: first, progress: Math.max(0, ms / to), remainingMs: to - ms };
}
