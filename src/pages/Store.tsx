import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { formatWeight } from '@/utils/weightUtils';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { mysqlApi, type Item, type Sale, type Farmer, type CreditType, type BatchSaleRequest, type Session } from '@/services/mysqlApi';
import { toast } from 'sonner';
import { ArrowLeft, Search, X, CornerDownLeft, Camera, Scale, Wifi, WifiOff, Image, Calendar as CalendarIcon } from 'lucide-react';
import { useIndexedDB } from '@/hooks/useIndexedDB';
import { useSalesSync } from '@/hooks/useSalesSync';
import { useFarmerResolution, isFarmerInactive } from '@/hooks/useFarmerResolution';
import { InactiveMemberDialog } from '@/components/InactiveMemberDialog';
import { generateDeviceFingerprint } from '@/utils/deviceFingerprint';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { API_CONFIG } from '@/config/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import PhotoCapture from '@/components/PhotoCapture';
import { useScaleConnection } from '@/hooks/useScaleConnection';
import { generateReferenceWithUploadRef, generateTransRefOnly } from '@/utils/referenceGenerator';
import { TransactionReceipt, createStoreReceiptData, type ReceiptData } from '@/components/TransactionReceipt';
import { useAppSettings } from '@/hooks/useAppSettings';
import PhotoAuditViewer from '@/components/PhotoAuditViewer';
import { useReprint } from '@/contexts/ReprintContext';
import { getTimeoutSignal } from '@/utils/abortUtils';
import { resolveSessionMetadata, resolveDashboardActiveSession, resolveDashboardActiveRoute } from '@/utils/sessionMetadata';
import { isTodayKenyanTime } from '@/lib/utils';
import type { ReprintItem } from '@/components/ReprintModal';
import { useBackgroundPhotoUpload } from '@/hooks/useBackgroundPhotoUpload';
import { saveToLocalDB, markNativeRecordSynced } from '@/services/offlineStorage';
import { format } from 'date-fns';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';

import { isMemberServedToday, markMemberAsServed, checkMemberServedToday, getServedMemberLocalDetails } from '@/utils/servedMemberTracker';
import { TRANSTYPE_STORE, isStore } from '@/utils/transtypeUtils';

interface CartItem {
  item: Item;
  quantity: number;
  rawQuantity?: string;
  lineTotal: number;
}

interface ParsedCredit {
  code: string;
  amount: number;
  description: string;
}

const Store = () => {
  const navigate = useNavigate();
  const { isAuthenticated, currentUser } = useAuth();
  const { settings: psettings, capturePhoto, storePrintCopies, offlineFirstMode } = useAppSettings();
  const [items, setItems] = useState<Item[]>([]);
  const [hasRoutes, setHasRoutes] = useState<boolean | null>(null);
  const [storeEnabled, setStoreEnabled] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Member/Farmer state
  const [memberNo, setMemberNo] = useState('');
  const [selectedFarmer, setSelectedFarmer] = useState<Farmer | null>(null);
  const [inactiveDialogFarmer, setInactiveDialogFarmer] = useState<Farmer | null>(null);
  const [farmers, setFarmers] = useState<Farmer[]>([]);
  const [showFarmerSearch, setShowFarmerSearch] = useState(false);
  const [isMemberMode, setIsMemberMode] = useState(true); // true = Members (M prefix), false = Debtors (D prefix)
  const [showViewMore, setShowViewMore] = useState(false);
  const farmerInputRef = useRef<HTMLInputElement>(null);
  
  // Credit types lookup
  const [creditTypes, setCreditTypes] = useState<CreditType[]>([]);

  // Cart state
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showItemSearch, setShowItemSearch] = useState(false);
  const [itemSearchQuery, setItemSearchQuery] = useState('');
  const [filteredItems, setFilteredItems] = useState<Item[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Photo capture state for theft prevention
  const [showPhotoCapture, setShowPhotoCapture] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState<{ blob: Blob; preview: string } | null>(null);

  // Receipt modal state
  const [showReceipt, setShowReceipt] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);

  // Photo audit viewer state
  const [showPhotoAudit, setShowPhotoAudit] = useState(false);

  // Served member confirmation state
  const [showAlreadyServedConfirm, setShowAlreadyServedConfirm] = useState(false);
  const [pendingFarmer, setPendingFarmer] = useState<Farmer | null>(null);
  const [servedInfo, setServedInfo] = useState<{ location?: string; device?: string } | null>(null);

   // Active session state for CAN column
  const [activeSession, setActiveSession] = useState<Session | null>(null);

  // Cumulative weight state
  const [cumulativeWeight, setCumulativeWeight] = useState<number | null>(null);
  const [cumulativeLoading, setCumulativeLoading] = useState(false);
  const [viewDate, setViewDate] = useState<Date>(new Date());

  // v2.12.20: Resolve the active route (store/center) selected on the Dashboard.
  const routeName = useMemo(() => resolveDashboardActiveRoute()?.descript || '', []);

  // clientFetch from route data (5=Store) - initialize eagerly from cache to never block offline use
  const [clientFetch, setClientFetch] = useState<number>(() => {
    const cached = localStorage.getItem('store_clientFetch') || localStorage.getItem('active_session_data');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed?.route?.clientFetch) return parsed.route.clientFetch;
      } catch {
        const num = parseInt(cached, 10);
        if (!isNaN(num)) return num;
      }
    }
    return 5; // Default fallback for Store (5)
  });

  // Scale weight state
  const [weight, setWeight] = useState(0);
  const [entryType, setEntryType] = useState<'scale' | 'manual'>('manual');
  
  // Scale connection hook
  // v2.10.65: Store is cart-based and does NOT read weight from the scale.
  // We keep the hook wired so any in-flight weight broadcast doesn't crash,
  // but we deliberately DO NOT call autoReconnect() on mount — that call was
  // toggling Classic BT plugin state and feeding the printer-disconnect bug
  // on integrated POS units that share a single BluetoothClassic instance.
  const {
    scaleConnected,
    liveWeight,
  } = useScaleConnection({ 
    onWeightChange: setWeight, 
    onEntryTypeChange: setEntryType 
  });

  // Clerk info - user_id for tracking, clerkName for display
  const userId = currentUser?.user_id || 'unknown';
  const clerkName = currentUser?.username || currentUser?.user_id || 'Unknown';

  const { getFarmers, saveSale, getUnsyncedSales, getItems, getFarmerCumulative, getFarmerTotalCumulative, getPrintedReceipts, isReady } = useIndexedDB();
  const { syncPendingSales: syncPendingSalesHook } = useSalesSync();
  const { addStoreReceipt } = useReprint();
  const { queuePhotoUpload } = useBackgroundPhotoUpload();

  // Pending sales count and sold bags for header indicator
  const [pendingSalesCount, setPendingSalesCount] = useState(0);
  const [storeSoldBags, setStoreSoldBags] = useState(0);

  // Update pending sales count and bags (persisting for today in Kenyan time, surviving syncs)
  const updatePendingSalesCount = useCallback(async () => {
    if (!isReady) return;
    try {
      const sales = await getUnsyncedSales() || [];
      const storeSales = sales.filter((r: any) => {
        return isStore(r.transtype, false) && r.type !== 'ai';
      });
      setPendingSalesCount(storeSales.length);

      let printedReceipts: any[] = [];
      try {
        printedReceipts = await getPrintedReceipts() || [];
      } catch {}

      const todayStoreReceipts = printedReceipts.filter((r: any) => r.type === 'store' && isTodayKenyanTime(r.transactionDate || r.printedAt));
      const printedBags = todayStoreReceipts.reduce((sum: number, r: any) => {
        const items = r.items || [];
        const itemSum = items.reduce((iSum: number, item: any) => iSum + (Number(item.quantity) || 1), 0);
        return sum + (itemSum > 0 ? itemSum : (Number(r.itemCount) || 1));
      }, 0);

      const unsyncedTodayBags = storeSales
        .filter((r: any) => isTodayKenyanTime(r.transdate ? `${r.transdate}T${r.transtime || '00:00:00'}` : new Date()))
        .reduce((sum: number, r: any) => sum + (Number(r.quantity) || 1), 0);

      const totalBags = Math.max(printedBags, unsyncedTodayBags);
      setStoreSoldBags(totalBags);
    } catch {
      // ignore
    }
  }, [isReady, getUnsyncedSales, getPrintedReceipts]);

  useEffect(() => {
    updatePendingSalesCount();
    const interval = setInterval(updatePendingSalesCount, 10000);
    const handleItemSynced = (e: CustomEvent<{ count?: number; type?: string }>) => {
      if (e.detail?.type === 'sale') {
        const dec = e.detail?.count || 1;
        setPendingSalesCount(prev => Math.max(0, prev - dec));
      }
    };
    window.addEventListener('itemSyncedRealtime', handleItemSynced as EventListener);
    return () => {
      clearInterval(interval);
      window.removeEventListener('itemSyncedRealtime', handleItemSynced as EventListener);
    };
  }, [updatePendingSalesCount]);

  // v2.12.73: Fetch cumulative weight for the selected farmer and date
  const fetchCumulative = useCallback(async (farmerId: string, date: Date) => {
    if (!farmerId || !isReady) {
      setCumulativeWeight(null);
      return;
    }

    const fingerprint = await generateDeviceFingerprint();
    const ymd = date.toISOString().split('T')[0];
    const scode = activeSession?.SCODE;

    // Helper to get from local DB
    const getLocal = async () => {
      try {
        const res = await getFarmerTotalCumulative(farmerId, undefined, scode);
        if (res && typeof res.total === 'number') {
          return res.total;
        }
        const cached = await getFarmerCumulative(farmerId, undefined, scode);
        if (cached) {
          return cached.baseCount + cached.localCount;
        }
      } catch (err) {
        console.warn('[Store] Local cumulative lookup failed:', err);
      }
      return null;
    };

    if (!navigator.onLine) {
      // Offline: fetch active season cumulative from local DB
      const localWeight = await getLocal();
      setCumulativeWeight(localWeight !== null ? localWeight : 0);
      return;
    }

    try {
      setCumulativeLoading(true);
      const response = await mysqlApi.farmerFrequency.getMonthlyFrequency(
        farmerId,
        fingerprint,
        undefined, // route
        scode,     // season
        ymd
      );
      if (response.success && response.data) {
        setCumulativeWeight(response.data.cumulative_weight);
      } else {
        const localWeight = await getLocal();
        setCumulativeWeight(localWeight !== null ? localWeight : 0);
      }
    } catch (error) {
      console.warn('[Store] Failed to fetch cumulative from API:', error);
      const localWeight = await getLocal();
      setCumulativeWeight(localWeight !== null ? localWeight : 0);
    } finally {
      setCumulativeLoading(false);
    }
  }, [isReady, getFarmerCumulative, getFarmerTotalCumulative, activeSession?.SCODE]);

  // Update cumulative weight when farmer or date changes
  useEffect(() => {
    if (selectedFarmer) {
      fetchCumulative(selectedFarmer.farmer_id, viewDate);
    } else {
      setCumulativeWeight(null);
    }
  }, [selectedFarmer, viewDate, fetchCumulative]);

  // Fetch active session on mount.
  // v2.10.56: PRIORITY → Dashboard selection (same source as Buy/Sell), so Store
  // never drifts to a different SCODE just because the server time window rolled.
  // The backend /api/sessions/active endpoint is kept ONLY as a cold-start
  // fallback (when the operator hasn't opened the Dashboard yet on this device).
  const loadActiveSession = async () => {
    try {
      // 1. Try Dashboard-persisted session first (matches Buy/Sell behavior)
      const dashboardSession = resolveDashboardActiveSession();
      if (dashboardSession && (dashboardSession.SCODE || dashboardSession.descript)) {
        setActiveSession(dashboardSession as Session);
        console.log('[Store] Active session from Dashboard:', dashboardSession.SCODE || dashboardSession.descript);
        return;
      }

      // 2. Fallback: backend time-based lookup (cold-start only)
      const deviceFingerprint = await generateDeviceFingerprint();
      const response = await mysqlApi.sessions.getActive(deviceFingerprint);
      if (response.success && response.data) {
        setActiveSession(response.data);
        console.log('[Store] Active session from backend fallback:', response.data.SCODE);
      }
    } catch (error) {
      console.warn('[Store] Failed to load active session:', error);
    }
  };

  // Check authentication
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    if (!isReady) return;
    const timer = setTimeout(() => {
      checkRoutesAndLoadItems();
      loadFarmers();
      loadCreditTypes();
      loadActiveSession();
      syncPendingSalesHook().then(({ synced }) => {
        if (synced > 0) toast.success(`Synced ${synced} offline sale${synced !== 1 ? 's' : ''}`);
        updatePendingSalesCount();
      });
    }, 100);
    return () => clearTimeout(timer);
  }, [isReady]);

  // Load credit types from API for description lookup
  const loadCreditTypes = async () => {
    try {
      if (navigator.onLine) {
        const apiUrl = API_CONFIG.MYSQL_API_URL;
        const response = await fetch(`${apiUrl}/api/credits`, { signal: getTimeoutSignal(5000) });
        if (response.ok) {
          const data = await response.json();
          if (data.success && Array.isArray(data.data)) {
            setCreditTypes(data.data);
          }
        }
      }
    } catch (error) {
      console.error('Failed to load credit types:', error);
    }
  };

  // Parse crbal string (e.g. "CR02#11200,CR22#340") into structured entries with descriptions
  const parsedCredits = useMemo<ParsedCredit[]>(() => {
    if (!selectedFarmer?.crbal || typeof selectedFarmer.crbal !== 'string' || !selectedFarmer.crbal.trim()) {
      return [];
    }
    
    // Split by comma for multiple entries
    const entries = selectedFarmer.crbal.split(',').filter(Boolean);

    return entries
      .map(entry => {
        const [code, amountStr] = entry.trim().split('#');
        const codeClean = code?.trim() || '';
        const amount = parseFloat(amountStr) || 0;
        const creditType = creditTypes.find(ct => ct.crcode?.trim().toUpperCase() === codeClean.toUpperCase());
        return {
          code: codeClean,
          amount,
          description: creditType?.descript || ''
        };
      })
      .filter(credit => credit.code !== '' && !isNaN(credit.amount));
  }, [selectedFarmer?.crbal, creditTypes]);

  // Calculate total credit balance from parsed entries
  const totalCreditBalance = useMemo(() => {
    return parsedCredits.reduce((sum, credit) => sum + credit.amount, 0);
  }, [parsedCredits]);

  const checkRoutesAndLoadItems = async () => {
    try {
      setLoading(true);
      const deviceFingerprint = await generateDeviceFingerprint();
      
      if (navigator.onLine) {
        try {
          const apiUrl = API_CONFIG.MYSQL_API_URL;
          const response = await fetch(
            `${apiUrl}/api/routes/by-device/${encodeURIComponent(deviceFingerprint)}`,
            { signal: getTimeoutSignal(5000) }
          );
          
          if (response.status === 404) {
            setHasRoutes(true);
            setStoreEnabled(true);
            // Restore clientFetch from cache on 404 fallback
            const cached404 = localStorage.getItem('store_clientFetch');
            if (cached404) setClientFetch(parseInt(cached404, 10));
          } else if (response.ok) {
            const data = await response.json();
            const routes = data.data || [];
            const routesExist = data.success && routes.length > 0;
            setHasRoutes(routesExist);
            
            if (!routesExist) {
              setItems([]);
              setLoading(false);
              return;
            }
            
            const hasStoreEnabled = routes.some((route: { allowStore?: boolean }) => route.allowStore === true);
            setStoreEnabled(hasStoreEnabled);
            
            // Extract clientFetch from the first store-enabled route
            const storeRoute = routes.find((route: { allowStore?: boolean; clientFetch?: number }) => route.allowStore === true);
            if (storeRoute?.clientFetch !== undefined && storeRoute?.clientFetch !== null) {
              setClientFetch(storeRoute.clientFetch);
              localStorage.setItem('store_clientFetch', String(storeRoute.clientFetch));
              console.log('[Store] clientFetch from route:', storeRoute.clientFetch);
            }
            
            if (!hasStoreEnabled) {
              setItems([]);
              setLoading(false);
              return;
            }
          } else {
            setHasRoutes(true);
            setStoreEnabled(true);
            // Restore clientFetch from cache for non-ok responses
            const cachedCF = localStorage.getItem('store_clientFetch');
            if (cachedCF) setClientFetch(parseInt(cachedCF, 10));
          }
        } catch (err) {
          setHasRoutes(true);
          setStoreEnabled(true);
          // Restore clientFetch from cache for offline use
          const cachedCF = localStorage.getItem('store_clientFetch');
          if (cachedCF) setClientFetch(parseInt(cachedCF, 10));
        }
      } else {
        setHasRoutes(true);
        setStoreEnabled(true);
        // Restore clientFetch from cache when offline
        const cachedOffline = localStorage.getItem('store_clientFetch');
        if (cachedOffline) setClientFetch(parseInt(cachedOffline, 10));
      }
      
      await loadItems();
    } catch (error) {
      setHasRoutes(true);
      setStoreEnabled(true);
      setLoading(false);
    }
  };

  const loadFarmers = async (forceRemote = false) => {
    try {
      const localFarmers = await getFarmers();
      if (localFarmers.length > 0) {
        setFarmers(localFarmers);
      }
      // Optionally refresh from backend (e.g. after a new member is added)
      if (forceRemote && navigator.onLine) {
        try {
          const deviceFingerprint = await generateDeviceFingerprint();
          const response = await mysqlApi.farmers.getByDevice(deviceFingerprint);
          if (response.success && response.data && response.data.length > 0) {
            setFarmers(response.data);
          }
        } catch (remoteErr) {
          console.warn('[Store] Remote farmer refresh failed:', remoteErr);
        }
      }
    } catch (error) {
      console.error('Failed to load farmers:', error);
    }
  };

  // Refresh farmers when a new member is added from the Dashboard
  useEffect(() => {
    const handler = () => {
      console.log('[Store] membersUpdated event received — refreshing farmers');
      loadFarmers(true);
    };
    window.addEventListener('membersUpdated', handler);
    return () => window.removeEventListener('membersUpdated', handler);
  }, []);

  const loadItems = async () => {
    try {
      setLoading(true);
      // First try to load from cache
      const cachedItems = await getItems();
      // Filter cached items to only show store items (invtype = '05')
      const cachedStoreItems = cachedItems.filter((item: Item & { invtype?: string }) => 
        item.invtype === '05'
      );
      if (cachedStoreItems.length > 0) {
        setItems(cachedStoreItems);
      }
      
      // If online, fetch fresh store items from backend with invtype filter
      if (navigator.onLine) {
        const deviceFingerprint = await generateDeviceFingerprint();
        const response = await mysqlApi.items.getAll(deviceFingerprint, '05');
        if (response.success && response.data && response.data.length > 0) {
          setItems(response.data);
        }
      }
      setLoading(false);
    } catch (error) {
      console.error('Failed to load items:', error);
      setLoading(false);
    }
  };

  // syncPendingSales is now handled by useSalesSync hook (syncPendingSalesHook)

  // Resolve member ID to farmer based on mode (M or D prefix).
  // v2.10.52: enforce active-mode prefix on every match path so a debtor ID
  // (D…) cannot be selected while the Members toggle is active, and vice versa.
  const resolveFarmerId = useCallback((input: string): Farmer | null => {
    if (!input.trim()) return null;
    const numericInput = input.replace(/\D/g, '');
    const prefix = isMemberMode ? 'M' : 'D';
    const oppositeLabel = isMemberMode ? 'Debtors' : 'Members';

    const activeRoute = resolveDashboardActiveRoute();
    const mprefixStr = activeRoute?.mprefix ? String(activeRoute.mprefix).trim() : '';

    const matchesActivePrefix = (f: Farmer) => {
      const cleanId = (f.farmer_id || '').replace(/^#/, '').trim().toUpperCase();
      return isMemberMode ? !cleanId.startsWith('D') : cleanId.startsWith('D');
    };

    // Detect when a typed full ID belongs to the opposite mode and warn the user.
    const trimmedUpper = input.trim().toUpperCase();
    const oppositePrefix = isMemberMode ? 'D' : 'M';
    if (trimmedUpper.startsWith(oppositePrefix)) {
      const oppositeMatch = farmers.find(f => f.farmer_id.toUpperCase() === trimmedUpper);
      if (oppositeMatch) {
        toast.error(`Switch to ${oppositeLabel} to use ID ${oppositeMatch.farmer_id}`);
        return null;
      }
    }

    const exactMatch = farmers.find(
      f => (f.farmer_id.toLowerCase() === input.toLowerCase() ||
            f.farmer_id.replace(/^#/, '').toLowerCase() === input.toLowerCase()) &&
           matchesActivePrefix(f)
    );
    if (exactMatch) return exactMatch;

    if (mprefixStr && numericInput) {
      const prefixedId = `${mprefixStr}${numericInput}`;
      const prefixedMatch = farmers.find(
        f => (f.farmer_id.toLowerCase() === prefixedId.toLowerCase() ||
              f.farmer_id.replace(/^#/, '').toLowerCase() === prefixedId.toLowerCase()) &&
             matchesActivePrefix(f)
      );
      if (prefixedMatch) return prefixedMatch;

      // Try zero-padded prepends: e.g. mprefixStr="915", numericInput="44" -> "915000044" or "91500044"
      for (const padLen of [4, 5, 6, 7, 8]) {
        const paddedPrefixed = `${mprefixStr}${numericInput.padStart(padLen, '0')}`.toLowerCase();
        const padMatch = farmers.find(
          f => f.farmer_id.replace(/^#/, '').trim().toLowerCase() === paddedPrefixed &&
               matchesActivePrefix(f)
        );
        if (padMatch) return padMatch;
      }

      const suffixMatch = farmers.find(f => {
        if (!matchesActivePrefix(f)) return false;
        const cleanFId = f.farmer_id.replace(/^#/, '').trim();
        if (!cleanFId.toLowerCase().startsWith(mprefixStr.toLowerCase())) return false;
        const suffix = cleanFId.slice(mprefixStr.length);
        if (!suffix) return false;
        const suffixNumeric = suffix.replace(/\D/g, '');
        return suffix.toLowerCase() === input.trim().toLowerCase() ||
               (Boolean(suffixNumeric) && parseInt(suffixNumeric, 10) === parseInt(numericInput, 10));
      });
      if (suffixMatch) return suffixMatch;
    }

    if (numericInput && numericInput === input.trim()) {
      const inputNum = parseInt(numericInput, 10);
      const paddedId = `${prefix}${numericInput.padStart(5, '0')}`;
      const paddedMatch = farmers.find(
        f => f.farmer_id.toUpperCase() === paddedId.toUpperCase() && matchesActivePrefix(f)
      );
      if (paddedMatch) return paddedMatch;

      const numericMatch = farmers.find(f => {
        if (!matchesActivePrefix(f)) return false;
        const farmerNumeric = f.farmer_id.replace(/\D/g, '');
        return Boolean(farmerNumeric) && parseInt(farmerNumeric, 10) === inputNum;
      });
      if (numericMatch) return numericMatch;

      // Zero-padded suffix match (e.g. 915000044 for input 44)
      const zeroSuffixMatch = farmers.find(f => {
        if (!matchesActivePrefix(f)) return false;
        const cleanFId = f.farmer_id.replace(/^#/, '').trim();
        if (!cleanFId.endsWith(numericInput)) return false;
        const prefixPart = cleanFId.slice(0, cleanFId.length - numericInput.length);
        return prefixPart.length === 0 || /[\D0]$/.test(prefixPart);
      });
      if (zeroSuffixMatch) return zeroSuffixMatch;
    }
    return null;
  }, [farmers, isMemberMode]);

  // Unified farmer selection handler with "already served" check across ccode
  const handleSelectFarmer = useCallback(async (farmer: Farmer) => {
    if (isFarmerInactive(farmer)) {
      setInactiveDialogFarmer(farmer);
      setShowFarmerSearch(false);
      return;
    }

    const cleanId = farmer.farmer_id.replace(/^#/, '').trim();

    // 1. Check local device storage first for instant response if served on this device
    const localServed = getServedMemberLocalDetails(cleanId);
    if (localServed?.served) {
      setServedInfo({ location: localServed.location, device: localServed.device });
      setPendingFarmer(farmer);
      setShowAlreadyServedConfirm(true);
      return;
    }

    // 2. Check backend across all devices in this ccode
    try {
      const fingerprint = await generateDeviceFingerprint();
      const checkResult = await checkMemberServedToday(cleanId, farmer.ccode, fingerprint);
      if (checkResult.served) {
        setServedInfo({ location: checkResult.location, device: checkResult.device });
        setPendingFarmer(farmer);
        setShowAlreadyServedConfirm(true);
        return;
      }
    } catch (e) {
      console.warn('[Store] Cross-device served check failed:', e);
    }

    setServedInfo(null);
    setSelectedFarmer(farmer);
    setMemberNo(farmer.farmer_id);
    try { Haptics.impact({ style: ImpactStyle.Light }); } catch {}
  }, []);

  const handleInactiveDialogClose = () => {
    setInactiveDialogFarmer(null);
    setSelectedFarmer(null);
    setMemberNo('');
  };

  const confirmSelectServedFarmer = () => {
    if (pendingFarmer) {
      setSelectedFarmer(pendingFarmer);
      setMemberNo(pendingFarmer.farmer_id);
      setPendingFarmer(null);
      setServedInfo(null);
      setShowAlreadyServedConfirm(false);
      try { Haptics.impact({ style: ImpactStyle.Light }); } catch {}
    }
  };

  // Handle Enter key on member input
  const handleEnter = () => {
    if (!memberNo.trim()) return;
    const farmer = resolveFarmerId(memberNo);
    if (farmer) {
      handleSelectFarmer(farmer);
    } else {
      toast.error('Member not found');
    }
  };

  // Clear member selection
  const handleMemberClear = () => {
    setMemberNo('');
    setSelectedFarmer(null);
    setCart([]);
    try { Haptics.impact({ style: ImpactStyle.Light }); } catch {}
  };

  // Filter items for search
  useEffect(() => {
    if (!itemSearchQuery.trim()) {
      setFilteredItems(items);
      return;
    }
    const query = itemSearchQuery.toLowerCase();
    const filtered = items.filter(item =>
      item.descript.toLowerCase().includes(query) ||
      item.icode.toLowerCase().includes(query)
    );
    setFilteredItems(filtered);
  }, [itemSearchQuery, items]);

  // Add item to cart
  const handleAddItem = (item: Item) => {
    const existingIndex = cart.findIndex(c => c.item.icode === item.icode);
    if (existingIndex >= 0) {
      const updated = [...cart];
      const newQty = updated[existingIndex].quantity + 1;
      updated[existingIndex].quantity = newQty;
      delete updated[existingIndex].rawQuantity;
      updated[existingIndex].lineTotal = newQty * item.sprice;
      setCart(updated);
    } else {
      setCart([...cart, { item, quantity: 1, lineTotal: item.sprice }]);
    }
    setShowItemSearch(false);
    setItemSearchQuery('');
    try { Haptics.impact({ style: ImpactStyle.Medium }); } catch {}
  };

  // Update item quantity — retains raw input string while user is mid-edit
  const handleQuantityChange = (index: number, newQty: number, raw?: string) => {
    const updated = [...cart];
    if (raw !== undefined) {
      updated[index].rawQuantity = raw;
    }
    if (raw === '') {
      // User cleared the field — keep item, show empty input
      updated[index].quantity = 0;
      updated[index].lineTotal = 0;
      setCart(updated);
      return;
    }
    if (newQty < 0) return; // Don't allow negative
    updated[index].quantity = newQty;
    updated[index].lineTotal = newQty * updated[index].item.sprice;
    setCart(updated);
  };

  // Explicitly remove an item from the cart
  const handleRemoveItem = (index: number) => {
    setCart(cart.filter((_, i) => i !== index));
  };

  // Calculate total
  const cartTotal = cart.reduce((sum, c) => sum + c.lineTotal, 0);

  // Handle photo capture — store ref so handleSubmit can use it immediately
  const pendingPhotoRef = useRef<{ blob: Blob; preview: string } | null>(null);
  
  const handlePhotoCaptured = (blob: Blob, preview: string) => {
    const photoData = { blob, preview };
    pendingPhotoRef.current = photoData;
    setCapturedPhoto(photoData);
    toast.success('Photo captured');
  };

  // Convert blob to base64
  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  // Initiate sale - requires photo first
  const handleInitiateSale = () => {
    if (!selectedFarmer) {
      toast.error('Please select a member first');
      return;
    }
    if (cart.length === 0) {
      toast.error('Please add items to cart');
      return;
    }
    // Block submission if any item has zero quantity
    if (cart.some(c => c.quantity <= 0)) {
      toast.error('Please set quantity for all items');
      return;
    }

    if (capturePhoto) {
      // Open photo capture dialog
      setShowPhotoCapture(true);
    } else {
      // Bypass photo capture and submit immediately
      handleSubmit();
    }
  };

  // Submit sale after photo is captured
  // Uses batch endpoint: ONE photo, UNIQUE transrefno per item, SAME uploadrefno
  const handleSubmit = async () => {
    if (!selectedFarmer) {
      toast.error('Please select a member first');
      return;
    }
    if (cart.length === 0) {
      toast.error('Please add items to cart');
      return;
    }
    // Use pendingPhotoRef to avoid React state timing issue (setState not yet flushed)
    const photoToUse = pendingPhotoRef.current || capturedPhoto;
    if (capturePhoto && !photoToUse) {
      toast.error('Please capture buyer photo first');
      setShowPhotoCapture(true);
      return;
    }

    // Guard: block submission if devcode is missing (device not approved)
    const devcode = localStorage.getItem('devcode');
    if (!devcode) {
      toast.error('Device not configured. Please ensure device is approved.');
      return;
    }

    // Non-blocking warning if clientFetch is somehow missing (fallback handles it seamlessly)
    if (clientFetch === undefined || clientFetch === null) {
      console.warn('[Store] clientFetch is undefined — using persistent cache fallback');
    }

    setSubmitting(true);
    setSyncing(true);
    const deviceFingerprint = await generateDeviceFingerprint();

    try {
      // Generate ONE uploadrefno for the entire batch (like Buy milk)
      const refs = await generateReferenceWithUploadRef('store', clientFetch);
      if (!refs) {
        toast.error('Failed to generate reference number');
        setSubmitting(false);
        setSyncing(false);
        return;
      }

      // Generate unique transrefno for EACH cart item
      const batchItems: Array<{
        transrefno: string;
        item_code: string;
        item_name: string;
        quantity: number;
        price: number;
      }> = [];

      // First item uses the transrefno from refs
      batchItems.push({
        transrefno: refs.transrefno,
        item_code: cart[0].item.icode,
        item_name: cart[0].item.descript,
        quantity: cart[0].quantity,
        price: cart[0].item.sprice,
      });

      // Additional items get new unique transrefnos (same pattern as Buy multi-capture)
      for (let i = 1; i < cart.length; i++) {
        const newTransRef = await generateTransRefOnly();
        if (!newTransRef) {
          toast.error('Failed to generate reference for item');
          setSubmitting(false);
          setSyncing(false);
          return;
        }
        batchItems.push({
          transrefno: newTransRef,
          item_code: cart[i].item.icode,
          item_name: cart[i].item.descript,
          quantity: cart[i].quantity,
          price: cart[i].item.sprice,
        });
      }

      // Local creation date and time for auditing and offline sync
      const now = new Date();
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const currentTransdate = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
      const currentTranstime = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;

      // Read Dashboard-selected route tcode from localStorage
      const dashboardSession = JSON.parse(localStorage.getItem('active_session_data') || localStorage.getItem('delicoop_session_data') || '{}');
      const selectedRouteTcode = dashboardSession?.route?.tcode || '';

      // Resolve session metadata (works offline by reading persisted dashboard session)
      // v2.10.51: backend_session is org-aware — coffee gets SCODE, dairy gets descript
      const sessionMeta = resolveSessionMetadata(activeSession);

      // Build batch request - submit transaction immediately, photo uploads in background
      const batchRequest: BatchSaleRequest = {
        uploadrefno: refs.uploadrefno,
        upload_batch_total: batchItems.length,
        uploadBatchTotal: batchItems.length,
        transtype: TRANSTYPE_STORE, // Store transaction (5)
        Transtype: TRANSTYPE_STORE,
        trans_type: TRANSTYPE_STORE,
        farmer_id: selectedFarmer.farmer_id,
        farmer_name: selectedFarmer.name,
        route: selectedRouteTcode || routeName || '', // Use Dashboard-selected tcode as primary route
        route_tcode: selectedRouteTcode, // Dashboard-selected fm_tanks.tcode
        user_id: userId, // Login user_id for DB userId column
        sold_by: clerkName, // Display name for DB clerk column
        device_fingerprint: deviceFingerprint,
        transdate: currentTransdate,
        transtime: currentTranstime,
        items: batchItems.map(item => ({
          ...item,
          transtype: TRANSTYPE_STORE,
          Transtype: TRANSTYPE_STORE,
          trans_type: TRANSTYPE_STORE,
        })),
        season: sessionMeta.season, // Session SCODE → DB: CAN column (offline-safe)
        session_label: sessionMeta.backend_session, // → DB: session column. Coffee=SCODE, Dairy=descript
        // delivered_by not used in Store transactions
        // Photo excluded - will upload in background after transaction
      };

      const photoBase64 = photoToUse ? await blobToBase64(photoToUse.blob) : null;

      const saveOfflineItems = async () => {
        for (const item of batchItems) {
          const sale: Sale = {
            transrefno: item.transrefno,
            uploadrefno: refs.uploadrefno,
            upload_batch_total: batchItems.length,
            uploadBatchTotal: batchItems.length,
            transtype: TRANSTYPE_STORE,
            Transtype: TRANSTYPE_STORE,
            trans_type: TRANSTYPE_STORE,
            farmer_id: selectedFarmer.farmer_id,
            farmer_name: selectedFarmer.name,
            route: selectedRouteTcode || routeName || '',
            route_tcode: selectedRouteTcode,
            item_code: item.item_code,
            icode: item.item_code,
            product_code: item.item_code,
            item_name: item.item_name,
            quantity: item.quantity,
            price: item.price,
            user_id: userId,
            sold_by: clerkName,
            transdate: currentTransdate,
            transtime: currentTranstime,
            device_fingerprint: deviceFingerprint,
            photo: photoBase64,
            season: sessionMeta.season,
            session_label: sessionMeta.backend_session,
          };
          await saveSale(sale);
          saveToLocalDB(item.transrefno, 'store_sale', sale, userId, deviceFingerprint).catch(() => {});
        }
        console.log(`💾 Saved ${batchItems.length} items offline for sync`);
        const storeLoc = selectedRouteTcode || selectedFarmer.route || routeName || localStorage.getItem('device_company_name') || 'Store';
        const storeDev = localStorage.getItem('devcode') || clerkName || 'POS Device';
        markMemberAsServed(selectedFarmer.farmer_id, storeLoc, storeDev);
        window.dispatchEvent(new Event('receiptSaved'));
      };

      if (navigator.onLine && !offlineFirstMode) {
        try {
          const result = await mysqlApi.sales.createBatch(batchRequest);
          if (result.success) {
            console.log(`✅ Batch sale complete: ${batchItems.length} items, uploadrefno=${refs.uploadrefno}`);
            const storeLoc = selectedRouteTcode || selectedFarmer.route || routeName || localStorage.getItem('device_company_name') || 'Store';
            const storeDev = localStorage.getItem('devcode') || clerkName || 'POS Device';
            markMemberAsServed(selectedFarmer.farmer_id, storeLoc, storeDev);

            for (const item of batchItems) {
              markNativeRecordSynced(item.transrefno).catch(() => {});
            }

            if (photoToUse) {
              queuePhotoUpload(refs.uploadrefno, photoToUse.blob);
              console.log(`📷 Photo queued for background upload: ${refs.uploadrefno}`);
            }
          } else {
            console.warn('[Store] Online submission returned error, falling back to offline save with stable references:', result.error);
            await saveOfflineItems();
          }
        } catch (onlineErr) {
          console.warn('[Store] Online submission network exception, saving offline with stable references:', onlineErr);
          await saveOfflineItems();
        }
      } else {
        await saveOfflineItems();
      }

      // Create receipt data using unified helper
      const companyName = localStorage.getItem('device_company_name') || 'DAIRY COLLECTION';
      const receipt = createStoreReceiptData(
        cart,
        { id: selectedFarmer.farmer_id, name: selectedFarmer.name, route: selectedFarmer.route },
        { transrefno: refs.transrefno, uploadrefno: refs.uploadrefno, clerkName },
        companyName
      );
      // Apply printCopies from useAppSettings (includes store_print_copies logic)
      receipt.printCopies = storePrintCopies;
      setReceiptData(receipt);
      setShowReceipt(true);

      // Save receipt for reprinting with full item details
      const reprintItems: ReprintItem[] = cart.map(c => ({
        item_code: c.item.icode,
        item_name: c.item.descript,
        quantity: c.quantity,
        price: c.item.sprice,
        lineTotal: c.lineTotal,
      }));

      await addStoreReceipt({
        farmerId: selectedFarmer.farmer_id,
        farmerName: selectedFarmer.name,
        memberRoute: selectedFarmer.route,
        clerkName: clerkName,
        uploadrefno: refs.uploadrefno,
        items: reprintItems,
        totalAmount: cartTotal,
        transactionDate: new Date(),
        routeLabel: psettings?.routeLabel || 'Route',
        periodLabel: psettings?.periodLabel || 'Session',
        locationName: routeName,
        // v2.10.66: pass per-item transrefno list so the receipt has a stable
        // identity that survives an uploadrefno counter rollback.
        itemRefs: batchItems.map(b => b.transrefno),
      });

      toast.success(`Sale completed: KES${cartTotal.toFixed(0)} [${refs.uploadrefno}]`);
      setCart([]);

      // Refresh cumulative weight after sale
      if (selectedFarmer) {
        fetchCumulative(selectedFarmer.farmer_id, viewDate);
      }

      // Clean up photo
      if (photoToUse?.preview) {
        URL.revokeObjectURL(photoToUse.preview);
      }
      setCapturedPhoto(null);
      pendingPhotoRef.current = null;
      try { Haptics.impact({ style: ImpactStyle.Heavy }); } catch {}
    } catch (error) {
      console.error('Sale error:', error);
      toast.error('Failed to complete sale');
    } finally {
      setSubmitting(false);
      setSyncing(false);
    }
  };

  // Farmer search modal filtering - filter strictly by prefix based on mode.
  // v2.10.52: dropped the `crbal != 0` requirement so newly added debtors
  // (no transactions yet) appear in the Debtors picker. Credit balance is
  // still shown in the selected-member card / "View More" dialog when present.
  const [farmerSearchQuery, setFarmerSearchQuery] = useState('');
  const [farmerDisplayLimit, setFarmerDisplayLimit] = useState(50);
  const [itemDisplayLimit, setItemDisplayLimit] = useState(50);

  useEffect(() => {
    if (showFarmerSearch) setFarmerDisplayLimit(50);
  }, [showFarmerSearch]);

  useEffect(() => {
    setFarmerDisplayLimit(50);
  }, [farmerSearchQuery]);

  useEffect(() => {
    if (showItemSearch) setItemDisplayLimit(50);
  }, [showItemSearch]);

  useEffect(() => {
    setItemDisplayLimit(50);
  }, [itemSearchQuery]);

  const prefixFilteredFarmers = useMemo(() => {
    return farmers.filter(f => {
      const cleanId = (f.farmer_id || '').replace(/^#/, '').trim().toUpperCase();
      return isMemberMode ? !cleanId.startsWith('D') : cleanId.startsWith('D');
    });
  }, [farmers, isMemberMode]);

  const filteredFarmers = useMemo(() => {
    if (!farmerSearchQuery.trim()) return prefixFilteredFarmers;
    const query = farmerSearchQuery.toLowerCase();
    return prefixFilteredFarmers.filter(f =>
      f.farmer_id.toLowerCase().includes(query) ||
      f.name.toLowerCase().includes(query)
    );
  }, [prefixFilteredFarmers, farmerSearchQuery]);

  const visibleFarmers = useMemo(() => {
    return filteredFarmers.slice(0, farmerDisplayLimit);
  }, [filteredFarmers, farmerDisplayLimit]);

  const visibleItems = useMemo(() => {
    return filteredItems.slice(0, itemDisplayLimit);
  }, [filteredItems, itemDisplayLimit]);

  const handleFarmerScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollHeight - scrollTop <= clientHeight + 200) {
      if (farmerDisplayLimit < filteredFarmers.length) {
        setFarmerDisplayLimit((prev) => Math.min(prev + 50, filteredFarmers.length));
      }
    }
  };

  const handleItemScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollHeight - scrollTop <= clientHeight + 200) {
      if (itemDisplayLimit < filteredItems.length) {
        setItemDisplayLimit((prev) => Math.min(prev + 50, filteredItems.length));
      }
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#26A69A]">
      {/* Purple Header */}
      <div className="bg-[#5E35B1] text-white px-4 py-3" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => navigate('/')} className="p-1">
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h1 className="text-xl font-semibold">Store</h1>
            {(pendingSalesCount > 0 || storeSoldBags > 0) && (
              <span className="bg-amber-500 text-amber-900 text-xs font-bold px-2 py-0.5 rounded-full">
                {storeSoldBags > 0 ? `${storeSoldBags} bags · ` : ''}{pendingSalesCount} pending
              </span>
            )}
          </div>
          <button
            onClick={() => setShowPhotoAudit(true)}
            className="flex items-center gap-2 px-3 py-1.5 bg-white/20 rounded-lg text-sm font-medium"
          >
            <Image className="h-4 w-4" />
            Audit Photos
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 bg-[#26A69A] px-4 py-3">
        {/* Members/Debtors Toggle */}
        <div className="flex items-center justify-between mb-3">
          <span className="text-white font-medium text-lg">{isMemberMode ? 'Members' : 'Debtors'}</span>
          <button
            onClick={() => {
              setIsMemberMode(!isMemberMode);
              setSelectedFarmer(null);
              setFarmerSearchQuery('');
            }}
            className={`w-12 h-6 rounded-full transition-colors relative ${isMemberMode ? 'bg-gray-700' : 'bg-orange-500'}`}
          >
            <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${isMemberMode ? 'right-0.5' : 'left-0.5'}`} />
          </button>
        </div>

        {/* Member Input Row */}
        <div className="flex gap-1.5 mb-3">
          <input
            ref={farmerInputRef}
            type="tel"
            autoComplete="off"
            placeholder="Enter Member No."
            value={memberNo}
            onChange={(e) => {
              setMemberNo(e.target.value.replace(/\D/g, ""));
            }}
            onKeyDown={(e) => e.key === "Enter" && handleEnter()}
            className="flex-1 px-4 py-3 bg-white border-2 border-gray-300 rounded-lg text-lg font-medium"
          />
          <button
            onClick={handleEnter}
            className="w-12 bg-[#00695C] text-white rounded-lg flex items-center justify-center"
          >
            <CornerDownLeft className="h-5 w-5" />
          </button>
          <button
            onClick={() => setShowFarmerSearch(true)}
            className="w-12 bg-[#00695C] text-white rounded-lg flex items-center justify-center"
          >
            <Search className="h-5 w-5" />
          </button>
          <button
            onClick={handleMemberClear}
            className="w-12 bg-[#E53935] text-white rounded-lg flex items-center justify-center"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Member Info Card */}
        <div className="bg-white rounded-lg p-3 mb-3 border-l-4 border-gray-400">
          <div className="flex justify-between items-start">
            <div>
              <div className="text-sm font-bold text-gray-700">{isMemberMode ? 'MEMBER' : 'DEBTOR'}</div>
              <div className="text-sm text-gray-600">
                {selectedFarmer ? (
                  <>
                    {selectedFarmer.name} [{selectedFarmer.route || 'T000'}] - MULTI OPT =
                    <br />
                    <button
                      onClick={() => setShowViewMore(true)}
                      className="text-[#1565C0] underline font-medium"
                    >
                      [1] -&gt;&gt;VIEW MORE&lt;&lt;
                    </button>
                  </>
                ) : '-'}
              </div>
            </div>
            <div className="text-right">
              <div className="font-medium">{selectedFarmer?.farmer_id || '-'}</div>
              <div className="flex flex-col items-end">
                <div className="text-sm text-gray-600 flex items-center gap-1">
                  {cumulativeLoading ? '...' : (cumulativeWeight !== null ? `${formatWeight(cumulativeWeight)}kg` : '-kg')}
                  <Popover>
                    <PopoverTrigger asChild>
                      <button className="p-1 hover:bg-gray-100 rounded-full transition-colors">
                        <CalendarIcon className="h-3.5 w-3.5 text-gray-400" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="end">
                      <Calendar
                        mode="single"
                        selected={viewDate}
                        onSelect={(date) => date && setViewDate(date)}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                <div className="text-[10px] text-gray-400 font-medium">
                  {psettings?.orgtype === 'C' ? 'Current Season' : format(viewDate, 'MMM yyyy')}
                </div>
              </div>
            </div>
          </div>
          <div className="mt-2 border-t pt-2">
            <div className="text-sm font-bold text-gray-700">CLERK</div>
            <div className="text-sm text-gray-600">{clerkName.toUpperCase()}</div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex gap-2 mb-3">
          <button
            className="flex-1 py-3 bg-[#9E9E9E] text-white font-bold rounded-full opacity-60"
            disabled
          >
            REPRINT
          </button>
          <button
            onClick={() => {
              if (!selectedFarmer) {
                toast.error('Please select a member first');
                return;
              }
              setShowItemSearch(true);
            }}
            className="flex-1 py-3 bg-[#7E57C2] text-white font-bold rounded-full"
          >
            ADD ITEM
          </button>
          <button
            onClick={handleInitiateSale}
            disabled={submitting || cart.length === 0 || cart.some(c => c.quantity <= 0)}
            className="flex-1 py-3 bg-[#7E57C2] text-white font-bold rounded-full disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Camera className="h-4 w-4" />
            {submitting ? 'SUBMITTING...' : 'SUBMIT'}
          </button>
        </div>

        {/* Cart Items */}
        <div className="bg-white rounded-lg overflow-hidden mb-3">
          {cart.length === 0 ? (
            <div className="text-center py-4 text-gray-500 font-medium">
              NO TRANSACTIONS ...
            </div>
          ) : (
            <div className="divide-y">
              {cart.map((cartItem, index) => (
                <div key={cartItem.item.icode} className="flex items-center px-3 py-2 gap-2">
                  <div className="w-8 h-8 border-2 border-gray-300 rounded flex items-center justify-center text-sm font-medium">
                    {index + 1}
                  </div>
                  <div className="flex-1 text-sm">
                    {cartItem.item.descript}[{cartItem.item.sprice}]
                  </div>
                  <input
                    type="number"
                    value={
                      cartItem.rawQuantity !== undefined
                        ? cartItem.rawQuantity
                        : cartItem.quantity === 0
                        ? ''
                        : String(cartItem.quantity)
                    }
                    onFocus={(e) => e.target.select()}
                    onBlur={() => {
                      const updated = [...cart];
                      if (updated[index]) {
                        delete updated[index].rawQuantity;
                        setCart(updated);
                      }
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = parseFloat(raw);
                      handleQuantityChange(index, isNaN(parsed) ? 0 : parsed, raw);
                    }}
                    className="w-14 text-center border rounded py-1 text-sm"
                    min="0.1"
                    step="0.1"
                  />
                  <div className="w-12 text-right font-medium text-sm">
                    {cartItem.lineTotal.toFixed(0)}
                  </div>
                  <button
                    onClick={() => handleRemoveItem(index)}
                    className="w-6 h-6 flex items-center justify-center text-red-500 hover:bg-red-50 rounded"
                    aria-label="Remove item"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Total */}
        <div className="bg-white rounded-lg px-4 py-3 flex justify-between items-center">
          <span className="font-bold text-lg">TOTAL</span>
          <span className="font-bold text-lg">KES{cartTotal.toFixed(0)}</span>
        </div>
      </div>

      {/* Bottom Decoration */}
      <div className="relative h-32 bg-[#26A69A] overflow-hidden">
        <div className="absolute -bottom-16 -right-16 w-48 h-48 rounded-full bg-[#4DD0C5] opacity-60" />
        <div className="absolute -bottom-8 right-16 w-32 h-32 rounded-full bg-[#80DEEA] opacity-40" />
      </div>

      {/* Farmer Search Modal */}
      <Dialog open={showFarmerSearch} onOpenChange={setShowFarmerSearch}>
        <DialogContent className="sm:max-w-md max-h-[85vh] flex flex-col p-0 gap-0" hideCloseButton>
          <DialogHeader className="px-4 py-3 border-b flex flex-row items-center justify-between shrink-0">
            <DialogTitle>SEARCH MEMBER</DialogTitle>
            <button onClick={() => setShowFarmerSearch(false)} className="p-2 bg-[#E53935] text-white rounded">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="p-4 flex flex-col flex-1 min-h-0">
            <input
              type="text"
              placeholder="Search by ID or name..."
              value={farmerSearchQuery}
              onChange={(e) => setFarmerSearchQuery(e.target.value)}
              className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg mb-3 shrink-0"
              autoFocus
            />
            <div className="flex-1 overflow-y-auto space-y-2 min-h-0 pb-32 sm:pb-8" onScroll={handleFarmerScroll}>
              {visibleFarmers.map((farmer, i) => (
                <button
                  key={farmer.farmer_id}
                  onClick={() => {
                    handleSelectFarmer(farmer);
                    setShowFarmerSearch(false);
                    setFarmerSearchQuery('');
                  }}
                  className="w-full flex items-center gap-3 p-2 hover:bg-gray-100 rounded text-left"
                >
                  <div className="w-8 h-8 border-2 border-gray-300 rounded flex items-center justify-center text-sm">
                    {i + 1}
                  </div>
                  <div className="flex-1">
                    <div className="text-sm font-medium">[{farmer.farmer_id}] - {farmer.name}</div>
                  </div>
                </button>
              ))}
              {filteredFarmers.length > visibleFarmers.length && (
                <div className="text-center py-2 text-xs text-gray-500 font-medium">
                  Showing {visibleFarmers.length} of {filteredFarmers.length} members — scroll to view more
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Item Search Modal */}
      <Dialog open={showItemSearch} onOpenChange={setShowItemSearch}>
        <DialogContent className="sm:max-w-md p-0 max-h-[85vh] flex flex-col" hideCloseButton>
          <DialogHeader className="px-4 py-3 border-b flex flex-row items-center justify-between shrink-0">
            <DialogTitle>SEARCH ITEM</DialogTitle>
            <button onClick={() => setShowItemSearch(false)} className="p-2 bg-[#E53935] text-white rounded">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="px-4 pt-4 pb-2 shrink-0">
            <input
              type="text"
              placeholder="Search by name or code..."
              value={itemSearchQuery}
              onChange={(e) => setItemSearchQuery(e.target.value)}
              className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg"
              autoFocus
            />
          </div>
          <div className="flex-1 overflow-y-auto px-4 pb-32 sm:pb-8 space-y-2 min-h-0" onScroll={handleItemScroll}>
            {visibleItems.map((item, i) => (
              <button
                key={item.ID}
                onClick={() => handleAddItem(item)}
                className="w-full flex items-center gap-3 p-2 hover:bg-gray-100 rounded text-left"
              >
                <div className="w-8 h-8 border-2 border-gray-300 rounded flex items-center justify-center text-sm">
                  {i + 1}
                </div>
                <div className="flex-1">
                  <div className="text-sm font-medium">[{item.icode}] - {item.descript}</div>
                  <div className="text-xs text-gray-500">[qty:{item.stockbal}]</div>
                </div>
                <div className="font-medium">{item.sprice.toFixed(1)}</div>
              </button>
            ))}
            {filteredItems.length > visibleItems.length && (
              <div className="text-center py-2 text-xs text-gray-500 font-medium">
                Showing {visibleItems.length} of {filteredItems.length} items — scroll to view more
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* View More Modal - Credit Balance */}
      <Dialog open={showViewMore} onOpenChange={setShowViewMore}>
        <DialogContent className="sm:max-w-md p-0" hideCloseButton>
          <DialogHeader className="px-4 py-3 border-b flex flex-row items-center justify-between bg-[#5E35B1] text-white">
            <DialogTitle className="text-white">{isMemberMode ? 'MEMBER' : 'DEBTOR'} DETAILS</DialogTitle>
            <button onClick={() => setShowViewMore(false)} className="p-2 bg-[#E53935] text-white rounded">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="p-4">
            {selectedFarmer && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-xs text-gray-500 font-medium">ID</div>
                    <div className="text-lg font-bold">{selectedFarmer.farmer_id}</div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 font-medium">ROUTE</div>
                    <div className="text-lg font-bold">{selectedFarmer.route || 'N/A'}</div>
                  </div>
                </div>
                <div>
                  <div className="text-xs text-gray-500 font-medium">NAME</div>
                  <div className="text-lg font-bold">{selectedFarmer.name}</div>
                </div>
                
                {/* Original crbal value */}
                <div className="bg-gray-50 rounded-lg p-3 border">
                  <div className="text-xs text-gray-500 font-medium mb-1">CREDIT BALANCE (RAW)</div>
                  <div className="text-sm font-mono text-gray-700">{selectedFarmer.crbal || 'N/A'}</div>
                </div>
                
                {/* Credit Entries List - Parsed */}
                <div className="bg-gray-100 rounded-lg p-4">
                  <div className="text-xs text-gray-500 font-medium mb-2">CREDIT ENTRIES (PARSED)</div>
                  {parsedCredits.length > 0 ? (
                    <div className="space-y-2">
                      {parsedCredits.map((credit, index) => (
                        <div key={index} className="bg-white rounded p-2 text-sm">
                          <div className="flex justify-between items-center">
                            <span className="font-mono text-gray-600">{credit.code}</span>
                            <span className={`font-bold ${credit.amount < 0 ? 'text-red-600' : 'text-green-600'}`}>
                              {credit.amount.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </span>
                          </div>
                          {credit.description && (
                            <div className="text-xs text-gray-500 mt-1">
                              {credit.code} - {credit.description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-gray-400 text-center text-sm py-2">No credit entries</div>
                  )}
                </div>
                
                {/* Total Credit Balance */}
                <div className="bg-[#5E35B1]/10 rounded-lg p-4 border-2 border-[#5E35B1]">
                  <div className="text-xs text-gray-500 font-medium mb-1">TOTAL CREDIT BALANCE</div>
                  <div className={`text-2xl font-bold ${totalCreditBalance < 0 ? 'text-red-600' : 'text-green-600'}`}>
                    KES {totalCreditBalance.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Photo Capture Modal */}
      <PhotoCapture
        open={showPhotoCapture}
        onClose={() => setShowPhotoCapture(false)}
        onCapture={(blob, preview) => {
          handlePhotoCaptured(blob, preview);
          // PhotoCapture.confirmPhoto() already calls onClose, no need to double-close
          // Longer delay to let React state settle after dialog close
          setTimeout(() => handleSubmit(), 300);
        }}
        title="Capture Buyer Photo"
      />

      {/* Captured Photo Preview */}
      {capturedPhoto && !showPhotoCapture && (
        <div className="fixed bottom-24 right-4 z-40">
          <div className="bg-white rounded-lg shadow-lg p-2 border-2 border-green-500">
            <img 
              src={capturedPhoto.preview} 
              alt="Captured buyer" 
              className="w-16 h-16 object-cover rounded"
            />
            <div className="text-xs text-center text-green-600 font-medium mt-1">✓ Photo</div>
          </div>
        </div>
      )}

      {/* Syncing Overlay */}
      {syncing && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 text-center">
            <div className="animate-spin w-10 h-10 border-4 border-[#7E57C2] border-t-transparent rounded-full mx-auto mb-3" />
            <p className="font-semibold">Processing...</p>
          </div>
        </div>
      )}

      {/* Unified Transaction Receipt Modal */}
      <TransactionReceipt
        data={receiptData}
        open={showReceipt}
        onClose={() => setShowReceipt(false)}
        onPrint={() => setShowReceipt(false)}
      />

      {/* Photo Audit Viewer */}
      <PhotoAuditViewer
        open={showPhotoAudit}
        onClose={() => setShowPhotoAudit(false)}
      />

      {/* Already Served Confirmation Dialog */}
      <Dialog open={showAlreadyServedConfirm} onOpenChange={setShowAlreadyServedConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Already Served Today</DialogTitle>
            <DialogDescription className="text-sm text-gray-700 mt-2">
              Member <strong>{pendingFarmer?.name} ({pendingFarmer?.farmer_id})</strong> has already been served today on Route: <strong className="text-amber-800">{servedInfo?.location || 'Store'}</strong>, Device: <strong className="text-amber-800">{servedInfo?.device || localStorage.getItem('devcode') || 'POS Device'}</strong>.
              <br /><br />
              Do you want to sell to them again?
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-3 justify-end mt-4">
            <button
              onClick={() => {
                setShowAlreadyServedConfirm(false);
                setPendingFarmer(null);
                setServedInfo(null);
              }}
              className="px-4 py-2 bg-gray-200 text-gray-800 rounded-lg font-medium"
            >
              Cancel
            </button>
            <button
              onClick={confirmSelectServedFarmer}
              className="px-4 py-2 bg-[#7E57C2] text-white rounded-lg font-semibold"
            >
              Continue
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Inactive Member Dialog */}
      <InactiveMemberDialog
        open={!!inactiveDialogFarmer}
        farmer={inactiveDialogFarmer ? { id: inactiveDialogFarmer.farmer_id.replace(/^#/, ''), name: inactiveDialogFarmer.name } : null}
        onClose={handleInactiveDialogClose}
      />
    </div>
  );
};

export default Store;
