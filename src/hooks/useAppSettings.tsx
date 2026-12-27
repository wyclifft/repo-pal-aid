import { useState, useEffect, useCallback, createContext, useContext, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { generateDeviceFingerprint, getDeviceName, getDeviceInfo } from '@/utils/deviceFingerprint';
import { API_CONFIG } from '@/config/api';
import { useAuth } from '@/contexts/AuthContext';

// App settings interface based on psettings table
// Maps exactly to database columns: printOptions, chkRoute, rdesc, stableOpt, 
// sessPrint, AutoW, onlinemode, orgtype, printcumm, zeroopt, sackTare, allowSackEdit
export interface AppSettings {
  // Number of print copies per transaction (DB: printOptions, default: 1)
  printoptions: number;
  // Route filtering: 0 = by tank prefix only, 1 = by selected route (DB: chkRoute)
  chkroute: number;
  // Route label: "Route" (dairy) or "Center" (coffee) (DB: rdesc)
  rdesc: string;
  // Stable reading: 1 = wait for stable scale reading before capture (DB: stableOpt)
  stableopt: number;
  // Session print: 1 = print Z-reports only after successful sync (DB: sessPrint)
  sessprint: number;
  // Auto weight: 1 = restrict weight entry to digital scale only (DB: AutoW)
  autow: number;
  // Online mode: 1 = offline-first, 0 = background sync (DB: onlinemode)
  online: number;
  // Organization type: "D" = dairy, "C" = coffee (DB: orgtype)
  orgtype: string;
  // Print cumulative: 1 = show monthly cumulative on slips (DB: printcumm)
  printcumm: number;
  // Zero option: 1 = require scale to return to zero before new capture (DB: zeroopt)
  zeroOpt: number;
  // Company name (DB: cname)
  company_name: string | null;
  // Company address (DB: caddress)
  caddress: string | null;
  // Company telephone (DB: tel)
  tel: string | null;
  // Company email (DB: email)
  email: string | null;
  // Cumulative frequency status (DB: cumulative_frequency_status)
  cumulative_frequency_status: number;
  // Period label: "Season" (coffee) or "Session" (dairy) - derived from orgtype
  periodLabel: string;
  // Sack tare weight in kg for coffee weighing (DB: sackTare, default: 1)
  sackTare: number;
  // Allow frontend users to edit sack weight: 0 = fixed/backend-controlled, 1 = editable (DB: allowSackEdit, default: 0)
  allowSackEdit: number;
  // v2.11.0: Payments module activation flag (DB: psettings.payments_active). 0 = hidden, 1 = active.
  payments_active: number;
  // v2.12.18: Sacco module activation flag (DB: psettings.sacco_module_active). 0 = hidden, 1 = active.
  sacco_module_active: number;
  // v2.12.36: orgtype D cumulative route filter: 0 = all routes, 1 = selected route only
  cumulative_route_filter: number;
  // v2.12.42: Photo capture requirement in Store module. 1 = required, 0 = optional.
  capture_photo: number;
  // v2.12.72: Store specific print copies (DB: store_print_copies, default: 0 = fallback to printoptions)
  store_print_copies: number;
  // Print product row on receipt: 1 = show product name (e.g. Raw Milk), 0 = hide product name row (DB: print_product, default: 1)
  print_product: number;
}

// Default settings - rdesc is empty to force use of dynamic DB value
export const DEFAULT_SETTINGS: AppSettings = {
  printoptions: 1,
  chkroute: 1,
  rdesc: '', // Empty - will be populated from DB; routeLabel computed dynamically
  stableopt: 0,
  sessprint: 0,
  autow: 0,
  online: 0,
  orgtype: 'D',
  printcumm: 0,
  zeroOpt: 0,
  company_name: null,
  caddress: null,
  tel: null,
  email: null,
  cumulative_frequency_status: 0,
  periodLabel: 'Session', // Default to Session (dairy)
  sackTare: 1, // Default 1 kg sack tare weight for coffee
  allowSackEdit: 0, // Default: sack weight is fixed/backend-controlled
  payments_active: 0, // v2.11.0: Payments module hidden by default
  sacco_module_active: 0, // v2.12.18: Sacco module hidden by default
  cumulative_route_filter: 0, // v2.12.36: Default to all routes
  capture_photo: 1, // v2.12.42: Default to required
  store_print_copies: 0, // v2.12.72: Default to fallback
  print_product: 1 // Default to 1 (show product name on receipt)
};

const SETTINGS_STORAGE_KEY = 'app_settings';
const SETTINGS_CCODE_KEY = 'app_settings_ccode';

// Load settings from localStorage
const loadCachedSettings = (): AppSettings => {
  try {
    const cached = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (cached) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(cached) };
    }
  } catch (e) {
    console.warn('Failed to load cached settings:', e);
  }
  return DEFAULT_SETTINGS;
};

// Save settings to localStorage
const saveCachedSettings = (settings: AppSettings, ccode?: string) => {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    if (ccode) {
      localStorage.setItem(SETTINGS_CCODE_KEY, ccode);
    }
  } catch (e) {
    console.warn('Failed to cache settings:', e);
  }
};

// Create context for app-wide settings access
interface AppSettingsContextType {
  settings: AppSettings;
  isLoading: boolean;
  isDeviceAuthorized: boolean | null; // null = unknown/checking, false = not authorized, true = authorized
  isPendingApproval: boolean; // Device registered but not yet approved
  deviceFingerprint: string | null; // Device fingerprint for display
  refreshSettings: () => Promise<void>;
  // Helper getters
  isDairy: boolean;
  isCoffee: boolean;
  // v2.12.0: Sacco organization type (psettings.orgtype = 'S') — enables the
  // dedicated Yetu Sacco member payments portal.
  isSacco: boolean;
  routeLabel: string;
  centerLabel: string;
  produceLabel: string;
  periodLabel: string;
  weightUnit: string;  // 'kg' for coffee, 'L' for dairy
  weightLabel: string; // 'Kilograms' for coffee, 'Liters' for dairy
  companyName: string; // Dynamic company name
  requireStableReading: boolean;
  requireZeroScale: boolean;
  autoWeightOnly: boolean;
  showCumulative: boolean;
  printCopies: number;
  offlineFirstMode: boolean;
  sessionPrintOnly: boolean;
  useRouteFilter: boolean;
  // Coffee sack weighing
  sackTareWeight: number; // Configurable sack tare weight in kg
  allowSackEdit: boolean; // Whether frontend users can edit sack weight
  // v2.11.0: Payments module active for this company (psettings.payments_active === 1)
  paymentsActive: boolean;
  // v2.12.18: Sacco module active for this company (psettings.sacco_module_active === 1)
  saccoModuleActive: boolean;
  // v2.12.36: orgtype D cumulative route filter: 0 = all routes, 1 = selected route only
  useCumulativeRouteFilter: boolean;
  // v2.12.42: Photo capture requirement in Store module
  capturePhoto: boolean;
  // v2.12.72: Number of print copies for Store module (falls back to global printCopies if 0)
  storePrintCopies: number;
  // Whether to show product name row on receipt (e.g. Product Raw Milk)
  showProductName: boolean;
}

// React context
const AppSettingsContext = createContext<AppSettingsContextType | null>(null);

// Export context provider component
export const AppSettingsProvider = ({ children }: { children: React.ReactNode }) => {
  const value = useAppSettingsStandalone();
  return (
    <AppSettingsContext.Provider value={value}>
      {children}
    </AppSettingsContext.Provider>
  );
};

// Hook to use settings throughout the app
export const useAppSettings = (): AppSettingsContextType => {
  const context = useContext(AppSettingsContext);
  if (!context) {
    throw new Error('useAppSettings must be used within an AppSettingsProvider');
  }
  return context;
};

// Check if error is due to old backend with stale column references
const isStaleBackendError = (errorText: string | undefined): boolean => {
  if (!errorText) return false;
  return errorText.includes("Unknown column") || 
         errorText.includes("device_ref") ||
         errorText.includes("ER_BAD_FIELD_ERROR");
};

// Store pending registration for retry when backend is updated
const storePendingRegistration = (fingerprint: string, deviceInfo: string) => {
  try {
    const pending = JSON.parse(localStorage.getItem('pending_device_registrations') || '[]');
    const exists = pending.some((p: { fingerprint: string }) => p.fingerprint === fingerprint);
    if (!exists) {
      pending.push({ 
        fingerprint, 
        deviceInfo, 
        timestamp: Date.now(),
        attempts: 1 
      });
      localStorage.setItem('pending_device_registrations', JSON.stringify(pending));
      console.log('💾 Stored pending registration for retry:', fingerprint.substring(0, 16) + '...');
    }
  } catch (e) {
    console.warn('Failed to store pending registration:', e);
  }
};

// Auto-register device in approved_devices table with retry for native platforms
const registerDevice = async (fingerprint: string, retryCount = 0): Promise<boolean> => {
  const isNative = Capacitor.isNativePlatform();
  const platform = Capacitor.getPlatform();
  const maxRetries = isNative ? 3 : 1;
  
  try {
    const deviceName = getDeviceName();
    const deviceInfo = getDeviceInfo();
    // Simplified format: "Model (OS)" e.g. "HMD Pulse (Android)" or "Samsung A52 (Android)"
    const deviceInfoString = `${deviceName} (${deviceInfo.os})`;
    
    const requestBody = {
      device_fingerprint: fingerprint,
      user_id: 'pending', // Will be updated when user logs in
      device_info: deviceInfoString,
      approved: false // Always false for new devices
    };
    
    console.log(`📱 Registering device (attempt ${retryCount + 1}/${maxRetries}):`, fingerprint.substring(0, 16) + '...');
    console.log('📱 Request payload:', JSON.stringify(requestBody));
    console.log('📱 Platform:', platform, 'isNative:', isNative);
    
    const response = await fetch(`${API_CONFIG.MYSQL_API_URL}/api/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    });
    
    const responseText = await response.text();
    let data: { success?: boolean; error?: string; message?: string };
    try {
      data = JSON.parse(responseText);
    } catch {
      data = { success: false, error: responseText };
    }
    
    console.log('📱 Device registration response:', response.status, data.success ? 'SUCCESS' : 'FAILED');
    console.log('📱 Response body:', responseText.substring(0, 200));
    
    // Check for stale backend error
    if (response.status === 500 && isStaleBackendError(data.error || responseText)) {
      console.error('🚨 BACKEND OUTDATED: Server has stale column references (device_ref). Contact admin to update server.js');
      storePendingRegistration(fingerprint, deviceInfoString);
      // Dispatch event so UI can show warning
      window.dispatchEvent(new CustomEvent('backendOutdated', { 
        detail: { message: 'Backend needs update - device_ref column issue' }
      }));
      return false;
    }
    
    if (data.success) {
      // Clear from pending if it was there
      try {
        const pending = JSON.parse(localStorage.getItem('pending_device_registrations') || '[]');
        const filtered = pending.filter((p: { fingerprint: string }) => p.fingerprint !== fingerprint);
        localStorage.setItem('pending_device_registrations', JSON.stringify(filtered));
      } catch { /* ignore */ }
      return true;
    }
    
    // Retry on failure for native platforms
    if (!data.success && retryCount < maxRetries - 1) {
      console.log(`⏳ Retrying registration in ${(retryCount + 1) * 2}s...`);
      await new Promise(resolve => setTimeout(resolve, (retryCount + 1) * 2000));
      return registerDevice(fingerprint, retryCount + 1);
    }
    
    // Store for retry if all attempts failed
    storePendingRegistration(fingerprint, deviceInfoString);
    return false;
  } catch (error) {
    console.error('❌ Failed to register device:', error);
    
    // Retry on network error for native platforms
    if (retryCount < maxRetries - 1) {
      console.log(`⏳ Network error, retrying in ${(retryCount + 1) * 2}s...`);
      await new Promise(resolve => setTimeout(resolve, (retryCount + 1) * 2000));
      return registerDevice(fingerprint, retryCount + 1);
    }
    
    return false;
  }
};

// Standalone hook (can be used without context provider)
export const useAppSettingsStandalone = (): AppSettingsContextType => {
  const { currentUser } = useAuth();
  const [settings, setSettings] = useState<AppSettings>(() => loadCachedSettings());
  const [isLoading, setIsLoading] = useState(true);
  const [isDeviceAuthorized, setIsDeviceAuthorized] = useState<boolean | null>(null);
  const [isPendingApproval, setIsPendingApproval] = useState(false);
  const [deviceFingerprint, setDeviceFingerprint] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number>(0);
  const refreshInFlightRef = useRef(false);
  const lastDispatchedCcodeRef = useRef<string | null>(null);

  const refreshSettings = useCallback(async () => {
    if (refreshInFlightRef.current) {
      console.log('⏳ psettings refresh already running - skipped duplicate request');
      return;
    }

    refreshInFlightRef.current = true;
    if (!navigator.onLine) {
      // Offline - check if we have cached authorization
      const cachedAuth = localStorage.getItem('device_authorized');
      if (cachedAuth === 'true') {
        // Device was previously authorized, allow cached settings
        const cached = loadCachedSettings();
        setSettings(cached);
        setIsDeviceAuthorized(true);
        setIsPendingApproval(false);
        console.log('📴 Offline - using cached settings (device was authorized)');
      } else {
        // Not authorized or unknown - block access
        setIsDeviceAuthorized(false);
        console.log('📴 Offline - device not authorized, blocking access');
      }
      setIsLoading(false);
      refreshInFlightRef.current = false;
      return;
    }

    // Only set global isLoading = true if we don't have cached settings loaded yet
    setSettings(prev => {
      if (!prev || Object.keys(prev).length === 0) {
        setIsLoading(true);
      }
      return prev;
    });

    try {
      const fingerprint = await generateDeviceFingerprint();
      setDeviceFingerprint(fingerprint);
      const apiUrl = API_CONFIG.MYSQL_API_URL;
      
      // Fetch device info which includes app_settings
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      
      const response = await fetch(
        `${apiUrl}/api/devices/fingerprint/${encodeURIComponent(fingerprint)}`,
        { signal: controller.signal }
      );
      
      clearTimeout(timeoutId);
      
      if (response.ok) {
        const data = await response.json();
        if (data.success && data.data) {
          const deviceData = data.data;
          
          // CRITICAL: Check if device is authorized/approved
          // Device needs to be EITHER approved OR authorized to proceed
          const isApproved = deviceData.approved === 1 || deviceData.approved === true;
          const isAuthorizedFlag = deviceData.authorized === 1 || deviceData.authorized === true;
          
          // Block access only if device is NEITHER approved NOR authorized
          if (!isApproved && !isAuthorizedFlag) {
            // Device exists but NOT authorized - block access
            console.log('🚫 Device found but not approved/authorized:', {
              approved: deviceData.approved,
              authorized: deviceData.authorized
            });
            setIsDeviceAuthorized(false);
            setIsPendingApproval(true); // Already registered, waiting approval
            localStorage.setItem('device_authorized', 'false');
            localStorage.removeItem(SETTINGS_STORAGE_KEY);
            localStorage.removeItem(SETTINGS_CCODE_KEY);
            setSettings(DEFAULT_SETTINGS);
            return; // EXIT EARLY - do not proceed
          }
          
          // Device is approved OR authorized - allow access
          console.log('✅ Device approved/authorized:', {
            approved: isApproved,
            authorized: isAuthorizedFlag
          });
          
          // Device is authorized - extract settings from response
          // CRITICAL: Parse all values as numbers to ensure proper comparison
          const newSettings: AppSettings = {
            printoptions: parseInt(String(deviceData.app_settings?.printoptions ?? DEFAULT_SETTINGS.printoptions), 10),
            chkroute: parseInt(String(deviceData.app_settings?.chkroute ?? DEFAULT_SETTINGS.chkroute), 10),
            rdesc: deviceData.app_settings?.rdesc ?? DEFAULT_SETTINGS.rdesc,
            stableopt: parseInt(String(deviceData.app_settings?.stableopt ?? DEFAULT_SETTINGS.stableopt), 10),
            sessprint: parseInt(String(deviceData.app_settings?.sessprint ?? DEFAULT_SETTINGS.sessprint), 10),
            autow: parseInt(String(deviceData.app_settings?.autow ?? DEFAULT_SETTINGS.autow), 10),
            online: parseInt(String(deviceData.app_settings?.online ?? DEFAULT_SETTINGS.online), 10),
            orgtype: deviceData.app_settings?.orgtype ?? DEFAULT_SETTINGS.orgtype,
            printcumm: parseInt(String(deviceData.app_settings?.printcumm ?? DEFAULT_SETTINGS.printcumm), 10),
            zeroOpt: parseInt(String(deviceData.app_settings?.zeroOpt ?? DEFAULT_SETTINGS.zeroOpt), 10),
            company_name: deviceData.company_name ?? DEFAULT_SETTINGS.company_name,
            caddress: deviceData.app_settings?.caddress ?? DEFAULT_SETTINGS.caddress,
            tel: deviceData.app_settings?.tel ?? DEFAULT_SETTINGS.tel,
            email: deviceData.app_settings?.email ?? DEFAULT_SETTINGS.email,
            cumulative_frequency_status: parseInt(String(deviceData.cumulative_frequency_status ?? DEFAULT_SETTINGS.cumulative_frequency_status), 10),
            periodLabel: deviceData.app_settings?.periodLabel ?? DEFAULT_SETTINGS.periodLabel,
            sackTare: parseFloat(String(deviceData.app_settings?.sackTare ?? deviceData.app_settings?.SackTare ?? deviceData.app_settings?.sacktare ?? DEFAULT_SETTINGS.sackTare)),
            allowSackEdit: parseInt(String(deviceData.app_settings?.sackEdit ?? deviceData.app_settings?.allowSackEdit ?? deviceData.app_settings?.SackEdit ?? deviceData.app_settings?.sackedit ?? deviceData.app_settings?.allowsackedit ?? DEFAULT_SETTINGS.allowSackEdit), 10),
            payments_active: parseInt(String(deviceData.app_settings?.payments_active ?? DEFAULT_SETTINGS.payments_active), 10),
            sacco_module_active: parseInt(String(deviceData.app_settings?.sacco_module_active ?? DEFAULT_SETTINGS.sacco_module_active), 10),
            cumulative_route_filter: parseInt(String(deviceData.app_settings?.cumulative_route_filter ?? DEFAULT_SETTINGS.cumulative_route_filter), 10),
            capture_photo: parseInt(String(deviceData.app_settings?.capture_photo ?? DEFAULT_SETTINGS.capture_photo), 10),
            store_print_copies: parseInt(String(deviceData.app_settings?.store_print_copies ?? DEFAULT_SETTINGS.store_print_copies), 10),
            print_product: parseInt(String(deviceData.app_settings?.print_product ?? deviceData.app_settings?.printProduct ?? DEFAULT_SETTINGS.print_product), 10)
          };
          
          // Log settings changes for debugging
          console.log('🔄 Settings refreshed from server:', {
            autow: newSettings.autow,
            stableopt: newSettings.stableopt,
            sessprint: newSettings.sessprint,
            sackTare: newSettings.sackTare,
            allowSackEdit: newSettings.allowSackEdit
          });
          
          setSettings(newSettings);
          const cleanCcode = (deviceData.ccode && deviceData.ccode !== '000' && deviceData.ccode !== '0') ? deviceData.ccode : undefined;
          saveCachedSettings(newSettings, cleanCcode);
          setIsDeviceAuthorized(true);
          setIsPendingApproval(false);
          localStorage.setItem('device_authorized', 'true');
          if (cleanCcode) {
            localStorage.setItem('device_ccode', cleanCcode);
          } else {
            localStorage.removeItem('device_ccode');
          }
          setLastRefresh(Date.now());
          
          // Dispatch event to notify other components of settings update & device authorization
          window.dispatchEvent(new CustomEvent('psettingsUpdated', { detail: newSettings }));

          // v2.12.99: Deduplicate deviceAuthorized dispatches — only fire when ccode changes
          // to prevent continuous re-triggering of full sync loops on routine background psettings refreshes.
          if (cleanCcode !== lastDispatchedCcodeRef.current) {
            lastDispatchedCcodeRef.current = cleanCcode;
            window.dispatchEvent(new CustomEvent('deviceAuthorized', { detail: { ccode: cleanCcode } }));
          }
        } else {
          // Response OK but no data - treat as unauthorized
          setIsDeviceAuthorized(false);
          setIsPendingApproval(false);
          localStorage.setItem('device_authorized', 'false');
          localStorage.removeItem(SETTINGS_STORAGE_KEY);
          localStorage.removeItem(SETTINGS_CCODE_KEY);
          setSettings(DEFAULT_SETTINGS);
          console.log('⚠️ Device response missing data - blocking access');
        }
      } else if (response.status === 404) {
        const cachedAuth = localStorage.getItem('device_authorized');
        if (cachedAuth === 'true') {
          // Device was previously authorized - backend route/DB transition, preserve offline capability!
          const cached = loadCachedSettings();
          setSettings(cached);
          setIsDeviceAuthorized(true);
          setIsPendingApproval(false);
          console.warn('⚠️ Server 404 on previously authorized device - maintaining cached authorization for offline operation');
        } else {
          // Device not found - AUTO-REGISTER it for admin approval
          console.log('🆕 Device not found, auto-registering for admin approval...');
          const registered = await registerDevice(fingerprint);

          if (registered) {
            console.log('✅ Device registered successfully, waiting for admin approval');
            setIsPendingApproval(true);
          } else {
            console.log('❌ Device registration failed');
            setIsPendingApproval(false);
          }

          // Block access - brand new device needs admin approval
          setIsDeviceAuthorized(false);
          localStorage.setItem('device_authorized', 'false');
          localStorage.removeItem(SETTINGS_STORAGE_KEY);
          localStorage.removeItem(SETTINGS_CCODE_KEY);
          setSettings(DEFAULT_SETTINGS);
        }
      } else if (response.status === 401 || response.status === 403) {
        // Device explicitly revoked or unauthorized by admin
        console.log('🚫 Device explicitly revoked/unauthorized by admin');
        setIsDeviceAuthorized(false);
        setIsPendingApproval(true); // Already registered, waiting approval
        localStorage.setItem('device_authorized', 'false');
        localStorage.removeItem(SETTINGS_STORAGE_KEY);
        localStorage.removeItem(SETTINGS_CCODE_KEY);
        setSettings(DEFAULT_SETTINGS);
      } else if (response.status >= 500) {
        // Server error (500/502/503/504) - database busy / pool limit reached / server error
        // CRITICAL FOR OFFLINE POS: Never revoke previously authorized device on server errors!
        const cachedAuth = localStorage.getItem('device_authorized');
        if (cachedAuth === 'true') {
          const cached = loadCachedSettings();
          setSettings(cached);
          setIsDeviceAuthorized(true);
          setIsPendingApproval(false);
          console.warn(`⚠️ Server returned status ${response.status} (database busy/server error) - maintaining cached authorization for offline operation`);
        } else {
          console.warn(`⚠️ Server error ${response.status} on unauthorized device - waiting for server recovery`);
          setIsDeviceAuthorized(false);
          setIsPendingApproval(false);
        }
      } else {
        // Other unexpected response status - if previously authorized, fallback to cached settings
        const cachedAuth = localStorage.getItem('device_authorized');
        if (cachedAuth === 'true') {
          const cached = loadCachedSettings();
          setSettings(cached);
          setIsDeviceAuthorized(true);
          setIsPendingApproval(false);
          console.warn(`⚠️ Unexpected status ${response.status} - maintaining cached authorization for offline operation`);
        } else {
          setIsDeviceAuthorized(false);
          setIsPendingApproval(false);
          localStorage.setItem('device_authorized', 'false');
          localStorage.removeItem(SETTINGS_STORAGE_KEY);
          localStorage.removeItem(SETTINGS_CCODE_KEY);
          setSettings(DEFAULT_SETTINGS);
          console.log('⚠️ Unexpected response status:', response.status, '- blocking un-authorized access');
        }
      }
    } catch (error) {
      const errorName = (error as Error).name;
      const errorMessage = (error as Error).message;
      
      if (errorName === 'AbortError') {
        // Timeout - treat as network error, check cached auth ONLY if previously authorized
        console.warn('⏱️ Request timeout - checking cached authorization');
      } else {
        console.warn('❌ Settings fetch failed:', errorMessage);
      }
      
      // Network error - ONLY allow cached auth if previously explicitly authorized
      const cachedAuth = localStorage.getItem('device_authorized');
      if (cachedAuth === 'true') {
        const cached = loadCachedSettings();
        setSettings(cached);
        setIsDeviceAuthorized(true);
        setIsPendingApproval(false);
        console.log('📴 Network error - using cached authorization');
      } else {
  console.warn("Network error - waiting for retry");
  return;
}
    } finally {
      refreshInFlightRef.current = false;
      setIsLoading(false);
    }
  }, []);

  // Fetch settings on mount
  useEffect(() => {
    refreshSettings();
  }, [refreshSettings]);

  // Refresh on online event
  useEffect(() => {
    const handleOnline = () => {
      console.log('🌐 Network online - refreshing psettings');
      refreshSettings();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [refreshSettings]);

  // Refresh when app becomes visible (foreground)
  // v2.11.10: debounce the first-tick storm. On native boot the
  // visibilitychange + Capacitor appStateChange + AppPlugin resume all fire
  // within ~5 ms, previously producing 8+ overlapping "Settings fetch failed"
  // retries. A 500 ms trailing debounce collapses that burst into a single
  // request without changing offline/online behaviour.
  useEffect(() => {
    let debounceTimer: number | undefined;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      const now = Date.now();
      if (now - lastRefresh <= 30000) return;
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        console.log('👁️ App visible - refreshing psettings');
        refreshSettings();
      }, 500);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
    };
  }, [refreshSettings, lastRefresh]);


  // Listen for manual settings refresh request
  useEffect(() => {
    const handleForceRefresh = () => {
      console.log('🔄 Force refresh psettings requested');
      refreshSettings();
    };
    
    window.addEventListener('refreshPsettings', handleForceRefresh);
    return () => window.removeEventListener('refreshPsettings', handleForceRefresh);
  }, [refreshSettings]);

  // Periodic refresh every 60 seconds when online (for live settings updates)
  useEffect(() => {
    const intervalId = setInterval(() => {
      if (navigator.onLine && isDeviceAuthorized) {
        console.log('⏰ Periodic psettings refresh');
        refreshSettings();
      }
    }, 60000); // 60 seconds

    return () => clearInterval(intervalId);
  }, [refreshSettings, isDeviceAuthorized]);

  // Derived helper values - computed from current settings state
  // These will automatically update when settings state changes
  const isDairy = String(settings.orgtype || '').trim().toUpperCase() === 'D';
  const isCoffee = String(settings.orgtype || '').trim().toUpperCase() === 'C';
  // v2.12.0 — 'S' = Sacco (Yetu member payments portal)
  const isSacco = String(settings.orgtype || '').trim().toUpperCase() === 'S';
  // Trim rdesc since DB column may have trailing whitespace
  const trimmedRdesc = settings.rdesc?.trim();
  const routeLabel = trimmedRdesc || (isDairy ? 'Route' : 'Center');
  const centerLabel = isCoffee ? 'Center' : 'Route';
  const produceLabel = isDairy ? 'Milk' : 'Coffee';
  // Period label: use backend value if available, otherwise derive from orgtype
  const periodLabel = settings.periodLabel || (isCoffee ? 'Season' : 'Session');
  // Weight unit: always kg now
  const weightUnit = 'kg';
  const weightLabel = 'Kgs';
  // CRITICAL: Use strict equality with number 1 for boolean conversion
  // Supervisor 7 and 8 can bypass AutoW enforcement in all organizations
  const autoWeightOnly = settings.autow === 1 && !(currentUser?.supervisor === 7 || currentUser?.supervisor === 8);
  const requireStableReading = settings.stableopt === 1;
  const requireZeroScale = settings.zeroOpt === 1;
  const showCumulative = settings.printcumm === 1 || settings.cumulative_frequency_status === 1;
  const printCopies = settings.printoptions ?? 1; // 0 = no print, 1+ = number of copies
  const offlineFirstMode = settings.online === 1;
  const sessionPrintOnly = settings.sessprint === 1;
  const useRouteFilter = settings.chkroute === 1;
  const companyName = settings.company_name || localStorage.getItem('device_company_name') || '';
  // Coffee sack weighing settings
  const sackTareWeight = typeof settings.sackTare === 'number' && !isNaN(settings.sackTare) && settings.sackTare >= 0 ? settings.sackTare : 1;
  const allowSackEdit = settings.allowSackEdit === 1; // 0 = fixed, 1 = editable
  const paymentsActive = settings.payments_active === 1; // v2.11.0
  const saccoModuleActive = settings.sacco_module_active === 1; // v2.12.18
  // v2.12.36: orgtype D cumulative route filter: 0 = all routes, 1 = selected route only
  // For other orgtypes (like Coffee), we retain existing behavior (typically selected route or season-wide)
  const useCumulativeRouteFilter = isDairy ? settings.cumulative_route_filter === 1 : true;
  // v2.12.42: Photo capture requirement in Store module
  const capturePhoto = settings.capture_photo === 1;
  // v2.12.72: Store specific print copies (falls back to global printoptions if not set)
  const storePrintCopies = settings.store_print_copies > 0 ? settings.store_print_copies : printCopies;
  // Whether to show product name row on receipt
  const showProductName = settings.print_product !== 0;

  return {
    settings,
    isLoading,
    isDeviceAuthorized,
    isPendingApproval,
    deviceFingerprint,
    refreshSettings,
    isDairy,
    isCoffee,
    isSacco,
    routeLabel,
    centerLabel,
    produceLabel,
    periodLabel,
    weightUnit,
    weightLabel,
    companyName,
    requireStableReading,
    requireZeroScale,
    autoWeightOnly,
    showCumulative,
    printCopies,
    offlineFirstMode,
    sessionPrintOnly,
    useRouteFilter,
    sackTareWeight,
    allowSackEdit,
    paymentsActive,
    saccoModuleActive,
    useCumulativeRouteFilter,
    capturePhoto,
    storePrintCopies,
    showProductName
  };
};

// Export context provider
export { AppSettingsContext };
