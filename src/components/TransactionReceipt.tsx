import { useState, useEffect } from 'react';
import { formatWeight, roundWeight, isTwoDecimalScale } from '@/utils/weightUtils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Printer, X, RefreshCw, Check, AlertTriangle } from 'lucide-react';
import { printReceipt, printStoreAIReceipt } from '@/services/bluetooth';
import { mysqlApi } from '@/services/mysqlApi';
import { generateDeviceFingerprint } from '@/utils/deviceFingerprint';
import { resolveDashboardMilkSessionId } from '@/utils/sessionMetadata';
import { toast } from 'sonner';
import type { CowDetails } from '@/components/CowDetailsModal';
import { TRANSTYPE_BUY_PRODUCE, TRANSTYPE_SELL_PRODUCE, TRANSTYPE_STORE, TRANSTYPE_AI, isBuyProduce, isSellProduce, isStore, isAI } from '@/utils/transtypeUtils';

// Transaction types: 1 = Buy Produce, 2 = Sell Produce, 5 = Store, 6 = AI
export type TransactionType = typeof TRANSTYPE_BUY_PRODUCE | typeof TRANSTYPE_SELL_PRODUCE | typeof TRANSTYPE_STORE | typeof TRANSTYPE_AI | number;

// Base transaction item interface
export interface TransactionItem {
  reference_no?: string;
  uploadrefno?: string;
  quantity?: number;
  weight?: number;
  price?: number;
  lineTotal?: number;
  item_code?: string;
  item_name?: string;
  cowDetails?: CowDetails;
}

// Unified receipt data interface
export interface ReceiptData {
  transtype: TransactionType;
  transrefno: string;
  uploadrefno?: string;
  companyName: string;
  // Member info
  memberId: string;
  memberName: string;
  memberRoute?: string;
  // Clerk/Collector info
  clerkName: string;
  // Delivery tracking
  deliveredBy?: string;
  // Date/Time
  transactionDate: Date;
  // Items/Collections
  items: TransactionItem[];
  // Totals
  totalWeight?: number;
  totalAmount?: number;
  // Optional fields
  session?: string;
  productName?: string;
  cumulativeFrequency?: number;
  cumulativeByProduct?: Array<{ icode: string; product_name: string; weight: number }>;
  showCumulativeFrequency?: boolean;
  locationCode?: string;
  locationName?: string;
  routeLabel?: string;
  periodLabel?: string;
  printCopies?: number;
  reprintedAt?: Date;
  orgtype?: string;
  showProductName?: boolean;
  // Sync support - for re-syncing failed transactions
  userId?: string;
  productCode?: string;
  seasonCode?: string;
  entryType?: string;
  isMilkFormat?: boolean; // true = indexed list (produce), false = itemized list (retail)
}

interface TransactionReceiptProps {
  data: ReceiptData | null;
  open: boolean;
  onClose: () => void;
  onPrint?: () => void;
}

// Get receipt title based on data
const getReceiptTitle = (data: ReceiptData): string => {
  if (isSellProduce(data.transtype, data.isMilkFormat)) {
    return 'PURCHASE RECEIPT';
  }
  if (isStore(data.transtype, data.isMilkFormat)) {
    return 'STORE PURCHASE RECEIPT';
  }
  if (isAI(data.transtype)) {
    return 'AI SERVICE RECEIPT';
  }
  if (isBuyProduce(data.transtype)) {
    return 'CUSTOMER DELIVERY RECEIPT';
  }
  return 'TRANSACTION RECEIPT';
};

// Get total label based on data
const getTotalLabel = (data: ReceiptData): string => {
  if (isBuyProduce(data.transtype) || isSellProduce(data.transtype, data.isMilkFormat)) {
    return 'Total Weight [Kgs]';
  }
  if (isStore(data.transtype, data.isMilkFormat) || isAI(data.transtype)) {
    return 'Total Amount [KES]';
  }
  return 'Total';
};

export const TransactionReceipt = ({ 
  data, 
  open, 
  onClose, 
  onPrint 
}: TransactionReceiptProps) => {
  // Track sync state per item by a stable per-row key (NOT reference_no)
  // NOTE: Multiple rows can legitimately share the same reference_no in the UI data.
  // Using a per-row key prevents one successful sync from disabling all rows.
  const [syncingItems, setSyncingItems] = useState<Set<string>>(new Set());
  const [syncedItems, setSyncedItems] = useState<Set<string>>(new Set());
  const [failedItems, setFailedItems] = useState<Set<string>>(new Set());

  // v2.12.12: Handle hardware back button to close modal
  useEffect(() => {
    if (!open) return;

    const handleBackButton = (e: Event) => {
      e.preventDefault();
      onClose();
      console.log('[BACK] Intercepted in TransactionReceipt: closing modal');
    };

    window.addEventListener('ionBackButton', handleBackButton);
    return () => window.removeEventListener('ionBackButton', handleBackButton);
  }, [open, onClose]);

  if (!data) return null;

  const {
    transtype,
    transrefno,
    uploadrefno,
    companyName,
    memberId,
    memberName,
    memberRoute,
    clerkName,
    deliveredBy,
    transactionDate,
    items,
    totalWeight,
    totalAmount,
    session,
    productName,
    cumulativeFrequency,
    cumulativeByProduct,
    showCumulativeFrequency = false,
    locationCode,
    locationName,
    routeLabel = 'Route',
    periodLabel = 'Session',
    printCopies = 1,
    reprintedAt,
    userId,
    productCode,
    seasonCode,
    entryType,
    orgtype,
    showProductName = true
  } = data;

  // Stable sync key per row - uses index since we track by position
  const getItemSyncKey = (index: number) => `${uploadrefno || transrefno}::${index}`;

  /**
   * Get the ACTUAL reference number for an item.
   * CRITICAL: Each item should already have a unique reference_no assigned during capture.
   * We MUST use this exact reference - never derive or generate new ones.
   * If an item somehow lacks a reference_no, that's a data integrity issue that should be flagged.
   */
  const getItemActualReference = (item: TransactionItem, index: number): string | null => {
    const ref = (item.reference_no || '').trim();
    if (ref) return ref;
    
    // Item is missing reference_no - this should not happen in normal flow
    console.error(`[SYNC ERROR] Item at index ${index} is missing reference_no. Cannot sync.`);
    return null;
  };

  const isDuplicateLike = (msg?: string) => {
    const errorMsg = (msg || '').toLowerCase();
    return errorMsg.includes('duplicate') || errorMsg.includes('already exists') || errorMsg.includes('unique');
  };

  /**
   * Confirm a record exists on the backend by its EXACT reference number.
   * IMPORTANT: we only treat it as confirmed if it matches the expected transaction date AND farmer.
   * This prevents the “reference mismatch” false-positive (where an older record is returned).
   */
  const confirmExactOnBackend = async (
    referenceNo: string,
    expected: { dateISO: string; farmerId: string }
  ): Promise<{ confirmed: boolean; mismatchReason?: 'not_found' | 'date_mismatch' | 'farmer_mismatch' }> => {
    try {
      const found = await mysqlApi.milkCollection.getByReference(referenceNo);
      if (!found) return { confirmed: false, mismatchReason: 'not_found' };

      const foundDateISO = found.collection_date
        ? new Date(found.collection_date).toISOString().split('T')[0]
        : null;
      const foundFarmerId = (found.farmer_id || '').replace(/^#/, '').trim();
      const expectedFarmerId = expected.farmerId.replace(/^#/, '').trim();

      if (foundDateISO && foundDateISO !== expected.dateISO) {
        console.warn(`[SYNC] Reference mismatch: ${referenceNo} found on DB date=${foundDateISO}, expected=${expected.dateISO}`);
        return { confirmed: false, mismatchReason: 'date_mismatch' };
      }

      if (foundFarmerId && expectedFarmerId && foundFarmerId !== expectedFarmerId) {
        console.warn(`[SYNC] Reference mismatch: ${referenceNo} found for DB farmer=${foundFarmerId}, expected=${expectedFarmerId}`);
        return { confirmed: false, mismatchReason: 'farmer_mismatch' };
      }

      return { confirmed: true };
    } catch (err) {
      console.error(`[SYNC] Error checking backend for ${referenceNo}:`, err);
      return { confirmed: false, mismatchReason: 'not_found' };
    }
  };

  const formattedDate = transactionDate.toLocaleDateString('en-CA');
  // Use 24-hour format for time (no AM/PM)
  const formattedTime = transactionDate.toLocaleTimeString('en-GB', { 
    hour: '2-digit', 
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });

  // Manual sync handler for a SINGLE item
  const handleSyncItem = async (item: TransactionItem, index: number) => {
    const syncKey = getItemSyncKey(index);
    const refNo = getItemActualReference(item, index);
    
    // CRITICAL: If item has no reference_no, we cannot sync it
    if (!refNo) {
      toast.error(`Record ${index + 1} has no reference number - cannot sync`);
      setFailedItems(prev => new Set(prev).add(syncKey));
      return;
    }
    
    if (!navigator.onLine) {
      toast.error('You are offline. Please connect to sync.');
      return;
    }

    // Prevent duplicate sync attempts
    if (syncingItems.has(syncKey)) {
      console.log(`[SYNC] Already syncing: ${syncKey}`);
      return;
    }

    // Mark as syncing
    setSyncingItems(prev => new Set(prev).add(syncKey));
    setFailedItems(prev => {
      const next = new Set(prev);
      next.delete(syncKey);
      return next;
    });

    try {
      const deviceFingerprint = await generateDeviceFingerprint();
      const expected = {
        dateISO: transactionDate.toISOString().split('T')[0],
        farmerId: memberId.replace(/^#/, '').trim(),
      };

      const normalizedSession = String(session || '').trim() || 'AM';

      const submitOnce = async (referenceNoToUse: string) => {
        console.log(`[SYNC] Submitting: ref=${referenceNoToUse} (row=${syncKey})`);
        const pad2 = (n: number) => String(n).padStart(2, '0');
        const transdate = `${transactionDate.getFullYear()}-${pad2(transactionDate.getMonth() + 1)}-${pad2(transactionDate.getDate())}`;

        return mysqlApi.milkCollection.create({
          reference_no: referenceNoToUse,
          uploadrefno: uploadrefno || referenceNoToUse,
          farmer_id: expected.farmerId,
          farmer_name: memberName.trim(),
          route: (item.route || locationCode || '').trim(),
          session: normalizedSession,
          weight: item.weight || 0,
          user_id: userId,
          clerk_name: clerkName,
          collection_date: transactionDate,
          transdate, // v2.12.60: Explicit local date for server
          device_fingerprint: deviceFingerprint,
          entry_type: (entryType as 'scale' | 'manual') || 'manual',
          product_code: productCode,
          season_code: seasonCode,
          milk_session_id: (item as any).milk_session_id || resolveDashboardMilkSessionId() || undefined,
          transtype,
        });
      };

      // Attempt #1 with the existing (captured) reference
      const result1 = await submitOnce(refNo);
      const duplicateLike1 = isDuplicateLike(result1.error || result1.message);
      const apiOk1 = result1.success || duplicateLike1;

      // Prefer confirming the final reference that backend returns (if any)
      const refCandidates1 = Array.from(
        new Set(
          [result1.reference_no, result1.existing_reference, refNo]
            .map(v => (v || '').trim())
            .filter(Boolean)
        )
      );

      let confirmed = false;
      let mismatch: 'not_found' | 'date_mismatch' | 'farmer_mismatch' | undefined;
      if (apiOk1) {
        for (const candidate of refCandidates1) {
          const check = await confirmExactOnBackend(candidate, expected);
          if (check.confirmed) {
            confirmed = true;
            break;
          }
          mismatch = check.mismatchReason;
        }
      }

      // If we found a reference collision (older record returned), auto-generate a fresh reference and retry once.
      if (!confirmed && mismatch === 'date_mismatch') {
        console.warn(`[SYNC] Reference collision detected for ${refNo}. Generating new reference and retrying once...`);
        const nextRefResp = await mysqlApi.milkCollection.getNextReference(deviceFingerprint);
        const newRef = (nextRefResp.data?.reference_no || '').trim();
        if (newRef) {
          const result2 = await submitOnce(newRef);
          const duplicateLike2 = isDuplicateLike(result2.error || result2.message);
          const apiOk2 = result2.success || duplicateLike2;
          if (apiOk2) {
            const check2 = await confirmExactOnBackend(newRef, expected);
            confirmed = check2.confirmed;
            if (confirmed) {
              toast.success(`Record ${index + 1} synced (new ref ${newRef})`);
            }
          }
        }
      }

      if (confirmed) {
        setSyncedItems(prev => new Set(prev).add(syncKey));
        toast.success(`Record ${index + 1} synced (${refNo})`);
      } else {
        setFailedItems(prev => new Set(prev).add(syncKey));
        toast.error('Sync not confirmed on server');
      }
    } catch (err: any) {
      const errorMsg = (err?.message || '').toLowerCase();
      const ok = errorMsg.includes('duplicate') || errorMsg.includes('already exists');
      const expected = {
        dateISO: transactionDate.toISOString().split('T')[0],
        farmerId: memberId.replace(/^#/, '').trim(),
      };
      const confirmed = ok ? (await confirmExactOnBackend(refNo, expected)).confirmed : false;
      if (confirmed) {
        setSyncedItems(prev => new Set(prev).add(syncKey));
        toast.success(`Record ${index + 1} synced (${refNo})`);
      } else {
        setFailedItems(prev => new Set(prev).add(syncKey));
        toast.error(`Record ${index + 1} sync failed`);
        console.error(`[SYNC] Error syncing ${refNo}:`, err);
      }
    } finally {
      setSyncingItems(prev => {
        const next = new Set(prev);
        next.delete(syncKey);
        return next;
      });
    }
  };

  // Sync all items at once
  const handleSyncAll = async () => {
    if (!navigator.onLine) {
      toast.error('You are offline. Please connect to sync.');
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const syncKey = getItemSyncKey(i);
      // Skip already synced items
      if (!syncedItems.has(syncKey)) {
        await handleSyncItem(item, i);
        // Small delay between syncs to avoid overwhelming the server
        if (i < items.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    }
  };

  const handlePrint = async () => {
    if (printCopies === 0) {
      toast.info('Printing disabled (0 copies configured)');
      onPrint?.();
      return;
    }

    // Format collections for printing (works for all types)
    const collections = items.map((item, index) => ({
      index: index + 1,
      weight: item.weight || item.quantity || 0,
      transrefno: item.reference_no || transrefno
    }));

    const isStoreOrAI = isStore(transtype, data.isMilkFormat) || isAI(transtype);
    // When reprinting a recent receipt for Store/AI, limit to 1 copy regardless of store_print_copies > 1
    const effectivePrintCopies = (reprintedAt && isStoreOrAI) ? 1 : printCopies;

    for (let copy = 0; copy < effectivePrintCopies; copy++) {
      let result: { success: boolean; error?: string };

      if (isStoreOrAI) {
        // Store/AI receipts — use printStoreAIReceipt with full item details
        result = await printStoreAIReceipt({
          companyName,
          memberName,
          memberId,
          memberRoute: memberRoute || '',
          uploadRefNo: uploadrefno || transrefno,
          clerkName,
          deliveredBy,
          items: items.map(item => ({
            item_code: item.item_code || '',
            item_name: item.item_name || '',
            quantity: item.quantity || 1,
            price: item.price || 0,
            lineTotal: item.lineTotal || 0,
            cowDetails: item.cowDetails,
          })),
          totalAmount: totalAmount || 0,
          transactionDate,
          receiptType: isStore(transtype, data.isMilkFormat) ? 'store' : 'ai',
          reprintedAt: reprintedAt
        });
      } else {
        // Milk/Coffee receipts OR Sell Produce receipts — use printReceipt
        result = await printReceipt({
          companyName,
          farmerName: memberName,
          farmerId: memberId,
          route: locationCode || items[0]?.route || '',
          memberRoute: memberRoute || '',
          routeLabel,
          session: session || '',
          periodLabel,
          productName,
          uploadRefNo: uploadrefno || transrefno,
          collectorName: clerkName,
          deliveredBy,
          collections,
          cumulativeFrequency: (showCumulativeFrequency && !isSellProduceTx) ? cumulativeFrequency : undefined,
          cumulativeByProduct: (showCumulativeFrequency && !isSellProduceTx) ? cumulativeByProduct : undefined,
          locationCode,
          locationName,
          collectionDate: transactionDate,
          reprintedAt: reprintedAt,
          receiptTitle: getReceiptTitle(data),
          totalLabel: getTotalLabel(data),
          orgtype,
          showProductName
        });
      }

      if (!result.success) {
        if (result.error?.includes('No printer connected')) {
          toast.info('No Bluetooth printer connected. Opening browser print...');
          window.print();
          break;
        } else {
          toast.error(result.error || 'Failed to print receipt');
          break;
        }
      } else if (copy === effectivePrintCopies - 1) {
        toast.success(`Receipt printed (${effectivePrintCopies} ${effectivePrintCopies === 1 ? 'copy' : 'copies'})`);
      }
      
      if (copy < effectivePrintCopies - 1) {
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }
    
    onPrint?.();
  };

  const isSellProduceTx = isSellProduce(transtype, data.isMilkFormat);
  const isDairy = (orgtype || 'D').trim().toUpperCase() === 'D';

  // Calculate display total
  const displayTotal = (isBuyProduce(transtype) || isSellProduceTx)
    ? formatWeight(totalWeight || 0)
    : totalAmount?.toFixed(2);

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-sm font-mono text-sm">
        <DialogHeader className="pb-0">
          <DialogTitle className="sr-only">Receipt</DialogTitle>
        </DialogHeader>

        <div className="space-y-2">
          {/* Header */}
          <div className="text-center border-b border-dashed pb-2">
            <h3 className="font-bold text-base">{companyName}</h3>
            <p className="text-xs text-muted-foreground">{getReceiptTitle(data)}</p>
          </div>

          {/* Member Info - Shared across all types */}
          <div className="space-y-0.5 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Member NO</span>
              <span className="font-semibold">#{memberId}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Member Name</span>
              <span className="font-medium">{memberName}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Reference NO</span>
              <span className="font-medium">{uploadrefno || transrefno}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Date</span>
              <span className="font-medium">{formattedDate} {formattedTime}</span>
            </div>
          </div>

          {/* Items/Collections List */}
          <div className="border-t border-b border-dashed py-2 space-y-1">
            {/* Product name for milk/coffee (transtype 1 or Sell Produce) */}
            {(isBuyProduce(transtype) || isSellProduceTx) && productName && showProductName && (
              <div className="flex justify-between text-xs mb-1 pb-1 border-b border-dashed">
                <span className="text-muted-foreground">Product</span>
                <span className="font-medium">{productName}</span>
              </div>
            )}
            
            {/* Items display varies by format */}
            {data.isMilkFormat ? (
              // Produce format (Buy Portal & Sell Produce Portal)
              items.map((item, index) => {
                const syncKey = getItemSyncKey(index);
                const rawRef = getItemActualReference(item, index) || `(no ref #${index + 1})`;
                const refNo = rawRef.replace(/-\d+$/, '');
                const hasMissingRef = !item.reference_no;

                return (
                  <div key={syncKey} className="flex items-center justify-between text-xs gap-2">
                    <span className={`flex-1 ${hasMissingRef ? 'text-destructive' : ''}`}>{index + 1}: {refNo}</span>
                    <span className="font-medium">{formatWeight(item.weight || 0)}</span>
                  </div>
                );
              })
            ) : (
              // Retail format (Store & AI Portals)
              items.map((item, index) => {
                const syncKey = getItemSyncKey(index);
                return (
                  <div key={syncKey} className="space-y-0.5">
                    {/* For Store (transtype 5 / 2) - show item name, qty, amount */}
                    {isStore(transtype, data.isMilkFormat) && (
                      <div className="flex justify-between text-xs">
                        <span>{item.item_name} x{formatWeight(Number(item.quantity || 0))}</span>
                        <span className="font-medium">KES {item.lineTotal?.toFixed(0)}</span>
                      </div>
                    )}

                    {/* For AI (transtype 6 / 3) - show item name, qty, amount + cow details */}
                    {isAI(transtype) && (
                      <>
                        <div className="flex justify-between text-xs">
                          <span>{item.item_name} x{formatWeight(Number(item.quantity || 0))}</span>
                          <span className="font-medium">KES {item.lineTotal?.toFixed(0)}</span>
                        </div>
                        {item.cowDetails && (
                          <div className="text-xs text-muted-foreground pl-2 border-l-2 border-dashed ml-1 space-y-0.5">
                            {item.cowDetails.cowName && (
                              <div>Cow: {item.cowDetails.cowName}</div>
                            )}
                            {item.cowDetails.cowBreed && (
                              <div>Breed: {item.cowDetails.cowBreed}</div>
                            )}
                            {item.cowDetails.numberOfCalves && (
                              <div>Calves: {item.cowDetails.numberOfCalves}</div>
                            )}
                            {item.cowDetails.bullCode && (
                              <div>Bull Code: {item.cowDetails.bullCode}</div>
                            )}
                            {item.cowDetails.bullName && (
                              <div>Bull Name: {item.cowDetails.bullName}</div>
                            )}
                            {item.cowDetails.nextHeat && (
                              <div>Next Heat: {item.cowDetails.nextHeat}</div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
          
          {/* Total - adapts based on transaction type */}
          <div className="border-b border-dashed pb-2">
            <div className="flex justify-between text-sm font-bold">
              <span>{getTotalLabel(data)}</span>
              <span>{displayTotal}</span>
            </div>
          </div>

          {/* Footer Info - Shared with optional fields */}
          <div className="space-y-0.5 text-xs">
            {showCumulativeFrequency && !isSellProduceTx && cumulativeFrequency !== undefined && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Cumulative{isDairy ? ':' : ''}</span>
                <span className="font-medium">{formatWeight(cumulativeFrequency)}</span>
              </div>
            )}
            {showCumulativeFrequency && !isSellProduceTx && cumulativeByProduct && cumulativeByProduct.length > 1 && (
              <div className="space-y-0.5 pl-2">
                {cumulativeByProduct.map((prod) => (
                  <div key={prod.icode} className="flex justify-between text-[10px]">
                    <span className="text-muted-foreground">{prod.product_name || prod.icode}</span>
                    <span>{formatWeight(prod.weight)}</span>
                  </div>
                ))}
              </div>
            )}
            {locationCode && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Location</span>
                <span className="font-medium">{locationCode}</span>
              </div>
            )}
            {locationName && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Location Name</span>
                <span className="font-medium">{locationName}</span>
              </div>
            )}
            {memberRoute && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{routeLabel && routeLabel !== 'Route' ? routeLabel : 'Member Route'}</span>
                <span className="font-medium">{memberRoute}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Clerk Name</span>
              <span className="font-medium">{clerkName}</span>
            </div>
            {deliveredBy && (isBuyProduce(transtype) || isSellProduceTx) && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Delivered By</span>
                <span className="font-medium">{deliveredBy}</span>
              </div>
            )}
            {/* ID NO and SIGN fields for Store/AI receipts - EXCLUDING Sell Produce Portal */}
            {(isAI(transtype) || isStore(transtype, data.isMilkFormat)) && (
              <>
                <div className="mt-3 flex items-end gap-2">
                  <span className="text-muted-foreground text-sm whitespace-nowrap">ID NO:</span>
                  <span className="border-b border-dashed border-foreground/40 w-28 min-h-[1.2rem] inline-block"></span>
                </div>
                <div className="mt-2 flex items-end gap-2">
                  <span className="text-muted-foreground text-sm whitespace-nowrap">SIGN:</span>
                  <span className="border-b border-dashed border-foreground/40 w-28 min-h-[1.2rem] inline-block"></span>
                </div>
              </>
            )}
            {session && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{periodLabel}</span>
                <span className="font-medium">{session}</span>
              </div>
            )}
            {/* Footer timestamp - Only show "Reprinted on" for actual reprints */}
            {reprintedAt && (
              <div className="text-center text-muted-foreground pt-1 border-t border-dashed mt-2">
                {(() => {
                  const now = reprintedAt;
                  const y = now.getFullYear();
                  const mo = String(now.getMonth() + 1).padStart(2, '0');
                  const d = String(now.getDate()).padStart(2, '0');
                  const h = String(now.getHours()).padStart(2, '0');
                  const mi = String(now.getMinutes()).padStart(2, '0');
                  const s = String(now.getSeconds()).padStart(2, '0');
                  const prefix = 'Reprinted on ';
                  return `${prefix}${y}-${mo}-${d} at ${h}:${mi}:${s}`;
                })()}
              </div>
            )}
          </div>
        </div>

        {/* Sync status - auto-sync runs in background */}
        {transtype === 1 && syncedItems.size > 0 && syncedItems.size === items.length && (
          <div className="pt-2 border-t border-dashed">
            <div className="flex items-center justify-center gap-2 py-2 text-primary bg-primary/10 rounded-md">
              <Check className="h-4 w-4" />
              <span className="font-medium text-xs">All records synced</span>
            </div>
          </div>
        )}

        <div className="flex gap-2 pt-2">
          <button
            onClick={handlePrint}
            className="flex-1 py-2 bg-primary text-primary-foreground rounded-md font-medium hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
          >
            <Printer className="h-4 w-4" />
            Print
          </button>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-secondary text-secondary-foreground rounded-md font-medium hover:bg-secondary/80 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

// Helper function to convert MilkCollection[] to ReceiptData
export const createMilkReceiptData = (
  receipts: Array<{
    reference_no?: string;
    uploadrefno?: string;
    farmer_id: string;
    farmer_name: string;
    route: string;
    session: string;
    session_descript?: string; // Full session description for display
    weight: number;
    clerk_name: string;
    collection_date: Date;
    product_name?: string;
    // Additional fields for sync support
    user_id?: string;
    product_code?: string;
    season_code?: string;
    entry_type?: string;
    transtype?: number;
    delivered_by?: string;
  }>,
  companyName: string,
  options?: {
    cumulativeFrequency?: number;
    cumulativeByProduct?: Array<{ icode: string; product_name: string; weight: number }>;
    showCumulativeFrequency?: boolean;
    printCopies?: number;
    routeLabel?: string;
    periodLabel?: string;
    locationCode?: string;
    locationName?: string;
    memberRoute?: string;
    deliveredBy?: string;
    reprintedAt?: Date;
    orgtype?: string;
    showProductName?: boolean;
  }
): ReceiptData | null => {
  if (receipts.length === 0) return null;
  
  const first = receipts[0];
  const precision = isTwoDecimalScale() ? 2 : 1;
  const totalWeight = roundWeight(receipts.reduce((sum, r) => sum + roundWeight(Number(r.weight) || 0, precision), 0), precision);
  
  return {
    transtype: (first.transtype as TransactionType) || 1,
    transrefno: first.reference_no || '',
    uploadrefno: first.uploadrefno,
    companyName,
    memberId: first.farmer_id,
    memberName: first.farmer_name,
    memberRoute: options?.memberRoute || (first as any).memberRoute,
    locationCode: options?.locationCode || first.route,
    clerkName: first.clerk_name,
    deliveredBy: options?.deliveredBy || first.delivered_by || undefined,
    transactionDate: new Date(first.collection_date),
    // Use session_descript for display if available, otherwise fall back to session code
    session: first.session_descript || first.session,
    productName: first.product_name,
    items: receipts.map(r => ({
      reference_no: r.reference_no,
      weight: r.weight
    })),
    totalWeight,
    // Sync support fields
    userId: first.user_id,
    productCode: first.product_code,
    seasonCode: first.season_code,
    entryType: first.entry_type,
    isMilkFormat: true,
    ...options
  };
};

// Helper function to create Store receipt data
export const createStoreReceiptData = (
  cartItems: Array<{
    item: { icode: string; descript: string; sprice: number };
    quantity: number;
    lineTotal: number;
  }>,
  memberInfo: { id: string; name: string; route?: string },
  transactionInfo: { transrefno: string; uploadrefno?: string; clerkName: string; deliveredBy?: string },
  companyName: string,
  transactionDate?: Date,
  extraOptions?: { orgtype?: string; showProductName?: boolean; reprintedAt?: Date }
): ReceiptData => {
  return {
    transtype: TRANSTYPE_STORE,
    transrefno: transactionInfo.transrefno,
    uploadrefno: transactionInfo.uploadrefno,
    companyName,
    memberId: memberInfo.id,
    memberName: memberInfo.name,
    memberRoute: memberInfo.route,
    clerkName: transactionInfo.clerkName,
    // Store transactions do NOT have deliveredBy - only Buy/Sell portals do
    transactionDate: transactionDate || new Date(),
    items: cartItems.map(c => ({
      reference_no: transactionInfo.transrefno,
      item_code: c.item.icode,
      item_name: c.item.descript,
      quantity: c.quantity,
      price: c.item.sprice,
      lineTotal: c.lineTotal
    })),
    totalAmount: cartItems.reduce((sum, c) => sum + c.lineTotal, 0),
    isMilkFormat: false,
    ...extraOptions
  };
};

// Helper function to create AI receipt data
export const createAIReceiptData = (
  cartItems: Array<{
    item: { icode: string; descript: string; sprice: number };
    quantity: number;
    lineTotal: number;
    cowDetails?: CowDetails;
  }>,
  memberInfo: { id: string; name: string; route?: string },
  transactionInfo: { transrefno: string; uploadrefno?: string; clerkName: string; deliveredBy?: string },
  companyName: string,
  transactionDate?: Date,
  extraOptions?: { orgtype?: string; showProductName?: boolean; reprintedAt?: Date }
): ReceiptData => {
  return {
    transtype: TRANSTYPE_AI,
    transrefno: transactionInfo.transrefno,
    uploadrefno: transactionInfo.uploadrefno,
    companyName,
    memberId: memberInfo.id,
    memberName: memberInfo.name,
    memberRoute: memberInfo.route,
    clerkName: transactionInfo.clerkName,
    // AI transactions do NOT have deliveredBy - only Buy/Sell portals do
    transactionDate: transactionDate || new Date(),
    items: cartItems.map(c => ({
      reference_no: transactionInfo.transrefno,
      item_code: c.item.icode,
      item_name: c.item.descript,
      quantity: c.quantity,
      price: c.item.sprice,
      lineTotal: c.lineTotal,
      cowDetails: c.cowDetails
    })),
    totalAmount: cartItems.reduce((sum, c) => sum + c.lineTotal, 0),
    isMilkFormat: false,
    ...extraOptions
  };
};
