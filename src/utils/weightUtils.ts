/**
 * Utility functions for consistent weight, scale value, and quantity handling.
 * Enforces STRICT DIRECT TRUNCATION (never rounds off weights up).
 * Truncates extra decimals without rounding up (e.g., 16.777 -> "16.7", 16.2999 -> "16.2"),
 * while cleaning binary floating-point representation artifacts (e.g. 16.2 + 11.6 = 27.799999999999997 -> 27.8).
 */

/**
 * Truncates a numeric weight value to specified decimal precision without rounding up.
 */
export function roundWeight(val: number | null | undefined, precision: number = 1): number {
  if (val === null || val === undefined) return 0;
  const num = Number(val);
  if (isNaN(num)) return 0;

  // Step 1: Clean binary floating-point addition noise (e.g. 27.799999999999997 -> 27.8)
  const clean = Math.round((num + Number.EPSILON) * 1000000) / 1000000;

  // Step 2: Strictly truncate extra decimal places without rounding up
  const sign = clean < 0 ? -1 : 1;
  const abs = Math.abs(clean);
  const str = abs.toString();
  const parts = str.split('.');
  if (parts.length === 1) return clean;

  const truncatedDec = parts[1].substring(0, precision);
  const truncatedNum = Number(parts[0] + '.' + (truncatedDec || '0'));
  return sign * truncatedNum;
}

/**
 * Formats a weight or scale value for display and printing with strict direct truncation (default: 1 decimal place).
 * Examples: 16.777 -> "16.7", 16.2999 -> "16.2", 16.2 + 11.6 -> "27.8".
 */
export function formatWeight(val: number | null | undefined, precision: number = 1): string {
  if (val === null || val === undefined) return '0.0';
  const num = Number(val);
  if (isNaN(num) || num === 0) return '0.0';

  const truncated = roundWeight(num, precision);
  return truncated.toFixed(precision);
}


