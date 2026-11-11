import { type AppUser } from '@/lib/supabase';
import { hashPassword } from '@/utils/passwordHash';

export const CACHED_USERS_MAP_KEY = 'cachedUsersMap';
export const LEGACY_CACHED_CREDENTIALS_KEY = 'cachedCredentials';

export interface CachedUserCredential {
  user_id: string;
  passwordHash?: string;
  password?: string; // Plaintext fallback (trimmed)
  hashVersion?: number;
  role: string;
  username: string;
  email: string;
  ccode: string;
  admin: boolean;
  supervisor: number;
  dcode: string;
  groupid: string;
  depart: string;
  can_access_payments: boolean;
  company_analysis?: boolean;
  timestamp: number;
}

/**
 * Get all cached user credentials from localStorage as a Record<string, CachedUserCredential>
 * map keyed by lowercased user_id.
 */
export function getCachedUsersMap(): Record<string, CachedUserCredential> {
  const map: Record<string, CachedUserCredential> = {};

  try {
    const rawMap = localStorage.getItem(CACHED_USERS_MAP_KEY);
    if (rawMap) {
      const parsed = JSON.parse(rawMap);
      if (typeof parsed === 'object' && parsed !== null) {
        Object.assign(map, parsed);
      }
    }
  } catch (e) {
    console.warn('[USER_CACHE] Failed to parse cachedUsersMap:', e);
  }

  // Also check legacy single-user cachedCredentials and migrate if present
  try {
    const legacyRaw = localStorage.getItem(LEGACY_CACHED_CREDENTIALS_KEY);
    if (legacyRaw) {
      const legacyUser = JSON.parse(legacyRaw);
      if (legacyUser && legacyUser.user_id) {
        const key = legacyUser.user_id.toLowerCase().trim();
        if (!map[key]) {
          map[key] = {
            user_id: legacyUser.user_id,
            passwordHash: legacyUser.passwordHash,
            password: legacyUser.password ? legacyUser.password.toString().trim() : undefined,
            hashVersion: legacyUser.hashVersion || 1,
            role: legacyUser.role || (legacyUser.admin ? 'admin' : 'user'),
            username: legacyUser.username || legacyUser.user_id,
            email: legacyUser.email || '',
            ccode: legacyUser.ccode || '',
            admin: Boolean(legacyUser.admin),
            supervisor: typeof legacyUser.supervisor === 'number' ? legacyUser.supervisor : 0,
            dcode: legacyUser.dcode || '',
            groupid: legacyUser.groupid || '',
            depart: legacyUser.depart || '',
            can_access_payments: Boolean(legacyUser.can_access_payments),
            company_analysis: legacyUser.company_analysis !== undefined ? Boolean(legacyUser.company_analysis) : true,
            timestamp: legacyUser.timestamp || Date.now(),
          };
        }
      }
    }
  } catch (e) {
    console.warn('[USER_CACHE] Failed to migrate legacy cachedCredentials:', e);
  }

  return map;
}

/**
 * Save a single user's credentials to the local cachedUsersMap.
 */
export async function saveCachedUserCredential(user: AppUser, plaintextPassword?: string): Promise<void> {
  if (!user || !user.user_id) return;

  const key = user.user_id.toLowerCase().trim();
  const map = getCachedUsersMap();
  const existing = map[key];

  const cleanPassword = plaintextPassword ? plaintextPassword.toString().trim() : undefined;
  let passwordHash = existing?.passwordHash;
  if (cleanPassword) {
    passwordHash = await hashPassword(user.user_id, cleanPassword);
  }

  const supervisorMode = typeof user.supervisor === 'number' ? user.supervisor : 0;
  const isAdmin = Boolean(user.admin);

  map[key] = {
    user_id: user.user_id,
    passwordHash: passwordHash || existing?.passwordHash,
    password: cleanPassword || existing?.password,
    hashVersion: 1,
    role: user.role || (isAdmin ? 'admin' : 'user'),
    username: user.username || user.user_id,
    email: user.email || '',
    ccode: user.ccode || '',
    admin: isAdmin,
    supervisor: supervisorMode,
    dcode: user.dcode || '',
    groupid: user.groupid || '',
    depart: user.depart || '',
    can_access_payments: Boolean(user.can_access_payments),
    company_analysis: user.company_analysis !== undefined ? Boolean(user.company_analysis) : true,
    timestamp: Date.now(),
  };

  localStorage.setItem(CACHED_USERS_MAP_KEY, JSON.stringify(map));

  // Keep legacy single-user key updated to last logged-in user for backward compatibility
  localStorage.setItem(LEGACY_CACHED_CREDENTIALS_KEY, JSON.stringify(map[key]));
}

/**
 * Cache an array of company users returned from backend sync (/api/users/sync).
 * Computes password hashes for each user and updates cachedUsersMap.
 */
export async function cacheCompanyUsers(usersList: any[]): Promise<void> {
  if (!Array.isArray(usersList) || usersList.length === 0) return;

  const map = getCachedUsersMap();
  let count = 0;

  for (const u of usersList) {
    const userId = (u.userid || u.user_id || '').toString().trim();
    if (!userId) continue;

    const key = userId.toLowerCase();
    const existing = map[key];

    const rawPassword = (u.password || '').toString().trim();

    // Preserve existing password if it matches rawPassword case-insensitively (e.g., user typed lowercase 'rt001' online, DB has 'RT001')
    let effectivePassword = rawPassword;
    if (existing?.password && existing.password.trim().toLowerCase() === rawPassword.toLowerCase()) {
      effectivePassword = existing.password.trim();
    }

    let passwordHash = existing?.passwordHash;
    if (effectivePassword) {
      passwordHash = await hashPassword(userId, effectivePassword);
    }

    const isAdmin = Boolean(u.admin);
    const supervisorMode = typeof u.supervisor === 'number' ? u.supervisor : (parseInt(String(u.supervisor || 0), 10) || 0);

    map[key] = {
      user_id: userId,
      passwordHash: passwordHash || existing?.passwordHash,
      password: effectivePassword || rawPassword || existing?.password,
      hashVersion: 1,
      role: isAdmin ? 'admin' : 'user',
      username: u.username || userId,
      email: u.email || '',
      ccode: (u.ccode || '').toString().trim(),
      admin: isAdmin,
      supervisor: supervisorMode,
      dcode: (u.dcode || '').toString().trim(),
      groupid: (u.groupid || '').toString().trim(),
      depart: (u.depart || '').toString().trim(),
      can_access_payments: Boolean(u.can_access_payments),
      company_analysis: u.company_analysis !== undefined ? Boolean(u.company_analysis) : true,
      timestamp: Date.now(),
    };
    count++;
  }

  localStorage.setItem(CACHED_USERS_MAP_KEY, JSON.stringify(map));
  console.log(`[USER_CACHE] Batch cached ${count} company users into cachedUsersMap`);
}
