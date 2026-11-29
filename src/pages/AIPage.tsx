import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { formatWeight } from '@/utils/weightUtils';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { mysqlApi, type Item, type Farmer, type CreditType, type Session } from '@/services/mysqlApi';
import { toast } from 'sonner';
import { ArrowLeft, Search, X, CornerDownLeft, Wifi, WifiOff, Beef, Calendar as CalendarIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { format } from 'date-fns';
import { useIndexedDB } from '@/hooks/useIndexedDB';
import { useSalesSync } from '@/hooks/useSalesSync';
import { useFarmerResolution, isFarmerInactive } from '@/hooks/useFarmerResolution';
import { InactiveMemberDialog } from '@/components/InactiveMemberDialog';
import { generateDeviceFingerprint } from '@/utils/deviceFingerprint';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { API_CONFIG } from '@/config/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { CowDetailsModal, type CowDetails } from '@/components/CowDetailsModal';
import { generateReferenceWithUploadRef, generateTransRefOnly } from '@/utils/referenceGenerator';
import { TransactionReceipt, createAIReceiptData, type ReceiptData } from '@/components/TransactionReceipt';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useReprint } from '@/contexts/ReprintContext';
import type { ReprintItem } from '@/components/ReprintModal';
import { saveToLocalDB, markNativeRecordSynced } from '@/services/offlineStorage';
import { TRANSTYPE_AI, isAI } from '@/utils/transtypeUtils';
import { getTimeoutSignal } from '@/utils/abortUtils';
import { resolveSessionMetadata, resolveDashboardActiveSession, resolveDashboardActiveRoute } from '@/utils/sessionMetadata';

interface CartItem {
  item: Item;
  quantity: number;
  lineTotal: number;
  cowDetails?: CowDetails; // Cow details for AI items
}

interface ParsedCredit {
  code: string;
  amount: number;
  description: string;
}

const AIPage = () => {
  const navigate = useNavigate();
  const { isAuthenticated, currentUser } = useAuth();
  const { settings: psettings, storePrintCopies } = useAppSettings();
  const [items, setItems] = useState<Item[]>([]);
  const [hasRoutes, setHasRoutes] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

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

  // Cow details modal state - triggered ONLY after item is added
  const [showCowDetailsModal, setShowCowDetailsModal] = useState(false);
  const [pendingItem, setPendingItem] = useState<Item | null>(null);

  // Receipt modal state
  const [showReceipt, setShowReceipt] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);

  // Clerk info - user_id for tracking, clerkName for display
  const userId = currentUser?.user_id || 'unknown';
  const clerkName = currentUser?.username || currentUser?.user_id || 'Unknown';

  // Active session state for CAN column
  const [activeSession, setActiveSession] = useState<Session | null>(null);

  // v2.12.20: Resolve the active route (store/center) selected on the Dashboard.
  const routeName = useMemo(() => resolveDashboardActiveRoute()?.descript || '', []);

  // clientFetch from route data (6=AI) - initialize eagerly from cache to never block offline use
  const [clientFetch, setClientFetch] = useState<number>(() => {
    const cached = localStorage.getItem('ai_clientFetch') || localStorage.getItem('active_session_data');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed?.route?.clientFetch) return parsed.route.clientFetch;
      } catch {
        const num = parseInt(cached, 10);
        if (!isNaN(num)) return num;
      }
    }
    return 6; // Default fallback for AI (6)
  });

  // Cumulative weight state (matching Store.tsx)
  const [cumulativeWeight, setCumulativeWeight] = useState<number | null>(null);
  const [cumulativeLoading, setCumulativeLoading] = useState(false);
  const [viewDate, setViewDate] = useState<Date>(new Date());

  const { getFarmers, getItems, isReady, getFarmerCumulative, getFarmerTotalCumulative, getUnsyncedSales } = useIndexedDB();
  const { saveOfflineSale, syncPendingSales } = useSalesSync();
  const { addAIReceipt } = useReprint();

  // Pending AI sales count for header indicator
  const [pendingAISalesCount, setPendingAISalesCount] = useState(0);

  const updatePendingAISalesCount = useCallback(async () => {
    if (!isReady) return;
    try {
      const sales = await getUnsyncedSales();
      const aiSales = sales.filter((r: any) => {
        return isAI(r.transtype) || r.type === 'ai';
      });
      setPendingAISalesCount(aiSales.length);
    } catch {
      // ignore
    }
  }, [isReady, getUnsyncedSales]);

  useEffect(() => {
    updatePendingAISalesCount();
    const interval = setInterval(updatePendingAISalesCount, 10000);
    const handleItemSynced = (e: CustomEvent<{ count?: number; type?: string }>) => {
      if (e.detail?.type === 'ai' || e.detail?.type === 'sale') {
        const dec = e.detail?.count || 1;
        setPendingAISalesCount(prev => Math.max(0, prev - dec));
      }
    };
    window.addEventListener('itemSyncedRealtime', handleItemSynced as EventListener);
    return () => {
      clearInterval(interval);
      window.removeEventListener('itemSyncedRealtime', handleItemSynced as EventListener);
    };
  }, [updatePendingAISalesCount]);

  // Online status tracking
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  // Fetch cumulative weight for selected farmer
  const fetchCumulative = useCallback(async (farmerId: string, date: Date) => {
    if (!farmerId || !isReady) {
      setCumulativeWeight(null);
      return;
    }

    const fingerprint = await generateDeviceFingerprint();
    const ymd = date.toISOString().split('T')[0];
    const scode = activeSession?.SCODE;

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
        console.warn('[AI] Local cumulative lookup failed:', err);
      }
      return null;
    };

    if (!navigator.onLine) {
      const localWeight = await getLocal();
      setCumulativeWeight(localWeight !== null ? localWeight : 0);
      return;
    }

    try {
      setCumulativeLoading(true);
      const response = await mysqlApi.farmerFrequency.getMonthlyFrequency(
        farmerId,
        fingerprint,
        undefined,
        scode,
        ymd
      );
      if (response.success && response.data) {
        setCumulativeWeight(response.data.cumulative_weight);
      } else {
        const localWeight = await getLocal();
        setCumulativeWeight(localWeight !== null ? localWeight : 0);
      }
    } catch (error) {
      console.warn('[AI] Failed to fetch cumulative from API:', error);
      const localWeight = await getLocal();
      setCumulativeWeight(localWeight !== null ? localWeight : 0);
    } finally {
      setCumulativeLoading(false);
    }
  }, [isReady, getFarmerCumulative, getFarmerTotalCumulative, activeSession?.SCODE]);

  // Update cumulative weight when farmer or viewDate changes
  useEffect(() => {
    if (selectedFarmer) {
      fetchCumulative(selectedFarmer.farmer_id, viewDate);
    } else {
      setCumulativeWeight(null);
    }
  }, [selectedFarmer, viewDate, fetchCumulative]);

  // Fetch active session on mount.
  // v2.10.56: PRIORITY → Dashboard selection (same source as Buy/Sell), so AI
  // never drifts to a different SCODE just because the server time window rolled.
  // The backend /api/sessions/active endpoint is kept ONLY as a cold-start
  // fallback (when the operator hasn't opened the Dashboard yet on this device).
  const loadActiveSession = async () => {
    try {
      // 1. Try Dashboard-persisted session first (matches Buy/Sell behavior)
      const dashboardSession = resolveDashboardActiveSession();
      if (dashboardSession && (dashboardSession.SCODE || dashboardSession.descript)) {
        setActiveSession(dashboardSession as Session);
        console.log('[AI] Active session from Dashboard:', dashboardSession.SCODE || dashboardSession.descript);
        return;
      }

      // 2. Fallback: backend time-based lookup (cold-start only)
      const deviceFingerprint = await generateDeviceFingerprint();
      const response = await mysqlApi.sessions.getActive(deviceFingerprint);
      if (response.success && response.data) {
        setActiveSession(response.data);
        console.log('[AI] Active session from backend fallback:', response.data.SCODE);
      }
    } catch (error) {
      console.warn('[AI] Failed to load active session:', error);
    }
  };

  // Check authentication
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  // Track online status
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      // Auto-sync pending AI transactions when back online
      syncPendingSales();
    };
    const handleOffline = () => setIsOnline(false);
    
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [syncPendingSales]);

  useEffect(() => {
    if (!isReady) return;
    const timer = setTimeout(() => {
      checkRoutesAndLoadItems();
      loadFarmers();
      loadCreditTypes();
      loadActiveSession();
      // Sync any pending AI transactions on load
      if (navigator.onLine) {
        syncPendingSales();
      }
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

  // Parse crbal string into structured entries with descriptions
  const parsedCredits = useMemo<ParsedCredit[]>(() => {
    if (!selectedFarmer?.crbal || typeof selectedFarmer.crbal !== 'string' || !selectedFarmer.crbal.trim()) {
      return [];
    }
    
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
          } else if (response.ok) {
            const data = await response.json();
            const routes = data.data || [];
            const routesExist = data.success && routes.length > 0;
            setHasRoutes(routesExist);
            
            // Extract clientFetch from the first AI-enabled route
            const aiRoute = routes.find((route: { allowAI?: boolean; clientFetch?: number }) => route.allowAI === true);
            if (aiRoute?.clientFetch !== undefined && aiRoute?.clientFetch !== null) {
              setClientFetch(aiRoute.clientFetch);
              localStorage.setItem('ai_clientFetch', String(aiRoute.clientFetch));
              console.log('[AI] clientFetch from route:', aiRoute.clientFetch);
            }
            
            if (!routesExist) {
              setItems([]);
              setLoading(false);
              return;
            }
          } else {
            setHasRoutes(true);
            // Restore clientFetch from cache for non-ok responses
            const cachedCF = localStorage.getItem('ai_clientFetch');
            if (cachedCF) setClientFetch(parseInt(cachedCF, 10));
          }
        } catch (err) {
          setHasRoutes(true);
          // Restore clientFetch from cache for offline use
          const cachedCF = localStorage.getItem('ai_clientFetch');
          if (cachedCF) setClientFetch(parseInt(cachedCF, 10));
        }
      } else {
        setHasRoutes(true);
      }
      
      await loadItems();
    } catch (error) {
      setHasRoutes(true);
      setLoading(false);
    }
  };

  const loadFarmers = async (forceRemote = false) => {
    try {
      const localFarmers = await getFarmers();
      if (localFarmers.length > 0) {
        setFarmers(localFarmers);
      }
      if (forceRemote && navigator.onLine) {
        try {
          const deviceFingerprint = await generateDeviceFingerprint();
          const response = await mysqlApi.farmers.getByDevice(deviceFingerprint);
          if (response.success && response.data && response.data.length > 0) {
            setFarmers(response.data);
          }
        } catch (remoteErr) {
          console.warn('[AIPage] Remote farmer refresh failed:', remoteErr);
        }
      }
    } catch (error) {
      console.error('Failed to load farmers:', error);
    }
  };

  // Refresh farmers when a new member is added from the Dashboard
  useEffect(() => {
    const handler = () => {
      console.log('[AIPage] membersUpdated event received — refreshing farmers');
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
      // Filter cached items to only show AI items (invtype = '06')
      const cachedAIItems = cachedItems.filter((item: Item & { invtype?: string }) => 
        item.invtype === '06'
      );
      if (cachedAIItems.length > 0) {
        setItems(cachedAIItems);
      }
      
      // If online, fetch fresh AI items from backend with invtype filter
      if (navigator.onLine) {
        const deviceFingerprint = await generateDeviceFingerprint();
        const response = await mysqlApi.items.getAll(deviceFingerprint, '06');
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

  // Use shared farmer resolution hook with strict prefix enforcement so a
  // debtor ID (D…) can't be selected while Members is active (and vice versa).
  const { resolveFarmerId, resolveAndSelect } = useFarmerResolution({
    farmers,
    isMemberMode,
    enforcePrefix: true,
  });

  const handleSelectFarmer = (farmer: Farmer) => {
    if (isFarmerInactive(farmer)) {
      setInactiveDialogFarmer(farmer);
      setShowFarmerSearch(false);
      return;
    }
    setSelectedFarmer(farmer);
    setMemberNo(farmer.farmer_id);
    setShowFarmerSearch(false);
    setFarmerSearchQuery('');
  };

  const handleInactiveDialogClose = () => {
    setInactiveDialogFarmer(null);
    setSelectedFarmer(null);
    setMemberNo('');
  };

  // Handle Enter key on member input
  const handleEnter = () => {
    if (!memberNo.trim()) return;
    resolveAndSelect(memberNo, (farmer) => {
      handleSelectFarmer(farmer);
    });
  };

  // Clear member selection
  const handleMemberClear = () => {
    setMemberNo('');
    setSelectedFarmer(null);
    setCart([]);
    try { Haptics.impact({ style: ImpactStyle.Light }); } catch { }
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

  // Handle item selection from search - this triggers cow details popup
  const handleSelectItem = (item: Item) => {
    // Close item search dialog
    setShowItemSearch(false);
    setItemSearchQuery('');
    
    // Store pending item and show cow details modal
    setPendingItem(item);
    setShowCowDetailsModal(true);
    
    try { Haptics.impact({ style: ImpactStyle.Medium }); } catch { }
  };

  // Handle saving cow details - adds item to cart with details
  const handleSaveCowDetails = (details: CowDetails) => {
    if (!pendingItem) return;
    
    const existingIndex = cart.findIndex(c => c.item.icode === pendingItem.icode);
    if (existingIndex >= 0) {
      // Update existing item with new cow details (each entry is separate)
      const updated = [...cart];
      updated[existingIndex].quantity += 1;
      updated[existingIndex].lineTotal = updated[existingIndex].quantity * pendingItem.sprice;
      // Keep only the latest cow details (or could create separate entries)
      updated[existingIndex].cowDetails = details;
      setCart(updated);
    } else {
      // Add new item with cow details
      setCart([...cart, { 
        item: pendingItem, 
        quantity: 1, 
        lineTotal: pendingItem.sprice,
        cowDetails: details 
      }]);
    }
    
    // Clear pending item and close modal
    setPendingItem(null);
    setShowCowDetailsModal(false);
    
    toast.success(`Added ${pendingItem.descript} with cow details`);
    try { Haptics.impact({ style: ImpactStyle.Medium }); } catch { }
  };

  // Handle closing cow details modal without saving
  const handleCloseCowDetails = () => {
    setPendingItem(null);
    setShowCowDetailsModal(false);
  };

  // Update item quantity
  const handleQuantityChange = (index: number, newQty: number) => {
    if (newQty <= 0) {
      setCart(cart.filter((_, i) => i !== index));
    } else {
      const updated = [...cart];
      updated[index].quantity = newQty;
      updated[index].lineTotal = newQty * updated[index].item.sprice;
      setCart(updated);
    }
  };

  // Calculate total
  const cartTotal = cart.reduce((sum, c) => sum + c.lineTotal, 0);

  // Submit AI transaction
  const handleSubmit = async () => {
    if (!selectedFarmer) {
      toast.error('Please select a member first');
      return;
    }
    if (cart.length === 0) {
      toast.error('Please add items to cart');
      return;
    }

    // Guard: block submission if devcode is missing (device not approved)
    const devcode = localStorage.getItem('devcode');
    if (!devcode) {
      toast.error('Device not configured. Please ensure device is approved.');
      return;
    }

    if (clientFetch === undefined || clientFetch === null) {
      console.warn('[AI] clientFetch is undefined — using persistent cache fallback');
    }

    setSubmitting(true);
    const deviceFingerprint = await generateDeviceFingerprint();

    try {
      // Generate AI transaction reference (transtype = 3 for AI)
      const refs = await generateReferenceWithUploadRef('ai', clientFetch);
      if (!refs) {
        toast.error('Failed to generate reference number');
        setSubmitting(false);
        return;
      }

      // Build AI transaction data — each cart item needs a unique transrefno
      let currentTransRefNo = refs.transrefno;
      // v2.10.66: collect every per-item transrefno used in this batch so the
      // reprint snapshot has a stable identity (survives uploadrefno rollbacks).
      const batchItemRefs: string[] = [];
      for (let i = 0; i < cart.length; i++) {
        const cartItem = cart[i];
        // First item uses the original transrefno; subsequent items get a new one
        if (i > 0) {
          const newRef = await generateTransRefOnly();
          if (!newRef) {
            toast.error('Failed to generate reference for item');
            continue;
          }
          currentTransRefNo = newRef;
        }
        batchItemRefs.push(currentTransRefNo);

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

        const aiTransaction = {
          transrefno: currentTransRefNo,
          uploadrefno: refs.uploadrefno,
          upload_batch_total: cart.length,
          uploadBatchTotal: cart.length,
          transtype: TRANSTYPE_AI, // AI transaction type (6)
          Transtype: TRANSTYPE_AI,
          trans_type: TRANSTYPE_AI,
          farmer_id: selectedFarmer.farmer_id,
          farmer_name: selectedFarmer.name,
          route: selectedRouteTcode || routeName || '', // Active collection route / center selected on Dashboard
          route_tcode: selectedRouteTcode, // Dashboard-selected fm_tanks.tcode
          item_code: cartItem.item.icode,
          icode: cartItem.item.icode,
          product_code: cartItem.item.icode,
          item_name: cartItem.item.descript,
          quantity: cartItem.quantity,
          price: cartItem.item.sprice,
          user_id: userId, // Login user_id for DB userId column
          sold_by: clerkName, // Display name for DB clerk column
          device_fingerprint: deviceFingerprint,
          transdate: currentTransdate,
          transtime: currentTranstime,
          season: sessionMeta.season, // Session SCODE → DB: CAN column (offline-safe)
          session_label: sessionMeta.backend_session, // → DB: session. Coffee=SCODE, Dairy=descript (v2.10.51)
          // Cow details for AI
          cow_name: cartItem.cowDetails?.cowName || '',
          cow_breed: cartItem.cowDetails?.cowBreed || '',
          number_of_calves: cartItem.cowDetails?.numberOfCalves || '',
          bullcode: cartItem.cowDetails?.bullCode || '',
          bullname: cartItem.cowDetails?.bullName || '',
          nextheat: cartItem.cowDetails?.nextHeat || '',
        };

        if (navigator.onLine) {
          try {
            // Submit to sales endpoint with transtype=3 for AI
            const result = await mysqlApi.sales.create(aiTransaction);
            if (result && result.success !== false) {
              // v2.12.30: Clear from native storage if it was there
              markNativeRecordSynced(currentTransRefNo).catch(() => {});
              console.log(`✅ AI transaction submitted online: ${refs.transrefno}`);
            } else {
              console.warn('[AI] Online submission returned error, falling back to offline save:', result);
              await saveOfflineSale(aiTransaction);
              saveToLocalDB(currentTransRefNo, 'ai_sale', aiTransaction, userId, deviceFingerprint).catch(() => {});
            }
          } catch (onlineErr) {
            console.warn('[AI] Online submission network exception, saving offline:', onlineErr);
            await saveOfflineSale(aiTransaction);
            saveToLocalDB(currentTransRefNo, 'ai_sale', aiTransaction, userId, deviceFingerprint).catch(() => {});
          }
        } else {
          // Save offline for later sync
          await saveOfflineSale(aiTransaction);
          // Dual-write to native SQLite (fire-and-forget backup)
          saveToLocalDB(currentTransRefNo, 'ai_sale', aiTransaction, userId, deviceFingerprint).catch(() => {});
          console.log(`💾 AI transaction saved offline: ${refs.transrefno}`);
        }
      }

      // Create receipt data using unified helper
      const companyName = localStorage.getItem('device_company_name') || 'DAIRY COLLECTION';
      const receipt = createAIReceiptData(
        cart,
        { id: selectedFarmer.farmer_id, name: selectedFarmer.name, route: selectedFarmer.route },
        { transrefno: refs.transrefno, uploadrefno: refs.uploadrefno, clerkName },
        companyName
      );
      // Apply printCopies from useAppSettings (includes store_print_copies logic)
      receipt.printCopies = storePrintCopies;
      setReceiptData(receipt);
      setShowReceipt(true);

      // Save receipt for reprinting with full item details including cow details
      const reprintItems: ReprintItem[] = cart.map(c => ({
        item_code: c.item.icode,
        item_name: c.item.descript,
        quantity: c.quantity,
        price: c.item.sprice,
        lineTotal: c.lineTotal,
        cowDetails: c.cowDetails,
      }));

      await addAIReceipt({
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
        // v2.10.66: per-item refs anchor the receipt's identity in Recent Receipts
        itemRefs: batchItemRefs,
      });

      const statusMsg = navigator.onLine ? '' : ' (saved offline)';
      toast.success(`AI Service completed${statusMsg}: KES${cartTotal.toFixed(0)} [${refs.transrefno}]`);
      setCart([]);
      try { Haptics.impact({ style: ImpactStyle.Heavy }); } catch { }
    } catch (error) {
      console.error('AI transaction error:', error);
      toast.error('Failed to complete AI transaction');
    } finally {
      setSubmitting(false);
    }
  };

  // Farmer search modal filtering — strict prefix only.
  // v2.10.52: removed the crbal requirement so new debtors are visible.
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
      {/* Purple Header with online status */}
      <div className="bg-[#5E35B1] text-white px-4 py-3" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/')} className="p-1">
            <ArrowLeft className="h-6 w-6" />
          </button>
          <h1 className="text-xl font-bold flex-1">AI Services</h1>
          {pendingAISalesCount > 0 && (
            <span className="bg-amber-500 text-amber-900 text-xs font-bold px-2 py-0.5 rounded-full mr-2">
              {pendingAISalesCount} pending
            </span>
          )}
          {/* Online/Offline indicator */}
          <div className={`flex items-center gap-1 text-xs px-2 py-1 rounded-full ${isOnline ? 'bg-green-500/20' : 'bg-red-500/20'}`}>
            {isOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            <span>{isOnline ? 'Online' : 'Offline'}</span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 bg-[#26A69A] px-4 py-3">
        {/* Member/Debtor Toggle */}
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
            onClick={() => {/* Reprint logic */}}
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
            onClick={handleSubmit}
            disabled={submitting || cart.length === 0}
            className="flex-1 py-3 bg-[#7E57C2] text-white font-bold rounded-full disabled:opacity-50"
          >
            {submitting ? 'SUBMITTING...' : 'SUBMIT'}
          </button>
        </div>

        {/* Transactions/Cart List */}
        <div className="bg-white rounded-lg overflow-hidden mb-3 shadow">
          {cart.length === 0 ? (
            <div className="text-center py-4 text-gray-500 font-medium">
              NO TRANSACTIONS ...
            </div>
          ) : (
            <div className="divide-y">
              {cart.map((cartItem, idx) => (
                <div key={idx} className="p-3 flex justify-between items-center">
                  <div>
                    <p className="font-semibold text-sm">{cartItem.item.descript}</p>
                    <p className="text-xs text-gray-500">
                      Qty: {formatWeight(Number(cartItem.quantity || 0))} × KES{cartItem.item.sprice}
                    </p>
                    {cartItem.cowDetails?.cowName && (
                      <p className="text-[10px] text-purple-600 flex items-center gap-1 mt-1">
                        <Beef className="h-3 w-3" />
                        {cartItem.cowDetails.cowName} ({cartItem.cowDetails.cowBreed || 'Unknown breed'})
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-sm">KES{cartItem.lineTotal.toFixed(0)}</p>
                    <button
                      onClick={() => handleQuantityChange(idx, 0)}
                      className="text-red-500 text-xs mt-1"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>


        {/* Total */}
        <div className="bg-white rounded-lg px-4 py-3 flex justify-between items-center shadow">
          <span className="font-bold text-lg">TOTAL</span>
          <span className="font-bold text-lg">KES {cartTotal.toFixed(2)}</span>
        </div>
      </div>

      {/* Bottom Decoration */}
      <div className="relative h-32 bg-[#26A69A] overflow-hidden">
        <div className="absolute -bottom-16 -right-16 w-48 h-48 rounded-full bg-[#4DD0C5] opacity-60" />
        <div className="absolute -bottom-8 right-16 w-32 h-32 rounded-full bg-[#80DEEA] opacity-40" />
      </div>

      {/* Farmer Search Dialog */}
      <Dialog open={showFarmerSearch} onOpenChange={setShowFarmerSearch}>
        <DialogContent className="sm:max-w-md mx-4 max-h-[80vh] flex flex-col" hideCloseButton>
          <DialogHeader className="flex flex-row items-center gap-2 pb-2">
            <DialogTitle>Search {isMemberMode ? 'Member' : 'Debtor'}</DialogTitle>
            <DialogDescription className="sr-only">
              Search and select a {isMemberMode ? 'member' : 'debtor'} for this AI service transaction
            </DialogDescription>
            <button onClick={() => setShowFarmerSearch(false)} className="ml-auto p-2 bg-[#E53935] text-white rounded">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="mb-3">
            <input
              type="text"
              placeholder="Search by ID or name..."
              value={farmerSearchQuery}
              onChange={(e) => setFarmerSearchQuery(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg"
            />
          </div>
          <div className="flex-1 overflow-y-auto divide-y max-h-[50vh]" onScroll={handleFarmerScroll}>
            {visibleFarmers.map((f) => (
              <button
                key={f.farmer_id}
                onClick={() => handleSelectFarmer(f)}
                className="w-full text-left p-3 hover:bg-gray-50"
              >
                <p className="font-semibold">{f.farmer_id}</p>
                <p className="text-sm text-gray-600">{f.name}</p>
              </button>
            ))}
            {filteredFarmers.length === 0 && (
              <p className="p-4 text-center text-gray-500">No {isMemberMode ? 'members' : 'debtors'} found</p>
            )}
            {filteredFarmers.length > visibleFarmers.length && (
              <p className="p-2 text-center text-xs text-gray-500">
                Showing {visibleFarmers.length} of {filteredFarmers.length} members — scroll to view more
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Item Search Dialog */}
      <Dialog open={showItemSearch} onOpenChange={setShowItemSearch}>
        <DialogContent className="sm:max-w-md mx-4 max-h-[80vh] flex flex-col" hideCloseButton>
          <DialogHeader className="flex flex-row items-center gap-2 pb-2">
            <DialogTitle>Select AI Service</DialogTitle>
            <DialogDescription className="sr-only">
              Choose an AI service to add to this transaction
            </DialogDescription>
            <button onClick={() => setShowItemSearch(false)} className="ml-auto p-2 bg-[#E53935] text-white rounded">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="p-4">
            <input
              type="text"
              placeholder="Search AI services..."
              value={itemSearchQuery}
              onChange={(e) => setItemSearchQuery(e.target.value)}
              className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg mb-4"
            />
            <div className="max-h-[40vh] overflow-y-auto divide-y" onScroll={handleItemScroll}>
              {loading ? (
                <p className="p-4 text-center text-gray-500">Loading...</p>
              ) : filteredItems.length === 0 ? (
                <p className="p-4 text-center text-gray-500">No AI services found</p>
              ) : (
                <>
                  {visibleItems.map((item) => (
                    <button
                      key={item.icode}
                      onClick={() => handleSelectItem(item)}
                      className="w-full text-left p-3 hover:bg-purple-50 transition-colors"
                    >
                      <p className="font-semibold text-[#5E35B1]">{item.descript}</p>
                      <p className="text-sm text-gray-500">
                        {item.icode} - KES {item.sprice}
                      </p>
                    </button>
                  ))}
                  {filteredItems.length > visibleItems.length && (
                    <p className="p-2 text-center text-xs text-gray-500">
                      Showing {visibleItems.length} of {filteredItems.length} items — scroll to view more
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Cow Details Modal - Only appears AFTER item is selected */}
      <CowDetailsModal
        isOpen={showCowDetailsModal}
        onClose={handleCloseCowDetails}
        onSave={handleSaveCowDetails}
        itemName={pendingItem?.descript}
      />

      {/* View More Dialog */}
      <Dialog open={showViewMore} onOpenChange={setShowViewMore}>
        <DialogContent className="sm:max-w-md mx-4">
          <DialogHeader>
            <DialogTitle>Member Details</DialogTitle>
            <DialogDescription className="sr-only">
              View detailed information about the selected member
            </DialogDescription>
          </DialogHeader>
          {selectedFarmer && (
            <div className="space-y-2">
              <p><strong>ID:</strong> {selectedFarmer.farmer_id}</p>
              <p><strong>Name:</strong> {selectedFarmer.name}</p>
              <p><strong>Route:</strong> {selectedFarmer.route || 'N/A'}</p>
              <p><strong>Multi Opt:</strong> {selectedFarmer.multOpt ?? 1}</p>
              {parsedCredits.length > 0 && (
                <div>
                  <strong>Credits:</strong>
                  <ul className="list-disc ml-5">
                    {parsedCredits.map((credit, idx) => (
                      <li key={idx}>
                        {credit.code}: KES {credit.amount.toLocaleString()} {credit.description && `(${credit.description})`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Unified Transaction Receipt Modal */}
      <TransactionReceipt
        data={receiptData}
        open={showReceipt}
        onClose={() => setShowReceipt(false)}
        onPrint={() => setShowReceipt(false)}
      />

      {/* Inactive Member Dialog */}
      <InactiveMemberDialog
        open={!!inactiveDialogFarmer}
        farmer={inactiveDialogFarmer ? { id: inactiveDialogFarmer.farmer_id.replace(/^#/, ''), name: inactiveDialogFarmer.name } : null}
        onClose={handleInactiveDialogClose}
      />
    </div>
  );
};

export default AIPage;
