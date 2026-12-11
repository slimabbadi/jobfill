export const TIERS = ['cloud', 'ai'] as const;
export type Tier = (typeof TIERS)[number];

/** Higher wins when several grants overlap. The AI tier includes everything Cloud has. */
export const TIER_RANK: Record<Tier, number> = { cloud: 1, ai: 2 };

export type PlanKind = 'subscription' | 'pass';

export type Plan = {
  id: PlanId;
  tier: Tier;
  kind: PlanKind;
  /** Days of access one purchase grants. Only passes have one; subscriptions run until the period end Paddle reports. */
  passDays?: number;
  /** Env var holding this plan's Paddle price id (`pri_…`), so ids never live in code. */
  priceEnv: string;
};

export const PLAN_IDS = ['cloud-monthly', 'cloud-pass', 'ai-monthly', 'ai-pass'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const PASS_DAYS = 90;

/** Prices (EUR 8, 19, 14, 34) live in Paddle; this catalog only says what each price grants. */
export const PLANS: Record<PlanId, Plan> = {
  'cloud-monthly': { id: 'cloud-monthly', tier: 'cloud', kind: 'subscription', priceEnv: 'PADDLE_PRICE_CLOUD_MONTHLY' },
  'cloud-pass': { id: 'cloud-pass', tier: 'cloud', kind: 'pass', passDays: PASS_DAYS, priceEnv: 'PADDLE_PRICE_CLOUD_PASS' },
  'ai-monthly': { id: 'ai-monthly', tier: 'ai', kind: 'subscription', priceEnv: 'PADDLE_PRICE_AI_MONTHLY' },
  'ai-pass': { id: 'ai-pass', tier: 'ai', kind: 'pass', passDays: PASS_DAYS, priceEnv: 'PADDLE_PRICE_AI_PASS' },
};

export type Env = Record<string, string | undefined>;

/** The plan a Paddle price id belongs to, or null for a price that isn't one of ours. */
export function planForPriceId(priceId: string, env: Env = process.env): Plan | null {
  if (!priceId) return null;
  for (const id of PLAN_IDS) {
    const configured = env[PLANS[id].priceEnv]?.trim();
    if (configured && configured === priceId) return PLANS[id];
  }
  return null;
}
