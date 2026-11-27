import { useState, useEffect, useCallback, useRef } from 'react';
import { mysqlApi, type Session, type SessionsResponse } from '@/services/mysqlApi';
import { generateDeviceFingerprint } from '@/utils/deviceFingerprint';
import { useIndexedDB } from '@/hooks/useIndexedDB';
import { useOfflineStatus } from '@/hooks/useOfflineStatus';
import { Clock, AlertCircle, CheckCircle, Calendar, ChevronDown, Check } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';

interface SessionSelectorProps {
  selectedSession: string;
  onSessionChange: (session: Session | null) => void;
  disabled?: boolean;
  periodLabel?: string; // Fallback only - prefer backend value
}

export const SessionSelector = ({ 
  selectedSession, 
  onSessionChange, 
  disabled = false,
  periodLabel: propPeriodLabel = 'Session'
}: SessionSelectorProps) => {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [periodLabel, setPeriodLabel] = useState<string>(() => {
    try {
      const cached = localStorage.getItem('app_settings');
      if (cached) {
        const s = JSON.parse(cached);
        if (s?.periodLabel) return s.periodLabel;
        if (s?.orgtype === 'C') return 'Season';
      }
    } catch { /* ignore */ }
    return propPeriodLabel;
  });
  const [orgtype, setOrgtype] = useState<string>(() => {
    try {
      const cached = localStorage.getItem('app_settings');
      if (cached) {
        return String(JSON.parse(cached)?.orgtype || 'D').trim().toUpperCase();
      }
    } catch { /* ignore */ }
    return 'D';
  });
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);
  const { saveSessions, getSessions, isReady } = useIndexedDB();
  const { isOnline } = useOfflineStatus();
  
  // Track if we've already loaded data to prevent flickering
  const hasLoadedRef = useRef(false);

  // Update current time every minute
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(new Date());
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  // Convert time_from/time_to to integer hour
  const toHour = (value: any): number | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const parsed = parseInt(value, 10);
      return isNaN(parsed) ? null : parsed;
    }
    return null;
  };

  // Check if a session/season is enabled based on date range (current date within range)
  // Uses backend-provided dateEnabled flag for accurate validation
  const isDateEnabled = useCallback((session: Session): boolean => {
    const isCoffeeOrg = String(orgtype || '').trim().toUpperCase() === 'C';
    if (isCoffeeOrg) {
      // For coffee orgs, allow current and past seasons. Only future seasons (datefrom > today) are disabled.
      const today = new Date().toISOString().split('T')[0];
      if (session.datefrom && session.datefrom > today) {
        return false;
      }
      return true;
    }

    // Backend provides dateEnabled flag - use it directly (most reliable) for dairy
    if (session.dateEnabled !== undefined) {
      return session.dateEnabled;
    }
    
    // Fallback: If no date fields, assume enabled (regular sessions)
    if (!session.datefrom) {
      return true;
    }
    
    // Manual date check as fallback for seasons
    const today = new Date().toISOString().split('T')[0];
    if (!session.dateto) {
      return true;
    }
    return today >= session.datefrom && today <= session.dateto;
  }, [orgtype]);

  // Check if a session/season is a PAST season (date range has ended)
  // Past seasons should be selectable for historical data entry
  const isPastSeason = useCallback((session: Session): boolean => {
    // No date fields = regular session, not a past season
    if (!session.datefrom || !session.dateto) {
      return false;
    }
    
    const today = new Date().toISOString().split('T')[0];
    return session.dateto < today;
  }, []);

  // Check if a session/season is a FUTURE season (hasn't started yet)
  // Future seasons should be disabled
  const isFutureSeason = useCallback((session: Session): boolean => {
    // No date fields = regular session, not a future season
    if (!session.datefrom || !session.dateto) {
      return false;
    }
    
    const today = new Date().toISOString().split('T')[0];
    return session.datefrom > today;
  }, []);

  // Check if a session is active based on current hour AND date range
  const isSessionActive = useCallback((session: Session): boolean => {
    // First check date range (for seasons with datefrom/dateto)
    if (!isDateEnabled(session)) {
      return false;
    }

    // v2.10.71: Coffee orgs ('C') bypass time validation — validation is date-only.
    // v2.12.6: the `seasons` table has NO time_from/time_to columns, so any row
    // that carries a date range but no time window is validated by date alone.
    // This removes the bogus "Session time validation failed" rejection.
    const timeFrom = toHour(session.time_from);
    const timeTo = toHour(session.time_to);
    const hasTimeWindow = timeFrom !== null && timeTo !== null;

    if (orgtype === 'C' || !hasTimeWindow) {
      return true;
    }
    
    const currentHour = currentTime.getHours();

    
    // Handle sessions that span midnight (e.g., 22-6)
    if (timeTo < timeFrom) {
      return currentHour >= timeFrom || currentHour < timeTo;
    }
    
    return currentHour >= timeFrom && currentHour < timeTo;
  }, [currentTime, isDateEnabled, orgtype]);

  // Check if a session is SELECTABLE (can be chosen by user)
  // When OFFLINE: ONLY the currently active session is selectable
  // When ONLINE: allows current active sessions AND past seasons, disables future seasons only
  const isSessionSelectable = useCallback((session: Session): boolean => {
    // Future seasons are always disabled (online or offline)
    if (isFutureSeason(session)) {
      return false;
    }
    
    // OFFLINE: only the currently active session is selectable for dairy.
    // v2.12.6: coffee orgs may switch between current and PAST seasons offline
    // (seasons are cached locally and carry no time window).
    if (!isOnline) {
      if (orgtype === 'C') {
        return isPastSeason(session) || isSessionActive(session);
      }
      return isSessionActive(session);
    }
    
    // Past seasons are always selectable (for historical data entry) when online
    if (isPastSeason(session)) {
      return true;
    }
    
    // For current/regular sessions, check if active (date + time)
    return isSessionActive(session);
  }, [isFutureSeason, isPastSeason, isSessionActive, isOnline, orgtype]);


  // Find the currently active session from loaded sessions
  const findActiveSession = useCallback((sessionList: Session[]): Session | null => {
    return sessionList.find(s => isSessionActive(s)) || null;
  }, [isSessionActive]);

  // Process and update sessions without flickering
  const processSessionData = useCallback((
    data: Session[], 
    backendPeriodLabel?: string, 
    backendOrgtype?: string,
    isFromNetwork = false
  ) => {
    // Update period label and orgtype from backend
    if (backendPeriodLabel) {
      setPeriodLabel(backendPeriodLabel);
    }
    if (backendOrgtype) {
      setOrgtype(String(backendOrgtype).trim().toUpperCase());
    }
    
    setSessions(data);
    
    const activeSessions = data.filter(s => isSessionActive(s));
    const activeCount = activeSessions.length;
    const active = findActiveSession(data);
    setActiveSession(active);
    
    // Auto-select active session if none selected and nothing is persisted in localStorage
    if (!selectedSession) {
      let hasPersistedSession = false;
      try {
        const saved = localStorage.getItem('active_session_data');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.session) {
            hasPersistedSession = true;
          }
        }
      } catch { /* ignore */ }

      if (!hasPersistedSession) {
        // 1. Check if user previously selected a session
        const lastSelectedCode = localStorage.getItem('user_last_selected_session');
        if (lastSelectedCode) {
          const userPreferred = data.find(s => {
            const scode = (s.Icode || (s as any).SCODE || s.descript || '').toString().trim().toUpperCase();
            return scode === lastSelectedCode.trim().toUpperCase();
          });
          if (userPreferred) {
            onSessionChange(userPreferred);
            return;
          }
        }

        // 2. Stop auto-selecting if multiple sessions overlap (activeCount > 1)
        if (activeCount === 1 && active) {
          onSessionChange(active);
        }
      }
    }
    
    if (isFromNetwork) {
      hasLoadedRef.current = true;
      setInitialLoadComplete(true);
    }
  }, [findActiveSession, selectedSession, onSessionChange]);

  // Load sessions - cache-first with non-blocking network refresh
  useEffect(() => {
    let isMounted = true;
    
    const loadSessions = async () => {
      // Detect coffee org so we can force a refresh if cache lacks SCODE
      let coffeeOrg = false;
      try {
        const s = JSON.parse(localStorage.getItem('app_settings') || '{}');
        coffeeOrg = s?.orgtype === 'C';
      } catch { /* ignore */ }

      // Try to load from cache FIRST for instant display
      let cacheLacksScode = false;
      if (isReady && !hasLoadedRef.current) {
        try {
          const cached = await getSessions();
          if (cached && cached.length > 0 && isMounted) {
            // v2.10.51: detect stale coffee cache without SCODE
            cacheLacksScode = coffeeOrg && cached.some((s: any) => !s?.SCODE);
            if (cacheLacksScode) {
              console.warn('[SESSION] Coffee cache missing SCODE — will force network refresh');
            }
            console.log('[SESSION] Loaded from cache:', cached.length, 'sessions');

            // v2.10.71: Use detected coffeeOrg status when processing cache
            processSessionData(cached, undefined, coffeeOrg ? 'C' : 'D');

            hasLoadedRef.current = true;
            setInitialLoadComplete(true);
            setLoading(false);
          }
        } catch (cacheErr) {
          console.warn('[SESSION] Cache read error:', cacheErr);
        }
      }
      
      // Only show loading if we have no cached data
      if (!hasLoadedRef.current && isMounted) {
        setLoading(true);
      }
      setError(null);
      
      // Try to fetch fresh data from network (non-blocking)
      // v2.10.51: also force refresh when cached coffee sessions lack SCODE
      if (navigator.onLine) {
        try {
          const deviceFingerprint = await generateDeviceFingerprint();
          const response = await mysqlApi.sessions.getByDevice(deviceFingerprint) as SessionsResponse;
          
          if (!isMounted) return;
          
          if (response.success && response.data && response.data.length > 0) {
            processSessionData(
              response.data, 
              response.periodLabel, 
              response.orgtype, 
              true
            );
            
            // Save to cache for future offline use
            if (isReady) {
              try {
                await saveSessions(response.data);
                console.log('[SESSION] Saved to cache:', response.data.length, 'sessions');
              } catch (saveErr) {
                console.warn('[SESSION] Cache save error:', saveErr);
              }
            }
          } else if (response.success) {
            // No sessions found but request succeeded
            if (response.periodLabel) {
              setPeriodLabel(response.periodLabel);
            }
            if (response.orgtype) {
              setOrgtype(response.orgtype);
            }
            if (!hasLoadedRef.current) {
              setSessions([]);
              setInitialLoadComplete(true);
              hasLoadedRef.current = true;
            }
          }
        } catch (fetchErr) {
          console.warn('[SESSION] Network fetch error (using cache):', fetchErr);
          // Don't show error if we have cached data
          if (!hasLoadedRef.current && isMounted) {
            // Try loading from cache as fallback
            if (isReady) {
              try {
                const cached = await getSessions();
                if (cached && cached.length > 0) {
                  processSessionData(cached);
                  hasLoadedRef.current = true;
                  setInitialLoadComplete(true);
                }
              } catch (cacheErr) {
                console.warn('[SESSION] Fallback cache error:', cacheErr);
              }
            }
          }
        }
      } else {
        // Offline - rely on cached data
        console.log('[SESSION] Offline - using cached sessions');
        if (!hasLoadedRef.current && isReady) {
          try {
            const cached = await getSessions();
            if (cached && cached.length > 0 && isMounted) {
              processSessionData(cached);
              hasLoadedRef.current = true;
              setInitialLoadComplete(true);
            }
          } catch (cacheErr) {
            console.warn('[SESSION] Offline cache error:', cacheErr);
          }
        }
      }
      
      if (isMounted) {
        setLoading(false);
      }
    };

    loadSessions();
    
    return () => {
      isMounted = false;
    };
  }, [isReady, processSessionData, getSessions, saveSessions]);

  // Re-check active session when time changes
  useEffect(() => {
    if (sessions.length > 0) {
      const active = findActiveSession(sessions);
      setActiveSession(active);
    }
  }, [currentTime, sessions, findActiveSession]);

  // Format hour for display (12-hour format)
  const formatTime = (time: any) => {
    const hour = toHour(time);
    if (hour === null) return 'N/A';
    
    const norm = hour % 24;
    const ampm = (hour >= 12 && hour < 24) ? 'PM' : 'AM';
    const hour12 = norm % 12 || 12;
    return `${hour12}:00 ${ampm}`;
  };

  // Format date for display (e.g., 01 Mar 2025)
  const formatDate = (dateStr: string | undefined) => {
    if (!dateStr) return '';
    try {
      const date = new Date(dateStr + 'T00:00:00');
      return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch {
      return dateStr;
    }
  };

  // Get session status text
  const getSessionStatus = (session: Session): string => {
    // Check if future (not started yet)
    if (isFutureSeason(session)) {
      return '- Not started';
    }
    
    // Check if past season (already ended)
    if (isPastSeason(session)) {
      return '○ Past';
    }
    
    const dateOk = isDateEnabled(session);
    const timeOk = isSessionActive(session);
    
    if (!dateOk) {
      return '- Date closed';
    }
    if (!timeOk) {
      // When offline, show "Expired" for clarity; sessions remain cached but not selectable
      return !isOnline ? '✕ Expired' : '- Time closed';
    }
    return '✓ Active';
  };

  // Show loading only on initial load (prevents flickering)
  if (loading && !hasLoadedRef.current) {
    return (
      <div className="mb-4">
        <label className="block text-sm font-semibold text-gray-700 mb-2">
          <Clock className="h-4 w-4 inline mr-1" />
          {periodLabel}
        </label>
        <div className="w-full px-4 py-3 border border-gray-300 rounded-lg bg-gray-50 text-gray-500">
          Loading {periodLabel.toLowerCase()}s...
        </div>
      </div>
    );
  }

  if (error && !hasLoadedRef.current) {
    return (
      <div className="mb-4">
        <label className="block text-sm font-semibold text-gray-700 mb-2">
          <Clock className="h-4 w-4 inline mr-1" />
          {periodLabel}
        </label>
        <div className="w-full px-4 py-3 border border-red-300 rounded-lg bg-red-50 text-red-600 text-sm">
          <AlertCircle className="h-4 w-4 inline mr-1" />
          {error}
        </div>
      </div>
    );
  }

  if (sessions.length === 0 && initialLoadComplete) {
    return (
      <div className="mb-4">
        <label className="block text-sm font-semibold text-gray-700 mb-2">
          <Clock className="h-4 w-4 inline mr-1" />
          {periodLabel}
        </label>
        <div className="w-full px-4 py-3 border border-amber-300 rounded-lg bg-amber-50 text-amber-700 text-sm">
          <AlertCircle className="h-4 w-4 inline mr-1" />
          No {periodLabel.toLowerCase()}s configured for this company
        </div>
      </div>
    );
  }

  return (
    <div className="mb-2 p-2">
      <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
        {orgtype === 'C' ? <Calendar className="h-4 w-4 inline mr-1" /> : <Clock className="h-4 w-4 inline mr-1" />}
        {periodLabel}
      </label>
      <select
        value={selectedSession}
        onChange={(e) => {
          const selected = sessions.find(s => s.descript === e.target.value);
          if (selected) {
            if (!isSessionSelectable(selected)) {
              return;
            }
            const code = (selected.Icode || (selected as any).SCODE || selected.descript || '').toString().trim();
            if (code) {
              localStorage.setItem('user_last_selected_session', code);
            }
            onSessionChange(selected);
          }
        }}
        disabled={disabled}
        className={`w-full px-3 py-2.5 border rounded-lg focus:outline-none focus:border-[#667eea] font-semibold text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 ${
          activeSession
            ? 'border-green-500 dark:border-green-700 bg-green-50 dark:bg-green-950/30 text-green-950 dark:text-green-100 font-semibold'
            : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/20 text-slate-900 dark:text-slate-100'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <option value="" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 font-semibold py-2">
          Select {periodLabel.toLowerCase()}...
        </option>
        {sessions.map((session) => {
          const selectable = isSessionSelectable(session);
          return (
            <option
              key={session.id ? `season-${session.id}` : session.descript}
              value={session.descript}
              disabled={!selectable}
              className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 font-semibold disabled:text-gray-400 dark:disabled:text-slate-500 py-2"
            >
              {session.descript} ({formatTime(session.time_from)} - {formatTime(session.time_to)})
              {session.datefrom && session.dateto && ` [${formatDate(session.datefrom)} - ${formatDate(session.dateto)}]`}
              {' '}{getSessionStatus(session)}
            </option>
          );
        })}
      </select>

      {/* Session Status Indicator */}
      <div className="mt-1">
        {activeSession ? (
          <div className="flex items-center gap-2 text-xs text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-950/20 border border-green-200 dark:border-green-800 rounded-lg p-1.5">
            <CheckCircle className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="leading-tight">
              <strong>{activeSession.descript}</strong> is open 
              <span className="hidden sm:inline"> ({formatTime(activeSession.time_from)} - {formatTime(activeSession.time_to)})</span>
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-lg p-1.5">
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
            <span>
              No {periodLabel.toLowerCase()} is currently open.
            </span>
          </div>
        )}
      </div>
      
      {/* Current Time Display */}
      <p className="text-[10px] text-gray-500 dark:text-gray-400 mt-1">
        {currentTime.toLocaleTimeString()} | {currentTime.toLocaleDateString()}
      </p>
    </div>
  );
};
