// Type definitions for MySQL/cPanel backend
// No Supabase client - all data comes from cPanel MySQL API

export interface Farmer {
  farmer_id: string;
  name: string;
  route: string;
  gender?: string;
  multOpt?: number; // 0 = single delivery per session, 1 = multiple allowed
  currqty?: number; // 0 = hide monthly cumulative on receipt, 1 = show monthly cumulative
  crbal?: string; // Credit balance string from cm_members e.g. "CR02#11200,CR22#340"
  ccode?: string; // Credit code for filtering credit entries
  status?: number; // 1 = active, 0 = inactive
}

export interface AppUser {
  user_id: string;
  username?: string;
  email?: string;
  ccode?: string;
  admin?: boolean;
  /**
   * Supervisor mode controlling milk capture and Z-report:
   * 0 = digital capture + print Z
   * 1 = manual capture + print Z
   * 2 = digital capture only (no Z)
   * 3 = manual capture only (no Z)
   * 4 = manual or digital capture + print Z
   */
  supervisor?: number;
  dcode?: string;
  groupid?: string;
  depart?: string;
  password?: string; // For offline caching only
  role?: string; // Kept for backward compatibility
  // v2.10.40: permission flag controlling Add Member feature visibility
  add_members?: boolean;
  // v2.11.1: permission flag controlling Payments module visibility (user.can_access_payments)
  can_access_payments?: boolean;
  // v2.12.65: permission flag controlling Z-Report Company Analysis overview
  company_analysis?: boolean;
  superadmin_access_token?: string;
}

/**
 * Helper to determine if a user is allowed to view Company Analysis on Z-Report.
 * Defaults to true so existing users and older app builds continue uninterrupted.
 */
export const isCompanyAnalysisAllowed = (user?: AppUser | null): boolean => {
  if (!user) return true;
  return user.company_analysis !== false;
};

/**
 * Helper to determine capture mode from supervisor value
 */
export const getCaptureMode = (supervisor?: number): {
  allowDigital: boolean;
  allowManual: boolean;
  allowZReport: boolean;
  isManualOverride: boolean; // Allows manual entry even if psettings.AutoW=1 in any org
} => {
  const mode = supervisor ?? 0;
  if (mode === 7 || mode === 8) {
    return { allowDigital: true, allowManual: true, allowZReport: true, isManualOverride: true };
  }
  switch (mode) {
    case 0: // digital capture + print Z
      return { allowDigital: true, allowManual: false, allowZReport: true, isManualOverride: false };
    case 1: // manual capture + print Z (Override enabled)
      return { allowDigital: false, allowManual: true, allowZReport: true, isManualOverride: true };
    case 2: // digital capture only (no Z)
      return { allowDigital: true, allowManual: false, allowZReport: false, isManualOverride: false };
    case 3: // manual capture only (no Z) (Override enabled)
      return { allowDigital: false, allowManual: true, allowZReport: false, isManualOverride: true };
    case 4: // manual or digital capture + print Z (Override enabled)
      return { allowDigital: true, allowManual: true, allowZReport: true, isManualOverride: true };
    default:
      return { allowDigital: true, allowManual: true, allowZReport: true, isManualOverride: false };
  }
};

// DB Column Mapping for transactions table (Transtype = 1):
// Frontend field → DB column
// reference_no → transrefno
// uploadrefno → Uploadrefno  
// farmer_id → memberno
// session → session (AM/PM for dairy, season name for coffee)
// weight → weight
// clerk_name → clerk
// collection_date → transdate
// product_code → icode

export interface MilkCollection {
  reference_no?: string;      // → DB: transrefno
  uploadrefno?: string;       // → DB: Uploadrefno - Formatted reference (devcode + milkId)
  Uploadrefno?: string;       // → DB: Uploadrefno - Explicit alias
  upload_batch_total?: number; // → DB: UploadBatchTotal - Total records in batch
  uploadBatchTotal?: number;  // → DB: UploadBatchTotal - Alias
  farmer_id: string;          // → DB: memberno
  memberno?: string;          // → DB: memberno (explicit alias for local DB)
  memberNo?: string;          // → DB: memberno (explicit alias for local DB)
  farmer_name: string;        // Display only, not stored directly
  route: string;              // → DB: route (Dashboard selected collection center/route)
  memberRoute?: string;       // → DB: c_route (Farmer's registered route from cm_members)
  c_route?: string;           // → DB: c_route (explicit alias for local DB)
  devcode?: string;           // Device code that performed the collection
  // → DB: session column
  // Dairy (orgtype D): "AM" | "PM"
  // Coffee (orgtype C): SCODE (v2.10.51 — NEVER descript, NEVER AM/PM)
  session: string;
  session_descript?: string;  // Display only - full session description from sessions.descript
  weight: number;             // → DB: weight (net weight for coffee, total weight for dairy)
  user_id?: string;           // → DB: userId (login user_id for tracking)
  clerk_name: string;         // → DB: clerk (display name/username)
  collection_date: Date;      // → DB: transdate
  transdate?: string;         // v2.12.60: Explicit local date for server (YYYY-MM-DD)
  transtime?: string;         // Local time (HH:mm:ss) → DB: transtime
  /**
   * Snapshot of member multOpt at the time of capture.
   * 0 = single delivery per session, 1 = multiple allowed.
   */
  multOpt?: number;
  orderId?: number;
  synced?: boolean;
  // Product info (from fm_items, invtype=01)
  product_code?: string;      // → DB: icode
  icode?: string;             // → DB: icode (explicit alias for local DB)
  product_name?: string;      // Display only, derived from fm_items.descript
  // Cow details for AI/milk transactions
  cowname?: string;           // → DB: cowname
  cowbreed?: string;          // → DB: cowbreed
  noofcalfs?: number;         // → DB: noofcalfs
  aibreed?: string;           // → DB: aibreed
  // Entry type: 'scale' for Bluetooth scale readings, 'manual' for manual input
  entry_type?: 'scale' | 'manual';
  // Season SCODE for coffee (orgtype C) - saved to transactions.CAN column
  season_code?: string;       // → DB: CAN (stores session.SCODE for all orgtypes)
  milk_session_id?: string;   // → DB: milk_session_id (10-digit unique session code)
  // Coffee sack weighing - gross/tare/net (orgtype C only)
  gross_weight?: number;      // Gross weight from scale (before sack deduction)
  tare_weight?: number;       // Fixed sack weight (1 kg per sack)
  net_weight?: number;        // Calculated: gross_weight - tare_weight
  // Transaction type: 1 = Buy Produce (from farmers), 2 = Sell Produce (to farmers/debtors)
  transtype?: number;         // → DB: Transtype (default: 1)
  // Delivery tracking: who delivered the goods (default: "owner")
  delivered_by?: string;      // → DB: deliveredby
}
