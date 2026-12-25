import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Store, Info, MoreVertical, Cpu, BarChart3, AlertTriangle, Loader2, UserPlus, CreditCard, Shield, ShieldCheck, Landmark } from 'lucide-react';
import { usePaymentsAccess } from '@/modules/payments/usePaymentsAccess';
import { useSaccoAccess } from '@/modules/sacco/useSaccoAccess';
import { RouteSelector } from '@/components/RouteSelector';
import { SessionSelector } from '@/components/SessionSelector';
import { ProductSelector } from '@/components/ProductSelector';
import { MemberSyncBanner } from '@/components/MemberSyncBanner';
import { OfflineIndicator } from '@/components/OfflineIndicator';
import { SessionExpiredDialog } from '@/components/SessionExpiredDialog';
import { AddMemberModal } from '@/components/AddMemberModal';
import { CloseSessionConfirmDialog } from '@/components/CloseSessionConfirmDialog';
import { isBuyProduce, isStore, isAI } from '@/utils/transtypeUtils';

import { type Route, type Session, type Item } from '@/services/mysqlApi';
import { APP_VERSION, APP_VERSION_CODE } from '@/constants/appVersion';
import { generateMilkSessionId } from '@/utils/sessionMetadata';
import { formatWeight } from '@/utils/weightUtils';
import { isTodayKenyanTime } from '@/lib/utils';
import { useSync } from '@/contexts/SyncContext';
import { useSessionClose } from '@/hooks/useSessionClose';
import { useSessionExpiration } from '@/hooks/useSessionExpiration';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useAuth } from '@/contexts/AuthContext';
import { useIndexedDB } from '@/hooks/useIndexedDB';
import {
  quickReconnect, 
  quickReconnectPrinter, 
  getStoredDeviceInfo, 
  getStoredPrinterInfo,
  isScaleConnected,
  isPrinterConnected,
  type ScaleType 
} from '@/services/bluetooth';
import { isClassicScaleConnected, isClassicPrinterConnected } from '@/services/bluetoothClassic';
import { bt } from '@/services/btConnectionManager';
import { toast } from 'sonner';

// Session persistence keys
const SESSION_STORAGE_KEY = 'active_session_data';

// Read session data once at module level to avoid re-reads
const getInitialSessionData = () => {
  try {
    const saved = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    // v2.10.50: drop legacy coffee sessions cached without SCODE so the user
    // re-selects from the freshly-fetched list (prevents AM/PM fallback on backend).
    try {
      const settings = JSON.parse(localStorage.getItem('app_settings') || '{}');
      if (settings?.orgtype === 'C' && parsed?.session && !parsed.session.SCODE) {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        console.log('[v2.10.50] Cleared legacy coffee session cache (missing SCODE)');
        return null;
      }
    } catch {/* ignore */}
    return parsed;
  } catch (e) { 
    console.error('Failed to restore session:', e); 
  }
  return null;
};

interface DashboardProps {
  userName: string;
  companyName: string;
  isOnline: boolean;
  pendingCount: number;
  pendingMilkCount?: number;
  pendingMilkKgs?: number;
  pendingMilkAmKgs?: number;
  pendingMilkPmKgs?: number;
  unsyncedMilkReceipts?: any[];
  pendingSalesCount?: number;
  // v2.10.60: count of multOpt=0 receipts the sync engine refused to upload (DUPLICATE_SESSION_DELIVERY)
  conflictedReceiptsCount?: number;
  onStartCollection: (route: Route, session: Session, product: Item | null) => void;
  onStartSelling: (route: Route, session: Session, product: Item | null) => void;
  onLogout: () => void;
  onOpenRecentReceipts?: () => void;
  onOpenSupervisor?: () => void; // v2.12.17: Supervisor portal
  onOpenSuperadmin?: () => void; // Superadmin device management portal
  allowZReport?: boolean; // From supervisor mode - controls Z report visibility
}

export const Dashboard = ({
  userName,
  companyName,
  isOnline,
  pendingCount,
  pendingMilkCount = 0,
  pendingMilkKgs = 0,
  pendingMilkAmKgs = 0,
  pendingMilkPmKgs = 0,
  unsyncedMilkReceipts = [],
  pendingSalesCount = 0,
  conflictedReceiptsCount = 0,
  onStartCollection,
  onStartSelling,
  onLogout,
  onOpenRecentReceipts,
  onOpenSupervisor,
  onOpenSuperadmin,
  allowZReport = true,
}: DashboardProps) => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const { visible: paymentsVisible } = usePaymentsAccess();
  const saccoAccess = useSaccoAccess();
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const initialDataRef = useRef(getInitialSessionData());
  
  // Restore session state from localStorage on mount (read once)
  const [selectedRoute, setSelectedRoute] = useState<Route | null>(() => {
    return initialDataRef.current?.route || null;
  });

  const { getUnsyncedReceipts, getUnsyncedSales, getPrintedReceipts, isReady: isDbReady } = useIndexedDB();
  const [localUnsyncedReceipts, setLocalUnsyncedReceipts] = useState<any[]>([]);
  const [localUnsyncedSalesCount, setLocalUnsyncedSalesCount] = useState<number>(0);
  const [storeSoldBags, setStoreSoldBags] = useState<number>(0);
  const [pendingStoreSalesCount, setPendingStoreSalesCount] = useState<number>(0);
  const [pendingAISalesCount, setPendingAISalesCount] = useState<number>(0);

  // Refresh unsynced receipts & sales directly from IndexedDB + Native SQLite
  const refreshUnsyncedReceipts = useCallback(async () => {
    try {
      const idbReceipts = await getUnsyncedReceipts();
      let nativeMilk: any[] = [];
      try {
        const { getUnsyncedFromLocalDB, isNativeStorageAvailable } = await import('@/services/offlineStorage');
        if (isNativeStorageAvailable()) {
          nativeMilk = await getUnsyncedFromLocalDB('milk_collection');
        }
      } catch {/* ignore native err */}

      const idbRefs = new Set((idbReceipts || []).map((r: any) => String(r.reference_no || r.referenceNo || '').trim().toUpperCase()));
      const missingNative = (nativeMilk || []).filter((r: any) => !idbRefs.has(String(r.referenceNo || r.reference_no || '').trim().toUpperCase()));

      const combined = [...(idbReceipts || []), ...missingNative];
      setLocalUnsyncedReceipts(combined);

      // Fetch pending sales counts and store sold bags separately (surviving sync via printed receipts + unsynced sales)
      try {
        const idbSales = await getUnsyncedSales() || [];
        let nativeStoreSales: any[] = [];
        let nativeAiSales: any[] = [];
        const { getUnsyncedFromLocalDB, isNativeStorageAvailable } = await import('@/services/offlineStorage');
        if (isNativeStorageAvailable()) {
          nativeStoreSales = await getUnsyncedFromLocalDB('store_sale') || [];
          nativeAiSales = await getUnsyncedFromLocalDB('ai_sale') || [];
        }
        const idbSaleRefs = new Set(idbSales.map((s: any) => String(s.transrefno || s.reference_no || s.referenceNo || '').trim().toUpperCase()));
        const uniqueNativeStore = nativeStoreSales.filter((s: any) => !idbSaleRefs.has(String(s.referenceNo || s.transrefno || '').trim().toUpperCase()));
        const uniqueNativeAi = nativeAiSales.filter((s: any) => !idbSaleRefs.has(String(s.referenceNo || s.transrefno || '').trim().toUpperCase()));

        const allStoreSales = [...idbSales.filter((s: any) => isStore(s.transtype, false) && s.type !== 'ai'), ...uniqueNativeStore];
        const allAiSales = [...idbSales.filter((s: any) => isAI(s.transtype) || s.type === 'ai'), ...uniqueNativeAi];

        setPendingStoreSalesCount(allStoreSales.length);
        setPendingAISalesCount(allAiSales.length);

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

        const unsyncedTodayBags = allStoreSales
          .filter((r: any) => isTodayKenyanTime(r.transdate ? `${r.transdate}T${r.transtime || '00:00:00'}` : new Date()))
          .reduce((sum: number, r: any) => sum + (Number(r.quantity) || 1), 0);

        const totalBags = Math.max(printedBags, unsyncedTodayBags);
        setStoreSoldBags(totalBags);
        setLocalUnsyncedSalesCount(allStoreSales.length + allAiSales.length);
      } catch {/* ignore sales err */}
    } catch (err) {
      console.warn('[DASHBOARD] Failed to refresh unsynced receipts:', err);
    }
  }, [getUnsyncedReceipts, getUnsyncedSales, getPrintedReceipts]);

  // Sync state on mount, selectedRoute change, receiptSaved, syncComplete, and prop updates
  useEffect(() => {
    if (isDbReady) {
      refreshUnsyncedReceipts();
    }
  }, [isDbReady, selectedRoute, refreshUnsyncedReceipts]);

  useEffect(() => {
    const handleRefresh = () => {
      refreshUnsyncedReceipts();
    };
    const handleItemSyncedRealtime = (e: CustomEvent<{ count?: number; type?: string; receipt?: any }>) => {
      const dec = e.detail?.count || 1;
      if (e.detail?.type === 'milk' || !e.detail?.type) {
        setLocalUnsyncedReceipts(prev => {
          if (!prev || prev.length === 0) return [];
          const normRef = String(e.detail?.receipt?.reference_no || e.detail?.receipt?.referenceNo || '').trim().toUpperCase();
          if (normRef) {
            const filtered = prev.filter(r => String(r.reference_no || r.referenceNo || '').trim().toUpperCase() !== normRef);
            return filtered.length < prev.length ? filtered : prev.slice(dec);
          }
          return prev.slice(dec);
        });
      } else if (e.detail?.type === 'sale') {
        setPendingStoreSalesCount(prev => Math.max(0, prev - dec));
        setLocalUnsyncedSalesCount(prev => Math.max(0, prev - dec));
      } else if (e.detail?.type === 'ai') {
        setPendingAISalesCount(prev => Math.max(0, prev - dec));
        setLocalUnsyncedSalesCount(prev => Math.max(0, prev - dec));
      }
    };
    window.addEventListener('receiptSaved', handleRefresh);
    window.addEventListener('syncComplete', handleRefresh);
    window.addEventListener('itemSyncedRealtime', handleItemSyncedRealtime as EventListener);
    return () => {
      window.removeEventListener('receiptSaved', handleRefresh);
      window.removeEventListener('syncComplete', handleRefresh);
      window.removeEventListener('itemSyncedRealtime', handleItemSyncedRealtime as EventListener);
    };
  }, [refreshUnsyncedReceipts]);

  // Effective unsynced list combining prop and direct local query (deduplicated by reference)
  const effectiveUnsyncedList = useMemo(() => {
    const map = new Map<string, any>();
    const listA = unsyncedMilkReceipts || [];
    const listB = localUnsyncedReceipts || [];

    listA.forEach((r: any) => {
      const key = String(r.reference_no || r.referenceNo || r.orderId || Math.random()).trim().toUpperCase();
      if (key) map.set(key, r);
    });
    listB.forEach((r: any) => {
      const key = String(r.reference_no || r.referenceNo || r.orderId || Math.random()).trim().toUpperCase();
      if (key) map.set(key, r);
    });

    return Array.from(map.values());
  }, [localUnsyncedReceipts, unsyncedMilkReceipts]);

  // v2.12.89: Compute route-specific unsynced KGs grouped by official session.descript
  const routeUnsyncedData = useMemo(() => {
    if (!selectedRoute) {
      return { totalKgs: 0, sessionBreakdown: [] as { name: string; kgs: number }[] };
    }

    const tcode = String(selectedRoute.tcode || '').trim().toUpperCase();
    const descript = String(selectedRoute.descript || '').trim().toUpperCase();
    const ccode = String(selectedRoute.ccode || '').trim().toUpperCase();
    const centerCode = String((selectedRoute as any).center_code || '').trim().toUpperCase();
    const code = String((selectedRoute as any).code || '').trim().toUpperCase();
    const mprefix = String((selectedRoute as any).mprefix || '').trim().toUpperCase();

    // Strip non-alphanumeric for raw comparison (e.g. "T008" vs "008" or "T-008")
    const rawTcode = tcode.replace(/[^A-Z0-9]/g, '');
    const rawDescript = descript.replace(/[^A-Z0-9]/g, '');
    const rawCenter = centerCode.replace(/[^A-Z0-9]/g, '');
    const rawCode = code.replace(/[^A-Z0-9]/g, '');

    const totalsBySession: Record<string, number> = {};
    let totalKgs = 0;

    effectiveUnsyncedList.forEach((r: any) => {
      if (r.type === 'sale') return;
      if (!isBuyProduce(r.transtype)) return; // Only Buy Produce contributes to route/session KGs

      const rRoute = String(r.route || r.route_code || r.center_code || r.memberRoute || '').trim().toUpperCase();
      const rawReceiptRoute = rRoute.replace(/[^A-Z0-9]/g, '');

      // Check if receipt matches selected route
      let matchesRoute = false;

      if (!rRoute) {
        // If receipt has no route tag recorded at all, include it as general pending
        matchesRoute = true;
      } else if (
        (tcode && (rRoute === tcode || rRoute.includes(tcode) || tcode.includes(rRoute))) ||
        (descript && (rRoute === descript || rRoute.includes(descript) || descript.includes(rRoute))) ||
        (ccode && (rRoute === ccode || rRoute.includes(ccode) || ccode.includes(rRoute))) ||
        (centerCode && (rRoute === centerCode || rRoute.includes(centerCode) || centerCode.includes(rRoute))) ||
        (code && (rRoute === code || rRoute.includes(code) || code.includes(rRoute))) ||
        (mprefix && (rRoute === mprefix || rRoute.includes(mprefix) || mprefix.includes(rRoute)))
      ) {
        matchesRoute = true;
      } else if (
        (rawTcode && (rawReceiptRoute === rawTcode || (rawTcode.length >= 2 && rawReceiptRoute.includes(rawTcode)))) ||
        (rawDescript && (rawReceiptRoute === rawDescript || (rawDescript.length >= 3 && (rawReceiptRoute.includes(rawDescript) || rawDescript.includes(rawReceiptRoute))))) ||
        (rawCenter && (rawReceiptRoute === rawCenter || (rawCenter.length >= 2 && rawReceiptRoute.includes(rawCenter)))) ||
        (rawCode && (rawReceiptRoute === rawCode || (rawCode.length >= 2 && rawReceiptRoute.includes(rawCode))))
      ) {
        matchesRoute = true;
      }

      if (matchesRoute) {
        const w = parseFloat(r.weight || r.liters || r.quantity || 0);
        if (!isNaN(w) && w > 0) {
          totalKgs += w;
          // Use official session_descript or session field from receipt
          const rawSession = String(r.session_descript || r.session || (r as any).session_name || 'Session').trim();
          const sessionLabel = rawSession && rawSession !== '0' && rawSession !== 'undefined' ? rawSession : 'Session';
          totalsBySession[sessionLabel] = (totalsBySession[sessionLabel] || 0) + w;
        }
      }
    });

    const sessionBreakdown = Object.entries(totalsBySession).map(([name, kgs]) => ({
      name,
      kgs,
    }));

    return { totalKgs, sessionBreakdown };
  }, [selectedRoute, effectiveUnsyncedList]);

  const [selectedSession, setSelectedSession] = useState<Session | null>(() => {
    return initialDataRef.current?.session || null;
  });
  
  const [selectedProduct, setSelectedProduct] = useState<Item | null>(() => {
    return initialDataRef.current?.product || null;
  });
  
  const [sessionActive, setSessionActive] = useState(() => {
    return initialDataRef.current?.active === true;
  });

  // Session is effectively active only when a route/center AND session/season are both selected
  const effectiveSessionActive = sessionActive && Boolean(selectedRoute) && Boolean(selectedSession);

  const [milkSessionId, setMilkSessionId] = useState<string | null>(() => {
    return initialDataRef.current?.milk_session_id || null;
  });

  const [showCloseConfirmModal, setShowCloseConfirmModal] = useState(false);
  const [nextMilkSessionIdPreview, setNextMilkSessionIdPreview] = useState<string | null>(null);

  // Initialize connection status from actual bluetooth state
  const [scaleConnected, setScaleConnected] = useState(() => isScaleConnected());
  const [printerConnected, setPrinterConnected] = useState(() => isPrinterConnected());
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [availableProductCount, setAvailableProductCount] = useState(0);
  const { syncAllData, isSyncing, isSyncingMembers, memberSyncCount } = useSync();
  const { sessionPrintOnly, periodLabel, produceLabel, isCoffee, settings } = useAppSettings();
  
  // Session expiration monitoring - only active when session is started
  const { 
    isExpired: isSessionExpired, 
    acknowledgeExpiration,
    resetExpiration 
  } = useSessionExpiration({
    session: selectedSession,
    enabled: effectiveSessionActive, // Only monitor when session is active
    checkIntervalMs: 30000, // Check every 30 seconds for responsiveness
  });
  
  // Listen for connection state changes from Settings or other components
  useEffect(() => {
    const handleScaleChange = (e: CustomEvent<{ connected: boolean }>) => {
      // v2.10.69: UI-level sanity check. Even if some module fires
      // scaleConnectionChange(true), only flip the dot green when the truth
      // source (isScaleConnected) agrees. Final defense against printer
      // cross-talk on integrated POS hardware.
      if (e.detail.connected && !isScaleConnected()) {
        console.warn('🚫 [v2.10.69] Dashboard ignored scaleConnectionChange(true) — truth source says no scale');
        return;
      }
      setScaleConnected(e.detail.connected);
    };
    const handlePrinterChange = (e: CustomEvent<{ connected: boolean }>) => {
      setPrinterConnected(e.detail.connected);
    };
    
    window.addEventListener('scaleConnectionChange', handleScaleChange as EventListener);
    window.addEventListener('printerConnectionChange', handlePrinterChange as EventListener);
    
    // v2.11.32: real-time truth-source poll so the dots reflect the actual
    // socket state even when no event fires (silent drops, native reconnects).
    const poll = setInterval(() => {
      const s = isScaleConnected();
      const p = isPrinterConnected();
      setScaleConnected((prev) => (prev === s ? prev : s));
      setPrinterConnected((prev) => (prev === p ? prev : p));
    }, 1500);

    return () => {
      clearInterval(poll);
      window.removeEventListener('scaleConnectionChange', handleScaleChange as EventListener);
      window.removeEventListener('printerConnectionChange', handlePrinterChange as EventListener);
    };
  }, []);

  
  // Session close handler that respects sessPrint setting
  const handleSessionCloseSuccess = useCallback(() => {
    setSessionActive(false);
    setSelectedRoute(null);
    setSelectedSession(null);
    setSelectedProduct(null);
    setMilkSessionId(null);
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }, []);
  
  const {
    canClose,
    isClosing,
    isSyncingForClose,
    pendingSyncCount: sessionPendingCount,
    isSyncComplete,
    closeButtonLabel,
    closeSession,
    confirmZReportPrinted,
    cancelZReportModal
  } = useSessionClose(handleSessionCloseSuccess);

  // Listen for session close events from Z-report page
  useEffect(() => {
    const handleSessionCloseComplete = () => {
      console.log('📝 Session close complete event received');
      handleSessionCloseSuccess();
    };
    
    const handleSessionCloseCancelled = () => {
      console.log('📝 Session close cancelled event received');
      cancelZReportModal();
    };
    
    window.addEventListener('sessionCloseComplete', handleSessionCloseComplete);
    window.addEventListener('sessionCloseCancelled', handleSessionCloseCancelled);
    
    return () => {
      window.removeEventListener('sessionCloseComplete', handleSessionCloseComplete);
      window.removeEventListener('sessionCloseCancelled', handleSessionCloseCancelled);
    };
  }, [handleSessionCloseSuccess, cancelZReportModal]);

  // Memoize date to prevent recalculation on every render
  const currentDate = useMemo(() => {
    return new Date().toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }, []);

  // Persist session state to localStorage whenever it changes
  useEffect(() => {
    // If session is active but milkSessionId is missing or invalid ('0' or not 10 chars), generate one (Dairy orgtype D only)
    let activeMilkId = milkSessionId;
    const cleanMilkId = String(activeMilkId || '').trim();
    if (!isCoffee && sessionActive && (!cleanMilkId || cleanMilkId === '0' || cleanMilkId.length !== 10)) {
      const devcode = localStorage.getItem('devcode') || '';
      activeMilkId = generateMilkSessionId(devcode);
      setMilkSessionId(activeMilkId);
    }

    const sessionData = {
      route: selectedRoute,
      session: selectedSession,
      product: selectedProduct,
      active: sessionActive,
      milk_session_id: (!isCoffee && sessionActive) ? activeMilkId : null,
      timestamp: Date.now()
    };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessionData));
  }, [selectedRoute, selectedSession, selectedProduct, sessionActive, milkSessionId, isCoffee]);

  const handleRouteChange = (route: Route | null) => {
    setSelectedRoute(route);
    // Clear product when route changes (will auto-select if only one)
    setSelectedProduct(null);
    setAvailableProductCount(0); // Reset until ProductSelector reloads
  };

  const handleSessionChange = (session: Session | null) => {
    setSelectedSession(session);
    if (session) {
      const code = (session.Icode || (session as any).SCODE || session.descript || '').toString().trim();
      if (code) {
        localStorage.setItem('user_last_selected_session', code);
      }
    }
    // Reset expiration tracking when user selects a new session
    resetExpiration();
  };
  
  const handleProductChange = (product: Item | null) => {
    setSelectedProduct(product);
  };

  const handleProductsLoaded = useCallback((count: number) => {
    setAvailableProductCount(count);
  }, []);

  const handleNewSession = () => {
    if (selectedRoute && selectedSession) {
      if (!isCoffee) {
        const devcode = localStorage.getItem('devcode') || '';
        const newMilkSessionId = generateMilkSessionId(devcode);
        setMilkSessionId(newMilkSessionId);
        console.log('🥛 [SESSION] New 10-digit milk_session_id generated:', newMilkSessionId);
      } else {
        setMilkSessionId(null);
      }
      setSessionActive(true);
      // Reset expiration when starting a new session
      resetExpiration();
    }
  };
  
  // Handle session expiration - return to session selection
  const handleSessionExpiredSelect = useCallback(() => {
    acknowledgeExpiration();
    setSessionActive(false);
    setSelectedSession(null);
    setMilkSessionId(null);
    // Don't clear route/product - just require new session selection
    toast.info(`Please select an active ${periodLabel.toLowerCase()}`);
  }, [acknowledgeExpiration, periodLabel]);

  // Session close handler with confirmation dialog
  const handleCloseSessionClick = () => {
    if (!isCoffee) {
      const devcode = localStorage.getItem('devcode') || '';
      const nextId = generateMilkSessionId(devcode);
      setNextMilkSessionIdPreview(nextId);
    } else {
      setNextMilkSessionIdPreview(null);
    }
    setShowCloseConfirmModal(true);
  };

  const handleConfirmCloseSession = () => {
    setShowCloseConfirmModal(false);
    closeSession();
  };

  const handleBuyProduce = () => {
    if (!isCoffee && (isSessionExpired || !effectiveSessionActive)) {
      toast.error(`Session is expired or inactive. Please select an active ${periodLabel.toLowerCase()}`);
      return;
    }
    if (!selectedRoute) {
      toast.error('Please select a center/route first');
      return;
    }
    if (!selectedSession) {
      toast.error(`Please select a ${periodLabel.toLowerCase()} first`);
      return;
    }
    if (selectedRoute.allowBuy === false) {
      toast.error('Buy Produce is not enabled for this route');
      return;
    }
    onStartCollection(selectedRoute, selectedSession, selectedProduct);
  };

  const handleSellProduce = () => {
    if (!isCoffee && (isSessionExpired || !effectiveSessionActive)) {
      toast.error(`Session is expired or inactive. Please select an active ${periodLabel.toLowerCase()}`);
      return;
    }
    if (!selectedRoute) {
      toast.error('Please select a center/route first');
      return;
    }
    if (!selectedSession) {
      toast.error(`Please select a ${periodLabel.toLowerCase()} first`);
      return;
    }
    if (selectedRoute.allowSell === false) {
      toast.error('Sell Produce is not enabled for this route');
      return;
    }
    onStartSelling(selectedRoute, selectedSession, selectedProduct);
  };

  const handleReconnect = async () => {
    setIsReconnecting(true);

    const [scaleRes, printerRes] = await Promise.all([
      bt.forceReconnect('scale'),
      bt.forceReconnect('printer'),
    ]);

    if (scaleRes.success) {
      const scaleName = bt.getDeviceName('scale') || 'Scale';
      toast.success(`Scale connected: ${scaleName}`);
    } else {
      toast.error(`Scale reconnect: ${scaleRes.error || 'Failed to connect'}`);
    }

    if (printerRes.success) {
      const printerName = bt.getDeviceName('printer') || 'Printer';
      toast.success(`Printer connected: ${printerName}`);
    } else {
      toast.error(`Printer reconnect: ${printerRes.error || 'Failed to connect'}`);
    }

    setScaleConnected(isScaleConnected() || isClassicScaleConnected());
    setPrinterConnected(isPrinterConnected() || isClassicPrinterConnected());

    setIsReconnecting(false);
  };


  const displayMilkCount = Math.max(effectiveUnsyncedList.length, pendingMilkCount);
  const displaySalesCount = Math.max(localUnsyncedSalesCount, pendingSalesCount);

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-background">
      {/* Member Sync Banner */}
      <MemberSyncBanner 
        isVisible={isSyncingMembers} 
        syncedCount={memberSyncCount} 
      />
      
      {/* Session Close Sync Banner */}
      <MemberSyncBanner 
        isVisible={isSyncingForClose} 
        syncedCount={sessionPendingCount}
        message="Syncing Transactions..."
      />

      {/* ============ TOP SECTION - TEAL/BLUE CONTEXTUAL INFO ============ */}
      <div className="bg-[#26A69A] flex-shrink-0" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        {/* Header Bar */}
        <div className="flex items-center justify-between px-3 py-2">
          <h1 className="text-white font-bold tracking-wide truncate max-w-[75%]" style={{ fontSize: 'clamp(0.875rem, 4vw, 1.125rem)' }}>
            {companyName}
          </h1>
          <div className="relative">
            <button
              onClick={() => setMenuOpen(!menuOpen)}
              className="p-2 hover:bg-white/10 rounded-full transition-colors active:bg-white/20 min-w-[2.75rem] min-h-[2.75rem] flex items-center justify-center"
            >
              <MoreVertical className="h-5 w-5 text-white flex-shrink-0" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-1 w-56 bg-white rounded-lg shadow-xl z-50 py-1 max-h-[70vh] overflow-y-auto">
                  <button onClick={() => { navigate('/settings'); setMenuOpen(false); }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Settings</button>
                  <hr className="my-0.5 border-gray-200" />
                  <button onClick={async () => { setMenuOpen(false); await syncAllData(false, true); }} disabled={isSyncing} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 disabled:opacity-50">{isSyncing ? 'Syncing...' : 'Sync Data'}</button>
                  {allowZReport && (
                    <>
                      <button onClick={() => {
                        if (!navigator.onLine || (pendingCount || 0) > 0) {
                          toast.error('Cannot open Z-Report while offline or with pending transactions.');
                          setMenuOpen(false);
                          return;
                        }
                        navigate('/z-report');
                        setMenuOpen(false);
                      }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Z Report</button>
                      <button onClick={() => {
                        if (!navigator.onLine || (pendingCount || 0) > 0) {
                          toast.error('Cannot open Z-Report while offline or with pending transactions.');
                          setMenuOpen(false);
                          return;
                        }
                        navigate('/z-report?generate=true');
                        setMenuOpen(false);
                      }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Generate Z Report</button>
                      <button onClick={() => {
                        if (!navigator.onLine || (pendingCount || 0) > 0) {
                          toast.error('Cannot open Z-Report while offline or with pending transactions.');
                          setMenuOpen(false);
                          return;
                        }
                        navigate('/z-report?reprint=true');
                        setMenuOpen(false);
                      }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Reprint Z Report</button>
                    </>
                  )}
                  <hr className="my-0.5 border-gray-200" />
                  <button onClick={() => { navigate('/periodic-report'); setMenuOpen(false); }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Periodic Report</button>
                  <button onClick={() => { navigate('/periodic-report?sync=true'); setMenuOpen(false); }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Sync Periodic Report</button>
                  <hr className="my-0.5 border-gray-200" />
                  {paymentsVisible && (
                    <>
                      <button
                        onClick={() => { navigate('/payments'); setMenuOpen(false); }}
                        className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 flex items-center gap-2"
                      >
                        <CreditCard className="h-4 w-4" /> Payments
                      </button>
                      <hr className="my-0.5 border-gray-200" />
                    </>
                  )}
                  {saccoAccess.visible && (
                    <>
                      <button
                        onClick={() => { navigate('/sacco'); setMenuOpen(false); }}
                        className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 flex items-center gap-2"
                      >
                        <Landmark className="h-4 w-4" /> Sacco Portal
                      </button>
                      <hr className="my-0.5 border-gray-200" />
                    </>
                  )}
                  {currentUser?.add_members === true && (
                    <>
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          if (!navigator.onLine) {
                            toast.error('Add Member requires an internet connection');
                            return;
                          }
                          setAddMemberOpen(true);
                        }}
                        className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 flex items-center gap-2"
                      >
                        <UserPlus className="h-4 w-4" />
                        Add Member
                      </button>
                      <hr className="my-0.5 border-gray-200" />
                    </>
                  )}
                  {currentUser?.supervisor === 6 && (
                    <>
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenSupervisor?.();
                        }}
                        className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 flex items-center gap-2"
                      >
                        <Shield className="h-4 w-4" />
                        Supervisor Portal
                      </button>
                      <hr className="my-0.5 border-gray-200" />
                    </>
                  )}
                  {currentUser?.supervisor === 8 && (
                    <>
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenSuperadmin?.();
                        }}
                        className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100 flex items-center gap-2 font-medium"
                      >
                        <ShieldCheck className="h-4 w-4 text-[#26A69A]" />
                        Superadmin
                      </button>
                      <hr className="my-0.5 border-gray-200" />
                    </>
                  )}
                  <button onClick={() => { setMenuOpen(false); onOpenRecentReceipts?.(); }} className="w-full text-left px-4 py-3 text-gray-700 hover:bg-gray-100">Recent Receipts</button>
                  <hr className="my-0.5 border-gray-200" />
                  <button onClick={() => { onLogout(); setMenuOpen(false); }} className="w-full text-left px-4 py-3 text-red-600 hover:bg-red-50">Logout</button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Offline/Pending Sync Banner - positioned BELOW header bar, inside teal section */}
        <OfflineIndicator />

        {/* User Info & Session Status */}
        <div className="text-center px-3 pb-0.5">
          <h2 className="text-white font-bold" style={{ fontSize: 'clamp(1rem, 4.5vw, 1.25rem)' }}>{userName}</h2>
          {sessionActive && selectedSession && selectedRoute ? (
            <div className="mt-0.5 flex flex-col items-center gap-1">
              <div className="inline-flex items-center gap-1 bg-white/15 px-2.5 py-1 rounded-full flex-wrap justify-center">
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse flex-shrink-0" />
                <span className="text-white font-medium" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.8rem)' }}>
                  Active {selectedSession.descript?.trim()} • {selectedRoute.descript?.trim()}
                </span>
              </div>

              {/* Unsynced Offline KGs Badge - route-filtered & official session.descript */}
              {routeUnsyncedData.totalKgs > 0 && (
                <div className="mt-1">
                  {routeUnsyncedData.sessionBreakdown.length > 1 ? (
                    <div className="inline-flex items-center gap-1.5 bg-amber-400 text-gray-950 px-3 py-1.5 rounded-full font-black shadow-md border-2 border-amber-200 tracking-wide text-xs sm:text-sm flex-wrap justify-center">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-ping flex-shrink-0" />
                      {routeUnsyncedData.sessionBreakdown.map((s, idx) => (
                        <span key={s.name} className="flex items-center gap-1">
                          {idx > 0 && <span className="text-gray-700 mr-1">•</span>}
                          <span>{s.name}: {formatWeight(s.kgs)} KG</span>
                        </span>
                      ))}
                      <span className="bg-gray-950 text-amber-300 px-2 py-0.5 rounded-full text-xs font-black ml-0.5">
                        TOTAL: {formatWeight(routeUnsyncedData.totalKgs)} KGS
                      </span>
                    </div>
                  ) : routeUnsyncedData.sessionBreakdown.length === 1 ? (
                    <div className="inline-flex items-center gap-1.5 bg-amber-400 text-gray-950 px-3.5 py-1 rounded-full font-black shadow-md border-2 border-amber-200 tracking-wide">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-ping flex-shrink-0" />
                      <span style={{ fontSize: 'clamp(0.85rem, 3.2vw, 1.1rem)' }}>
                        {routeUnsyncedData.sessionBreakdown[0].name}: {formatWeight(routeUnsyncedData.sessionBreakdown[0].kgs)} KGS (OFFLINE)
                      </span>
                    </div>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 bg-amber-400 text-gray-950 px-3.5 py-1 rounded-full font-black shadow-md border-2 border-amber-200 tracking-wide">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-ping flex-shrink-0" />
                      <span style={{ fontSize: 'clamp(0.85rem, 3.2vw, 1.1rem)' }}>
                        {formatWeight(routeUnsyncedData.totalKgs)} KGS (OFFLINE)
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="text-white/80" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.8rem)' }}>Welcome back</p>
          )}
        </div>

        {/* Date Display */}
        <div className="text-center py-1">
          <span className="text-white font-semibold" style={{ fontSize: 'clamp(0.7rem, 2.5vw, 0.9rem)' }}>{currentDate}</span>
        </div>

        {/* Quick Action Icons */}
        <div className="flex justify-center gap-3 pb-2 flex-wrap px-2">
          <button 
            onClick={() => {
              // Only allow Store navigation when a route is selected
              if (!selectedRoute) {
                toast.error('Please select a route first');
                return;
              }
              // Check if Store is allowed based on selected route's clientFetch
              if (selectedRoute.allowStore === false) {
                toast.error('Store is not enabled for this route');
                return;
              }
              navigate('/store');
            }} 
            className={`flex flex-col items-center active:scale-95 transition-transform ${
              !selectedRoute || selectedRoute.allowStore === false ? 'opacity-50' : ''
            }`}
          >
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-teal-100/80 dark:bg-teal-900/30 border-2 border-teal-200 dark:border-teal-800 flex items-center justify-center shadow-sm flex-shrink-0">
              <Store className="h-5 w-5 sm:h-6 sm:w-6 flex-shrink-0" style={{ color: '#D81B60' }} strokeWidth={1.5} />
            </div>
            <span className="mt-0.5 font-medium text-gray-700 dark:text-gray-200" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>Store</span>
          </button>

          <button 
            onClick={() => {
              // Only allow AI navigation when a route is selected
              if (!selectedRoute) {
                toast.error('Please select a route first');
                return;
              }
              // Check if AI Services is allowed based on selected route's clientFetch = 3
              if (selectedRoute.allowAI === false) {
                toast.error('AI Services is not enabled for this route');
                return;
              }
              navigate('/ai');
            }} 
            className={`flex flex-col items-center active:scale-95 transition-transform ${
              !selectedRoute || selectedRoute.allowAI === false ? 'opacity-50' : ''
            }`}
          >
            <div className="w-9 h-9 sm:w-11 sm:h-11 rounded-full bg-teal-100/80 dark:bg-teal-900/30 border-2 border-teal-200 dark:border-teal-800 flex items-center justify-center shadow-sm flex-shrink-0">
              <Cpu className="h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0" style={{ color: '#D81B60' }} strokeWidth={1.5} />
            </div>
            <span className="mt-0.5 font-medium text-gray-700 dark:text-gray-200" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>AI</span>
          </button>

          <button onClick={() => toast.info(`MADDA SYSTEMS LTD - Milk Collection App v${APP_VERSION}`)} className="flex flex-col items-center active:scale-95 transition-transform">
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-teal-100/80 dark:bg-teal-900/30 border-2 border-teal-200 dark:border-teal-800 flex items-center justify-center shadow-sm flex-shrink-0">
              <BarChart3 className="h-5 w-5 sm:h-6 sm:w-6 flex-shrink-0" style={{ color: '#D81B60' }} strokeWidth={1.5} />
            </div>
            <span className="mt-0.5 font-medium text-gray-700 dark:text-gray-200" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>About</span>
          </button>

          {currentUser?.supervisor === 6 && (
            <button
              onClick={() => onOpenSupervisor?.()}
              className="flex flex-col items-center active:scale-95 transition-transform"
            >
              <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-teal-100/80 dark:bg-teal-900/30 border-2 border-teal-200 dark:border-teal-800 flex items-center justify-center shadow-sm flex-shrink-0">
                <Shield className="h-5 w-5 sm:h-6 sm:w-6 flex-shrink-0" style={{ color: '#D81B60' }} strokeWidth={1.5} />
              </div>
              <span className="mt-0.5 font-medium text-gray-700 dark:text-gray-200" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>Admin</span>
            </button>
          )}
        </div>
      </div>

      {/* ============ CURVED DIVIDER ============ */}
      <div className="relative h-4 flex-shrink-0">
        <svg viewBox="0 0 100 20" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
          <path d="M0,0 L0,8 Q50,20 100,8 L100,0 Z" fill="#26A69A" />
        </svg>
      </div>

      {/* ============ BOTTOM SECTION - WHITE ACTION AREA ============ */}
      <div className="flex-1 bg-white dark:bg-background flex flex-col px-3 py-2" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        
        {/* Dynamic Content Area */}
        <div className="flex-1 flex flex-col justify-start pt-1">

          {/* Reconnect and Status Row - Integrated into flow */}
          <div className="flex flex-col items-center gap-2 mb-4">
            <button
              onClick={handleReconnect}
              disabled={isReconnecting}
              className="px-6 py-2 bg-[#7E57C2] text-white font-bold rounded-lg hover:bg-[#6D47B1] active:bg-[#5C37A0] transition-colors disabled:opacity-50 shadow-md min-h-[2.5rem] w-full max-w-[12rem]"
              style={{ fontSize: 'clamp(0.75rem, 3vw, 0.875rem)' }}
            >
              {isReconnecting ? 'RECONNECTING...' : 'RECONNECT'}
            </button>

            {/* v2.11.33: solid inline-styled dots (no blink animation, no
                palette classes) so WebView 51 always renders live status. */}
            <div className="flex justify-center gap-4 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span style={{ width: '10px', height: '10px', borderRadius: '9999px', flexShrink: 0, backgroundColor: printerConnected ? '#16a34a' : '#dc2626' }} />
                <span style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)', color: printerConnected ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                  {printerConnected ? 'Printer: ON' : 'Printer: OFF'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span style={{ width: '10px', height: '10px', borderRadius: '9999px', flexShrink: 0, backgroundColor: scaleConnected ? '#16a34a' : '#dc2626' }} />
                <span style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)', color: scaleConnected ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                  {scaleConnected ? 'Scale: ON' : 'Scale: OFF'}
                </span>
              </div>
            </div>

          </div>

          {/* Sync Totals - Moved here for visibility during work */}
          <div className="text-center py-1 flex items-center justify-center gap-2 flex-wrap mb-2">
            <span className="text-gray-800 dark:text-gray-200 font-bold tracking-wide" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>
              {produceLabel}: {displayMilkCount}
            </span>
            <span className="text-gray-400">|</span>
            <span className="text-gray-800 dark:text-gray-200 font-bold tracking-wide" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>
              Store Bags: {storeSoldBags}
            </span>
            <span className="text-gray-400">|</span>
            <span className="text-gray-800 dark:text-gray-200 font-bold tracking-wide" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>
              Pending Store: {pendingStoreSalesCount}
            </span>
            <span className="text-gray-400">|</span>
            <span className="text-gray-800 dark:text-gray-200 font-bold tracking-wide" style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}>
              Pending AI: {pendingAISalesCount}
            </span>
            {conflictedReceiptsCount > 0 && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-semibold"
                style={{ fontSize: 'clamp(0.6rem, 2.2vw, 0.7rem)' }}
                title="One or more offline receipts could not be uploaded because the server already has a delivery for that farmer in this session. Open Recent Receipts to review."
              >
                ⚠ {conflictedReceiptsCount} stuck
              </span>
            )}
          </div>
          {effectiveSessionActive ? (
            <div className="space-y-3">
              {/* Sync Warning Banner when sessPrint=1 and sync incomplete */}
              {sessionPrintOnly && !isSyncComplete && (
                <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 flex items-center gap-3">
                  <AlertTriangle className="h-5 w-5 text-amber-600 flex-shrink-0" />
                  <div className="flex-1">
                    <p className="text-amber-800 font-semibold text-sm">Sync Required</p>
                    <p className="text-amber-700 text-xs">
                      {sessionPendingCount} transaction{sessionPendingCount !== 1 ? 's' : ''} pending sync. 
                      Session close will sync and print Z-report.
                    </p>
                  </div>
                </div>
              )}
              
              {/* Close Session */}
              <div className="flex justify-center">
                <button
                  onClick={handleCloseSessionClick}
                  disabled={!canClose}
                  className="px-6 py-2.5 bg-[#7E57C2] text-white font-bold rounded-lg hover:bg-[#6D47B1] active:bg-[#5C37A0] transition-colors shadow-md min-h-[2.75rem] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                  style={{ fontSize: 'clamp(0.75rem, 3vw, 0.875rem)' }}
                >
                  {(isClosing || isSyncing) && (
                    <Loader2 className="h-4 w-4 animate-spin flex-shrink-0" />
                  )}
                  {closeButtonLabel}
                </button>
              </div>

              {/* Buy/Sell Buttons */}
              <div className="flex justify-center gap-3 flex-wrap">
                <button
                  onClick={handleBuyProduce}
                  disabled={selectedRoute?.allowBuy === false || isSessionExpired || !sessionActive}
                  className={`flex-1 max-w-[10rem] py-2.5 bg-[#7E57C2] text-white font-bold italic rounded-lg hover:bg-[#6D47B1] active:bg-[#5C37A0] transition-colors shadow-md min-h-[2.75rem] disabled:opacity-50 disabled:cursor-not-allowed`}
                  style={{ fontSize: 'clamp(0.75rem, 3vw, 0.875rem)' }}
                >
                  Buy Produce
                </button>
                <button
                  onClick={handleSellProduce}
                  disabled={selectedRoute?.allowSell === false || isSessionExpired || !sessionActive}
                  className={`flex-1 max-w-[10rem] py-2.5 bg-[#7E57C2] text-white font-bold italic rounded-lg hover:bg-[#6D47B1] active:bg-[#5C37A0] transition-colors shadow-md min-h-[2.75rem] disabled:opacity-50 disabled:cursor-not-allowed`}
                  style={{ fontSize: 'clamp(0.75rem, 3vw, 0.875rem)' }}
                >
                  Sell Produce
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 max-w-sm mx-auto w-full">
              {/* Route Selector */}
              <div className="bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden min-h-[2.75rem]">
                <RouteSelector
                  selectedRoute={selectedRoute?.tcode || ''}
                  onRouteChange={handleRouteChange}
                  disabled={false}
                />
              </div>

              {/* Session Selector */}
              <div className="bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden min-h-[2.75rem]">
                <SessionSelector
                  selectedSession={selectedSession?.descript || ''}
                  onSessionChange={handleSessionChange}
                  disabled={false}
                  periodLabel={periodLabel}
                />
              </div>

              {/* Product Selector - only shows if route has invtype=01 products */}
              {selectedRoute && (
                <div className="bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden">
                  <ProductSelector
                    selectedProduct={selectedProduct}
                    onProductChange={handleProductChange}
                    routeCode={selectedRoute.tcode}
                    disabled={false}
                    onProductsLoaded={handleProductsLoaded}
                  />
                </div>
              )}

              {/* New Session Button */}
              <div className="flex justify-center pt-1">
                <button
                  onClick={handleNewSession}
                  disabled={!selectedRoute || !selectedSession || (availableProductCount !== 1 && !selectedProduct)}
                  className="px-6 py-2.5 bg-[#7E57C2] text-white font-bold rounded-lg hover:bg-[#6D47B1] active:bg-[#5C37A0] transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-md min-h-[2.75rem]"
                  style={{ fontSize: 'clamp(0.75rem, 3vw, 0.875rem)' }}
                >
                  NEW {periodLabel.toUpperCase()}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      
      {/* Version Label */}
      <div className="py-2 text-center bg-gray-50 border-t border-gray-100">
        <span className="text-[10px] text-gray-400 font-mono">
          v{APP_VERSION} ({APP_VERSION_CODE})
        </span>
      </div>

      {/* Session Expired Dialog - blocks data entry but NOT syncing */}
      <SessionExpiredDialog
        open={isSessionExpired}
        sessionName={selectedSession?.descript}
        periodLabel={periodLabel}
        pendingCount={pendingCount}
        onSelectSession={handleSessionExpiredSelect}
      />

      {/* Add Member Modal — only mounted for authorized users */}
      {currentUser?.add_members === true && (
        <AddMemberModal
          open={addMemberOpen}
          onClose={() => setAddMemberOpen(false)}
        />
      )}

      {/* Close Session Confirmation Dialog */}
      <CloseSessionConfirmDialog
        open={showCloseConfirmModal}
        currentMilkSessionId={milkSessionId}
        nextMilkSessionId={nextMilkSessionIdPreview}
        onConfirm={handleConfirmCloseSession}
        onCancel={() => setShowCloseConfirmModal(false)}
        orgtype={settings?.orgtype || (isCoffee ? 'C' : 'D')}
      />
    </div>
  );
};
