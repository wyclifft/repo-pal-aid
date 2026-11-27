import { useState, useEffect, useRef, useMemo } from 'react';
import { formatWeight, roundWeight, isTwoDecimalScale } from '@/utils/weightUtils';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { type Farmer, type MilkCollection } from '@/lib/supabase';
import { type Route, type Session } from '@/services/mysqlApi';
import { useIndexedDB } from '@/hooks/useIndexedDB';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useHaptics } from '@/hooks/useHaptics';
import { FarmerSearchModal } from './FarmerSearchModal';
import { LiveWeightDisplay } from './LiveWeightDisplay';
import { CoffeeWeightDisplay } from './CoffeeWeightDisplay';
import { InactiveMemberDialog } from './InactiveMemberDialog';
import { isFarmerInactive } from '@/hooks/useFarmerResolution';
import { toast } from 'sonner';

interface SellProduceScreenProps {
  route: Route;
  session: Session;
  userName: string;
  weight: number;
  capturedCollections: MilkCollection[];
  onBack: () => void;
  onCapture: () => void;
  onSubmit: () => Promise<void> | void;
  onSelectFarmer: (farmer: Farmer) => void;
  onClearFarmer: () => void;
  isSubmitting?: boolean;
  selectedFarmer: Farmer | null;
  todayWeight: number;
  onManualWeightChange?: (weight: number) => void;
  onWeightChange?: (weight: number) => void;
  onEntryTypeChange?: (entryType: 'scale' | 'manual') => void;
  blacklistedFarmerIds?: Set<string>; // Farmers who already delivered (multOpt=0)
  sessionSubmittedFarmerIds?: Set<string>; // Local tracking of submitted farmers this session
  allFarmers?: Farmer[]; // For Delivered By search
  captureDisabled?: boolean;
  submitDisabled?: boolean; // Disable submit for multOpt=0 farmers who already submitted
  // Supervisor mode capture restrictions
  allowDigital?: boolean;
  allowManual?: boolean;
  isManualOverride?: boolean;
  // Coffee mode: gross/tare/net weight handling
  grossWeight?: number;
  onGrossWeightChange?: (grossWeight: number) => void;
  onNetWeightChange?: (netWeight: number) => void;
  onTareWeightChange?: (tareWeight: number) => void;
  // Configurable sack tare weight from psettings (default 1 kg)
  sackTareWeight?: number;
  // Whether user can edit sack weight (psettings: allowSackEdit)
  allowSackEdit?: boolean;
  // zeroOpt: capture blocked until scale drops to ≤0.2 kg
  zeroOptBlocked?: boolean;
  // Delivery tracking
  deliveredBy?: string;
  onDeliveredByChange?: (value: string) => void;
  onDeliveredByMemberSelect?: (farmer: Farmer) => void;
}

export const SellProduceScreen = ({
  route,
  session,
  userName,
  weight,
  capturedCollections,
  onBack,
  onCapture,
  onSubmit,
  onSelectFarmer,
  onClearFarmer,
  selectedFarmer,
  todayWeight,
  onManualWeightChange,
  onWeightChange,
  onEntryTypeChange,
  captureDisabled,
  submitDisabled,
  blacklistedFarmerIds,
  sessionSubmittedFarmerIds,
  allFarmers = [],
  allowDigital = true,
  allowManual = true,
  isManualOverride = false,
  grossWeight = 0,
  onGrossWeightChange,
  onNetWeightChange,
  onTareWeightChange,
  sackTareWeight = 1,
  allowSackEdit = false,
  zeroOptBlocked = false,
  deliveredBy = 'owner',
  onDeliveredByChange,
  onDeliveredByMemberSelect,
  isSubmitting = false,
}: SellProduceScreenProps) => {
  const [memberNo, setMemberNo] = useState('');
  const [showSearchModal, setShowSearchModal] = useState(false);
  const [inactiveDialogFarmer, setInactiveDialogFarmer] = useState<Farmer | null>(null);
  const [cachedFarmers, setCachedFarmers] = useState<Farmer[]>([]);
  const [isMemberMode, setIsMemberMode] = useState(true); // true = Members (M prefix), false = Debtors (D prefix)
  const [showDropdown, setShowDropdown] = useState(false);
  const farmerInputRef = useRef<HTMLInputElement>(null);
  const deliveredByRef = useRef<HTMLInputElement>(null);
  const prevCapturedLenRef = useRef<number>(0);
  const { getFarmers, isReady } = useIndexedDB();
  
  // Track current effective tare weight (starts from psettings, can be edited by user)
  const [currentTareWeight, setCurrentTareWeight] = useState(sackTareWeight);
  const { light: hapticLight, medium: hapticMedium, success: hapticSuccess } = useHaptics();
  
  // Get psettings for produce labeling - updates automatically when psettings change
  const appSettings = useAppSettings();
  const { produceLabel, autoWeightOnly: psettingsAutoWeightOnly, useRouteFilter, isCoffee, isDairy } = appSettings;

  // v2.12.50: For orgtype='D' (Dairy), Sell Portal strictly uses Debtors.
  useEffect(() => {
    if (isDairy) {
      setIsMemberMode(false);
    }
  }, [isDairy]);
  
  // Supervisor mode overrides psettings for capture mode
  // v2.12.18: isManualOverride allows bypassing psettingsAutoWeightOnly for Dairy (OrgType=D)
  const manualDisabled = !allowManual || (psettingsAutoWeightOnly && (!isManualOverride || isCoffee));
  const digitalDisabled = !allowDigital;

  const today = new Date().toISOString().split('T')[0];
  
  // Log when settings change for debugging
  useEffect(() => {
    console.log('📱 SellProduceScreen - Supervisor mode:', { allowDigital, allowManual }, '| manualDisabled:', manualDisabled, 'digitalDisabled:', digitalDisabled, 'psettingsAutoWeightOnly:', psettingsAutoWeightOnly);
  }, [allowDigital, allowManual, manualDisabled, digitalDisabled, psettingsAutoWeightOnly]);

  // Sync currentTareWeight when psettings value changes
  useEffect(() => {
    setCurrentTareWeight(sackTareWeight);
  }, [sackTareWeight]);

  // Load cached farmers with chkroute logic + Member/Debtor mode filter
  // chkroute=1: filter by exact route match, chkroute=0: filter by mprefix from fm_tanks
  // NOTE: Debtors (D prefix) typically have empty route values, so route filtering is skipped for them
  useEffect(() => {
    // v2.10.93: gate on isReady to avoid "DB not ready" boot race
    if (!isReady) return;
    const loadFarmers = async () => {
      try {
        const farmers = await getFarmers();
        const modePrefix = isMemberMode ? 'M' : 'D';
        
        // First filter by M/D prefix (mcode) - Members include all non-Debtor IDs (e.g. M00001, 915000044)
        let filtered = farmers.filter(f => {
          if (!f.farmer_id) return false;
          const cleanId = f.farmer_id.replace(/^#/, '').trim().toUpperCase();
          return isMemberMode ? !cleanId.startsWith('D') : cleanId.startsWith('D');
        });
        
        // For Members only, apply route filtering (Debtors typically have empty routes)
        if (isMemberMode) {
          if (useRouteFilter && route?.tcode) {
            // chkroute=1: Filter by exact route match
            filtered = filtered.filter(f => f.route === route.tcode);
          } else if (!useRouteFilter && route?.mprefix) {
            // chkroute=0: Filter by mprefix (farmer_id starts with mprefix)
            filtered = filtered.filter(f => 
              f.farmer_id && f.farmer_id.startsWith(route.mprefix!)
            );
          }
        }
        // For Debtors, show all D-prefix farmers without route filtering
        
        setCachedFarmers(filtered);
        console.log(`📋 SellProduceScreen: Loaded ${filtered.length} ${isMemberMode ? 'Members' : 'Debtors'}`);
      } catch (err) {
        console.error('Failed to load farmers:', err);
      }
    };
    loadFarmers();
  }, [isReady, getFarmers, route?.tcode, route?.mprefix, useRouteFilter, isMemberMode]);

  // Derive session type (AM/PM) respecting explicit session SCODE/descript first
  const getSessionType = (): 'AM' | 'PM' => {
    const rawCode = String(
      (session as any)?.SCODE || (session as any)?.Icode || (session as any)?.descript || (session as any)?.session || ''
    ).trim().toUpperCase();
    if (rawCode === 'PM' || rawCode.includes('PM') || rawCode.includes('EVENING') || rawCode.includes('AFTERNOON')) {
      return 'PM';
    }
    if (rawCode === 'AM' || rawCode.includes('AM') || rawCode.includes('MORNING')) {
      return 'AM';
    }
    const hour = session.time_from >= 100
      ? Math.floor(session.time_from / 100)
      : session.time_from;
    return hour >= 12 ? 'PM' : 'AM';
  };

  // Check if a farmer is blocked (blacklisted OR submitted this session OR already in capture queue with multOpt=0)
  // NOTE: Sell Portal ignores multOpt - this function always returns false for sell mode
  const isFarmerBlocked = (farmerId: string, checkMultOpt: boolean = false): boolean => {
    // Sell Portal allows unlimited deliveries - never block farmers
    return false;
  };

  // Resolve numeric input to full farmer ID based on current mode (M or D prefix)
  // NOTE: Sell Portal allows unlimited deliveries - no multOpt blocking
  const resolveFarmerId = (input: string): Farmer | null => {
    if (!input.trim()) return null;
    
    const numericInput = input.replace(/\D/g, '');
    const prefix = isMemberMode ? 'M' : 'D';
    const mprefixStr = route?.mprefix ? String(route.mprefix).trim() : '';

    // Search by exact farmer_id first
    const exactMatch = cachedFarmers.find(
      f => f.farmer_id.toLowerCase() === input.toLowerCase() ||
           f.farmer_id.replace(/^#/, '').toLowerCase() === input.toLowerCase()
    );
    if (exactMatch) return exactMatch;

    // Try mprefix prepended match and suffix matching (e.g. mprefix = "915", input = "200")
    if (mprefixStr && numericInput) {
      const prefixedId = `${mprefixStr}${numericInput}`;
      const prefixedMatch = cachedFarmers.find(
        f => f.farmer_id.toLowerCase() === prefixedId.toLowerCase() ||
             f.farmer_id.replace(/^#/, '').toLowerCase() === prefixedId.toLowerCase()
      );
      if (prefixedMatch) return prefixedMatch;

      // Try zero-padded prepends: e.g. mprefixStr="915", numericInput="44" -> "915000044" or "91500044"
      for (const padLen of [4, 5, 6, 7, 8]) {
        const paddedPrefixed = `${mprefixStr}${numericInput.padStart(padLen, '0')}`.toLowerCase();
        const padMatch = cachedFarmers.find(
          f => f.farmer_id.replace(/^#/, '').trim().toLowerCase() === paddedPrefixed
        );
        if (padMatch) return padMatch;
      }

      const suffixMatch = cachedFarmers.find(f => {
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

    // If pure numeric, resolve to padded format (e.g., 1 -> M00001 or D00001)
    if (numericInput && numericInput === input.trim()) {
      const inputNum = parseInt(numericInput, 10);
      const paddedId = `${prefix}${numericInput.padStart(5, '0')}`;
      const paddedMatch = cachedFarmers.find(
        f => f.farmer_id.toUpperCase() === paddedId.toUpperCase()
      );
      if (paddedMatch) return paddedMatch;
      
      // Also try matching by numeric portion within filtered farmers
      if (!isNaN(inputNum)) {
        const numericMatch = cachedFarmers.find(f => {
          const farmerNumeric = f.farmer_id.replace(/\D/g, '');
          return Boolean(farmerNumeric) && parseInt(farmerNumeric, 10) === inputNum;
        });
        if (numericMatch) return numericMatch;

        // Zero-padded suffix match (e.g. 915000044 for input 44)
        const zeroSuffixMatch = cachedFarmers.find(f => {
          const cleanFId = f.farmer_id.replace(/^#/, '').trim();
          if (!cleanFId.endsWith(numericInput)) return false;
          const prefixPart = cleanFId.slice(0, cleanFId.length - numericInput.length);
          return prefixPart.length === 0 || /[\D0]$/.test(prefixPart);
        });
        if (zeroSuffixMatch) return zeroSuffixMatch;
      }
    }
    
    return null;
  };

  // Handle arrow button - resolve and select farmer
  const handleEnter = () => {
    const farmer = resolveFarmerId(memberNo);
    if (farmer) {
      handleSelectFarmer(farmer);
    } else if (memberNo.trim()) {
      toast.error(`Farmer "${memberNo}" not found`);
    }
  };

  // Handle search button - open modal
  const handleSearch = () => {
    setShowSearchModal(true);
  };

  // Handle clear button with haptic feedback
  const handleClear = () => {
    hapticLight();
    onClearFarmer();
  };
  
  // Wrap capture/submit with haptic feedback
  const handleCaptureWithHaptic = () => {
    hapticMedium();
    onCapture();
  };
  
  const handleSubmitWithHaptic = () => {
    hapticSuccess();
    onSubmit();
  };
  
  const handleBackWithHaptic = () => {
    hapticLight();
    onBack();
  };

  const handleSelectFarmer = (farmer: Farmer) => {
    if (isFarmerInactive(farmer)) {
      setInactiveDialogFarmer(farmer);
      setShowSearchModal(false);
      return;
    }
    // Sell Portal allows unlimited deliveries - no blocking checks needed
    const cleanId = farmer.farmer_id.replace(/^#/, '').trim();
    setMemberNo(cleanId);
    setShowSearchModal(false);
    onSelectFarmer(farmer);
  };

  const handleInactiveDialogClose = () => {
    setInactiveDialogFarmer(null);
    setMemberNo('');
    onClearFarmer();
  };
  
  // Focus input when member is cleared (for post-submit flow)
  const focusMemberInput = () => {
    setTimeout(() => {
      farmerInputRef.current?.focus();
    }, 100);
  };
  
  // When capturedCollections transitions from >0 to 0 (submit completed), clear member input and focus.
  // NOTE: selectedFarmer prop can be a new object on each parent re-render; do NOT depend on it.
  useEffect(() => {
    const prev = prevCapturedLenRef.current;
    const next = capturedCollections.length;

    if (prev > 0 && next === 0) {
      setMemberNo('');
      focusMemberInput();
    }

    prevCapturedLenRef.current = next;
  }, [capturedCollections.length]);

  // v2.12.54: Sync memberNo with selectedFarmer clearing
  useEffect(() => {
    if (!selectedFarmer) {
      setMemberNo('');
    }
  }, [selectedFarmer]);

  // Listen for receipt modal close event to focus input
  useEffect(() => {
    const handleReceiptModalClosed = () => {
      setMemberNo('');
      focusMemberInput();
    };
    window.addEventListener('receiptModalClosed', handleReceiptModalClosed);
    return () => window.removeEventListener('receiptModalClosed', handleReceiptModalClosed);
  }, []);

  // Calculate total captured weight for current farmer
  const precision = isTwoDecimalScale() ? 2 : 1;
  const totalCapturedWeight = roundWeight(capturedCollections.reduce((sum, c) => sum + roundWeight(Number(c.weight) || 0, precision), 0), precision);

  // Filter suggestions for dropdown based on numeric input (limited to 50 for instant rendering)
  const filteredSuggestions = useMemo(() => {
    if (!memberNo.trim()) return cachedFarmers.slice(0, 50);
    const query = memberNo.toLowerCase();
    return cachedFarmers.filter(f =>
      f.farmer_id.toLowerCase().includes(query) ||
      f.name.toLowerCase().includes(query)
    ).slice(0, 50);
  }, [memberNo, cachedFarmers]);

  return (
    <div className="min-h-screen min-h-[100dvh] bg-gradient-to-b from-teal-100 to-teal-200 flex flex-col overflow-x-hidden">
      {/* Purple Header */}
      <header className="bg-purple-600 text-white px-3 sm:px-4 py-3 sticky top-0 z-40" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <h1 className="text-sm sm:text-lg font-semibold truncate">
          [{route?.tcode}] {route?.descript} {session?.descript} {today}
        </h1>
      </header>

      {/* Produce Selling Portal Banner - uses orgtype to switch wording */}
      <div className="bg-teal-500 text-white text-center py-2 font-semibold text-sm sm:text-base">
        {produceLabel} Selling Portal
      </div>

      {/* Member/Debtor Toggle - identical to Store page */}
      {!isDairy && (
        <div className="flex justify-center py-2 bg-white border-b">
          <div className="flex bg-gray-200 rounded-lg p-1">
            <button
              onClick={() => {
                setIsMemberMode(true);
                setMemberNo('');
                onClearFarmer();
              }}
              className={`px-4 py-2 rounded-md text-sm font-semibold transition-colors min-h-[40px] ${
                isMemberMode
                  ? 'bg-teal-500 text-white shadow'
                  : 'text-gray-600 hover:bg-gray-300'
              }`}
            >
              Members (M)
            </button>
            <button
              onClick={() => {
                setIsMemberMode(false);
                setMemberNo('');
                onClearFarmer();
              }}
              className={`px-4 py-2 rounded-md text-sm font-semibold transition-colors min-h-[40px] ${
                !isMemberMode
                  ? 'bg-teal-500 text-white shadow'
                  : 'text-gray-600 hover:bg-gray-300'
              }`}
            >
              Debtors (D)
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 px-3 sm:px-4 py-3 sm:py-4 space-y-3 sm:space-y-4 overflow-y-auto pb-32 sm:pb-8">
        {/* Weight Display - Coffee mode shows Gross/Sack/Net, Dairy mode shows simple weight */}
        {isCoffee ? (
          <CoffeeWeightDisplay
            grossWeight={grossWeight}
            onGrossWeightChange={onGrossWeightChange || (() => {})}
            onNetWeightChange={(net) => {
              onNetWeightChange?.(net);
              onWeightChange?.(net); // Also update main weight for capture
            }}
            onTareWeightChange={(tare) => {
              setCurrentTareWeight(tare); // Update local state for manual entry
              onTareWeightChange?.(tare); // Also notify parent
            }}
            onEntryTypeChange={onEntryTypeChange || (() => {})}
            digitalDisabled={digitalDisabled}
            sackTareWeight={sackTareWeight}
            allowSackEdit={allowSackEdit}
          />
        ) : (
          <LiveWeightDisplay
            weight={weight}
            onWeightChange={onWeightChange || (() => {})}
            onEntryTypeChange={onEntryTypeChange || (() => {})}
            digitalDisabled={digitalDisabled}
          />
        )}

        {/* Manual Weight Entry - hidden completely when manual entry is disabled */}
        {!manualDisabled && (
          <>
            <div className="flex gap-2 items-center">
              <span className="text-xs sm:text-sm font-medium text-gray-700 whitespace-nowrap">
                {isCoffee ? 'Manual Gross:' : 'Manual:'}
              </span>
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                min="0"
                placeholder={isCoffee ? "Enter gross weight" : "Enter weight"}
                onChange={(e) => {
                  const grossValue = parseFloat(e.target.value) || 0;
                  if (isCoffee) {
                    // For coffee: manual entry is gross weight, calculate net using CURRENT tare
                    onGrossWeightChange?.(grossValue);
                    const netValue = Math.max(0, grossValue - currentTareWeight);
                    const cleanNetValue = roundWeight(netValue, 3);
                    onNetWeightChange?.(cleanNetValue);
                    onWeightChange?.(cleanNetValue);
                    onEntryTypeChange?.('manual');
                  } else {
                    onManualWeightChange?.(grossValue);
                    onWeightChange?.(grossValue);
                    onEntryTypeChange?.('manual');
                  }
                }}
                className="flex-1 px-3 sm:px-4 py-2.5 sm:py-2 border-2 border-gray-300 rounded-lg text-base sm:text-lg min-h-[44px]"
              />
            </div>
            {isCoffee && (
              <p className="text-xs text-amber-600 -mt-2 mb-2 px-1">
                Enter gross weight. Net = Gross - {currentTareWeight} kg (sack weight)
              </p>
            )}
          </>
        )}

        {/* Member Search */}
        <div className="relative">
          <div className="flex gap-1.5 sm:gap-2">
            <input
              ref={farmerInputRef}
              type="tel"
              autoComplete="off"
              placeholder={isDairy ? "Select Debtor" : "Enter Member No."}
              value={memberNo}
              onChange={(e) => {
                setMemberNo(e.target.value.replace(/\D/g, ""));
              }}
              onFocus={() => setShowDropdown(true)}
              onBlur={() => setTimeout(() => setShowDropdown(false), 200)}
              onKeyDown={(e) => e.key === "Enter" && handleEnter()}
              className="flex-1 px-3 sm:px-4 py-2.5 sm:py-3 border-2 border-gray-800 bg-white rounded-lg text-base sm:text-lg min-h-[44px] font-semibold"
            />
            <button
              onClick={handleEnter}
              className="w-11 sm:w-14 bg-teal-500 text-white rounded-lg flex items-center justify-center active:bg-teal-600 min-h-[44px]"
            >
              <CornerDownLeft className="h-5 w-5 sm:h-6 sm:w-6" />
            </button>
            <button
              onClick={handleSearch}
              className="w-11 sm:w-14 bg-teal-500 text-white rounded-lg flex items-center justify-center active:bg-teal-600 min-h-[44px]"
            >
              <Search className="h-5 w-5 sm:h-6 sm:w-6" />
            </button>
            <button
              onClick={handleClear}
              className="w-11 sm:w-14 bg-red-500 text-white rounded-lg flex items-center justify-center active:bg-red-600 min-h-[44px]"
            >
              <X className="h-5 w-5 sm:h-6 sm:w-6" />
            </button>
          </div>

          {/* v2.12.50: Real-time dropdown for debtors (or members) selection */}
          {showDropdown && filteredSuggestions.length > 0 && (
            <div className="absolute z-[100] left-0 right-0 top-full mt-1 bg-white border-2 border-gray-800 rounded-lg shadow-xl max-h-60 overflow-y-auto">
              {filteredSuggestions.map((farmer) => (
                <button
                  key={farmer.farmer_id}
                  onClick={() => {
                    handleSelectFarmer(farmer);
                    setShowDropdown(false);
                  }}
                  className="w-full px-4 py-3 text-left hover:bg-teal-50 border-b border-gray-100 last:border-0 flex justify-between items-center"
                >
                  <div>
                    <div className="font-bold text-gray-900">{farmer.name}</div>
                    <div className="text-sm text-gray-500">{farmer.farmer_id}</div>
                  </div>
                  <div className="text-xs font-mono text-teal-600 bg-teal-50 px-2 py-1 rounded">
                    {farmer.route || 'No Route'}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Farmer Search Modal */}
        <FarmerSearchModal
          isOpen={showSearchModal}
          onClose={() => setShowSearchModal(false)}
          onSelectFarmer={handleSelectFarmer}
          farmers={cachedFarmers}
        />

        {/* Inactive Member Dialog */}
        <InactiveMemberDialog
          open={!!inactiveDialogFarmer}
          farmer={inactiveDialogFarmer ? { id: inactiveDialogFarmer.farmer_id.replace(/^#/, ''), name: inactiveDialogFarmer.name } : null}
          onClose={handleInactiveDialogClose}
        />

        {/* Member Info Card */}
        <div className="bg-white border border-gray-200 rounded-lg p-3 sm:p-4 space-y-2">
          <div className="flex justify-between items-center border-b border-gray-100 pb-2">
            <div className="min-w-0 flex-1">
              <span className="text-gray-600 text-xs sm:text-sm">MEMBER</span>
              <p className="font-semibold text-sm sm:text-base truncate">
                {selectedFarmer ? `SELECT MEMBER [${selectedFarmer.name}]` : 'SELECT MEMBER []'}
              </p>
            </div>
            <span className="font-bold text-base sm:text-lg ml-2">
              {totalCapturedWeight > 0 ? formatWeight(totalCapturedWeight) : '0.0'}
            </span>
          </div>
          
          <div className="border-b border-gray-100 pb-2">
            <span className="font-bold text-sm sm:text-base">CLERK [{userName?.toUpperCase()}]</span>
            <p className="text-gray-600 text-xs sm:text-sm">{userName}</p>
          </div>
          
          <div className="flex justify-between items-center">
            <span className="font-bold text-sm sm:text-base">WEIGHT TODAY</span>
            <span className="text-gray-600 text-sm sm:text-base">
              {todayWeight > 0 ? formatWeight(todayWeight) : '-'}
            </span>
          </div>
        </div>

        {/* Delivered By Input */}
        <div className="bg-white border border-gray-200 rounded-lg p-3 sm:p-4">
          <label className="text-xs sm:text-sm font-medium text-gray-600 mb-1 block">
            Delivered By
          </label>
          <input
            ref={deliveredByRef}
            type="text"
            placeholder="Enter name (default: owner)"
            value={deliveredBy}
            onChange={(e) => onDeliveredByChange?.(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
          />
        </div>

        {/* Action Buttons */}
        <div className="flex gap-2 sm:gap-3">
          <button
            onClick={handleBackWithHaptic}
            className="flex-1 py-3 bg-white border-2 border-gray-800 rounded-lg font-semibold text-gray-800 hover:bg-gray-100 active:bg-gray-200 min-h-[48px] text-sm sm:text-base"
          >
            Back
          </button>
          {(() => {
            const captureBlocked = !!captureDisabled || weight <= 0 || zeroOptBlocked;

            return (
              <button
                onClick={handleCaptureWithHaptic}
                disabled={captureBlocked}
                className={`flex-1 py-3 bg-white border-2 border-teal-500 rounded-lg font-semibold text-teal-600 hover:bg-teal-50 active:bg-teal-100 min-h-[48px] text-sm sm:text-base ${captureBlocked ? 'opacity-50 pointer-events-none grayscale' : ''}`}
              >
                Capture
              </button>
            );
          })()}
          <button
            onClick={handleSubmitWithHaptic}
            disabled={!!submitDisabled || isSubmitting}
            className={`flex-1 py-3 bg-white border-2 border-teal-500 rounded-lg font-semibold text-teal-600 hover:bg-teal-50 active:bg-teal-100 min-h-[48px] text-sm sm:text-base ${(submitDisabled || isSubmitting) ? 'opacity-50 pointer-events-none' : ''} flex items-center justify-center gap-2`}
          >
            {isSubmitting ? (
              <>
                <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                Submitting...
              </>
            ) : (
              'Submit'
            )}
          </button>
        </div>

        {/* Transactions List */}
        <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
          {capturedCollections.length === 0 ? (
            <div className="p-4 text-center text-gray-500">NO TRANSACTIONS ...</div>
          ) : (
            <div className="divide-y divide-gray-100">
              {capturedCollections.map((c, i) => (
                <div key={i} className="flex items-center px-3 py-2 text-sm">
                  <span className="w-8 h-8 flex items-center justify-center bg-gray-100 rounded text-xs font-semibold text-gray-600">
                    {i + 1}
                  </span>
                  <span className="flex-1 ml-3 text-gray-700">
                    {new Date(c.collection_date).toLocaleDateString('en-GB', { 
                      day: '2-digit', 
                      month: '2-digit', 
                      year: 'numeric' 
                    })} {new Date(c.collection_date).toLocaleTimeString('en-GB', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false
                    })}
                  </span>
                  {/* Coffee mode: show Gross/Sack/Net breakdown */}
                  {isCoffee && c.gross_weight !== undefined ? (
                    <div className="text-right text-xs">
                      <div className="text-gray-500">G:{formatWeight(c.gross_weight)} S:{formatWeight(c.tare_weight)}</div>
                      <div className="font-bold text-green-700">Net: {formatWeight(c.weight)}</div>
                    </div>
                  ) : (
                    <span className="font-bold text-gray-900">{formatWeight(c.weight)}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
