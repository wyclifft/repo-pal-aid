/**
 * Transaction Type Constants and Helpers
 *
 * Standardized Requirements:
 * - 1: Purchase Produce Items (Buy Produce)
 * - 2: Sales of Produce (Sell Produce)
 * - 5: Store Merchandise Sales
 * - 6: AI Services
 */

export const TRANSTYPE_BUY_PRODUCE = 1;
export const TRANSTYPE_SELL_PRODUCE = 2;
export const TRANSTYPE_STORE = 5;
export const TRANSTYPE_AI = 6;

export type TransTypeCode = typeof TRANSTYPE_BUY_PRODUCE | typeof TRANSTYPE_SELL_PRODUCE | typeof TRANSTYPE_STORE | typeof TRANSTYPE_AI;

/**
 * Normalizes any legacy or string transtype to numeric code (1, 2, 5, 6)
 */
export function normalizeTransType(
  tt: string | number | undefined | null,
  recordType?: string,
  isMilkFormat?: boolean
): TransTypeCode {
  if (tt !== undefined && tt !== null && tt !== '') {
    const num = Number(tt);
    if (num === 1) return TRANSTYPE_BUY_PRODUCE;
    if (num === 2) return TRANSTYPE_SELL_PRODUCE;
    if (num === 5) return TRANSTYPE_STORE;
    if (num === 6 || num === 3) return TRANSTYPE_AI;
  }

  // Fallback by recordType if tt missing
  if (recordType) {
    const rt = recordType.toLowerCase();
    if (rt === 'ai_sale' || rt === 'ai' || rt === 'ai_service') return TRANSTYPE_AI;
    if (rt === 'store_sale' || rt === 'store' || rt === 'sale') return TRANSTYPE_STORE;
    if (rt === 'milk_sale' || rt === 'produce_sale') return TRANSTYPE_SELL_PRODUCE;
  }

  return TRANSTYPE_BUY_PRODUCE;
}

/** Check if transaction is Buy Produce (1) */
export function isBuyProduce(tt: string | number | undefined | null): boolean {
  if (tt === undefined || tt === null) return false;
  const num = Number(tt);
  return num === 1;
}

/** Check if transaction is Sell Produce (2) */
export function isSellProduce(tt: string | number | undefined | null, isMilkFormat?: boolean): boolean {
  if (tt === undefined || tt === null) return false;
  const num = Number(tt);
  return num === 2;
}

/** Check if transaction is Store Sale (5) */
export function isStore(tt: string | number | undefined | null, isMilkFormat?: boolean): boolean {
  if (tt === undefined || tt === null) return false;
  const num = Number(tt);
  return num === 5;
}

/** Check if transaction is AI Service (6) */
export function isAI(tt: string | number | undefined | null): boolean {
  if (tt === undefined || tt === null) return false;
  const num = Number(tt);
  return num === 6 || num === 3; // 6 is new AI code, 3 is legacy AI code
}

/** Get human-readable label for a transtype */
export function getTransTypeLabel(tt: string | number | undefined | null, isMilkFormat?: boolean): 'BUY' | 'SELL' | 'STORE' | 'AI' {
  if (isBuyProduce(tt)) return 'BUY';
  if (isAI(tt)) return 'AI';
  if (isStore(tt, isMilkFormat)) return 'STORE';
  if (isSellProduce(tt, isMilkFormat)) return 'SELL';
  return 'BUY';
}
