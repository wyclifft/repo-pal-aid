/**
 * Utility functions for consistent weight, scale value, and quantity handling.
 * Enforces STRICT DIRECT TRUNCATION (never rounds off weights up).
 * Truncates extra decimals without rounding up (e.g., 16.777 -> "16.7", 16.2999 -> "16.2"),
 * while cleaning binary floating-point representation artifacts (e.g. 16.2 + 11.6 = 27.799999999999997 -> 27.8).
 */

/**
 * Truncates a numeric weight value to specified decimal precision without rounding up.
 * Defaults to 2 decimal places for 2-decimal scale models, or 1 decimal place for standard models.
 */
export function roundWeight(
  val: number | null | undefined,
  precision?: number
): number {
  if (val === null || val === undefined) return 0;
  const num = Number(val);
  if (isNaN(num)) return 0;

  const resolvedPrecision = precision !== undefined ? precision : (isTwoDecimalScale() ? 2 : 1);

  // Step 1: Clean binary floating-point addition noise (e.g. 149.79999999999998 -> 149.8, 27.799999999999997 -> 27.8)
  const clean = Number(num.toFixed(8));

  // Step 2: Strictly truncate extra decimal places without rounding up
  const sign = clean < 0 ? -1 : 1;
  const abs = Math.abs(clean);
  const str = abs.toString();
  const parts = str.split('.');
  if (parts.length === 1) return clean;

  const truncatedDec = parts[1].substring(0, resolvedPrecision);
  const truncatedNum = Number(parts[0] + '.' + (truncatedDec || '0'));
  return sign * truncatedNum;
}

/**
 * Formats a weight or scale value for display and printing with strict direct truncation.
 * Defaults to 2 decimal places for 2-decimal scale models, or 1 decimal place for standard models.
 */
export function formatWeight(
  val: number | null | undefined,
  precision?: number
): string {
  const is2Dec = isTwoDecimalScale();
  const resolvedPrecision = precision !== undefined ? precision : (is2Dec ? 2 : 1);
  if (val === null || val === undefined) return is2Dec ? '0.00' : '0.0';
  const num = Number(val);
  if (isNaN(num) || num === 0) return is2Dec ? '0.00' : '0.0';

  const truncated = roundWeight(num, resolvedPrecision);
  return truncated.toFixed(resolvedPrecision);
}

/**
 * Target scale MAC addresses specifically configured for 2-decimal place precision and 0.02 kg zero threshold.
 * Matches MACs like 00:0C:BF:12:60:64, CA:64:E3:CD:9E:4B, C4:64:E3:CD:9E:4B.
 */
export const TARGET_2DECIMAL_SCALE_MACS = [
  '000CBF126064',
  'CA64E3CD9E4B',
  'C464E3CD9E4B',
];

/**
 * Checks if the given or currently connected scale is a 2-decimal scale
 * (e.g. WLT256F or MAC addresses 00:0C:BF:12:60:64, CA:64:E3:CD:9E:4B, C4:64:E3:CD:9E:4B).
 */
export function isTwoDecimalScale(address?: string | null, name?: string | null): boolean {
  if (name && /WLT256F|WLT/i.test(name)) return true;

  const checkAddr = (addrStr?: string | null): boolean => {
    if (!addrStr) return false;
    const clean = addrStr.replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
    if (!clean) return false;
    return TARGET_2DECIMAL_SCALE_MACS.some(mac => clean.includes(mac) || mac.includes(clean));
  };

  if (checkAddr(address)) return true;

  // Check stored devices in localStorage if address not provided
  try {
    const classicRaw = localStorage.getItem('delicoop_classic_scale_device');
    if (classicRaw) {
      const dev = JSON.parse(classicRaw);
      if (checkAddr(dev?.address) || (dev?.name && /WLT256F|WLT/i.test(dev.name))) return true;
    }
    const bleRaw = localStorage.getItem('delicoop_scale_device');
    if (bleRaw) {
      const dev = JSON.parse(bleRaw);
      if (checkAddr(dev?.deviceId) || (dev?.deviceName && /WLT256F|WLT/i.test(dev.deviceName))) return true;
    }
  } catch (e) {
    // Ignore storage parse error
  }

  return false;
}

/**
 * Returns zero-return threshold for scale logic:
 * 0.02 kg for 2-decimal scales (00:0C:BF:12:60:64, CA:64:E3:CD:9E:4B, C4:64:E3:CD:9E:4B, WLT256F),
 * 0.2 kg for standard scales.
 */
export function getZeroThreshold(address?: string | null, name?: string | null): number {
  return isTwoDecimalScale(address, name) ? 0.02 : 0.2;
}


