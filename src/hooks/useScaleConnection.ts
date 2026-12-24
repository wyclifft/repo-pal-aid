/**
 * Hook for managing Bluetooth scale connections and live weight readings
 * Used by BuyProduceScreen and SellProduceScreen for inline weight display
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { roundWeight, isTwoDecimalScale, getZeroThreshold } from '@/utils/weightUtils';
import { Capacitor } from '@capacitor/core';
import { BleClient, BleDevice, numberToUUID } from '@capacitor-community/bluetooth-le';
import { toast } from 'sonner';
import { 
  connectBluetoothScale, 
  quickReconnect, 
  getStoredDeviceInfo,
  clearStoredDevice,
  isBleHalfOfDualModeScale,
  isScaleConnected,
  getLastKnownScaleWeight,
  resubscribeScaleNotifications,
  type ScaleType 
} from '@/services/bluetooth';
import {
  isClassicBluetoothAvailable,
  getPairedScales,
  connectClassicScale,
  quickReconnectClassicScale,
  getStoredClassicDevice,
  requestClassicBluetoothPermissions,
  isClassicPrinterConnected,
  getCurrentClassicPrinterInfo,
  syncClassicScaleConnectionState,
  type ClassicBluetoothDevice,
} from '@/services/bluetoothClassic';
import { useAppSettings } from '@/hooks/useAppSettings';

// Stable reading configuration
const STABLE_READING_THRESHOLD = 0.1; // Max 0.1kg (100g) threshold to consider "stable" (supports 0.1kg and 0.2kg even-number step scales)
const STABLE_READING_COUNT = 2; // Number of consecutive matching quantized readings required (~100-200ms)
const STABLE_READING_TIMEOUT = 5000; // Max wait time in ms

interface UseScaleConnectionOptions {
  onWeightChange: (weight: number) => void;
  onEntryTypeChange: (entryType: 'scale' | 'manual') => void;
}

// Request Bluetooth permissions
export const requestPermissions = async (): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) return true;

  try {
    const granted = await requestClassicBluetoothPermissions();
    if (!granted) {
      toast.error('Bluetooth permissions required to connect to scale');
      return false;
    }
    return true;
  } catch (error) {
    console.warn('Permission request error:', error);
    return true; // Continue anyway on web
  }
};

// Global module-level tracker to deduplicate scaleStabilityChange dispatches across all hook instances
let globalLastDispatchedStability: boolean | null = null;
let globalLastDispatchedWeight: number | null = null;

export const resetGlobalStabilityTracker = () => {
  globalLastDispatchedStability = null;
  globalLastDispatchedWeight = null;
};

export const useScaleConnection = ({ onWeightChange, onEntryTypeChange }: UseScaleConnectionOptions) => {
  // Initialize from actual bluetooth state - recheck on each render to catch late connections
  const [scaleConnected, setScaleConnected] = useState(() => {
    const connected = isScaleConnected();
    console.log(`🔌 useScaleConnection init: scaleConnected=${connected}`);
    return connected;
  });
  const [scaleType, setScaleType] = useState<ScaleType>('Unknown');
  const [connectionType, setConnectionType] = useState<'ble' | 'classic-spp'>('ble');
  const [isConnecting, setIsConnecting] = useState(false);
  const [liveWeight, setLiveWeight] = useState(0);

  // v2.12.56: Logic-level stable reading state (prevents React render race conditions)
  const isWaitingForStableRef = useRef(false);
  const [isWaitingForStable, setIsWaitingForStable] = useState(false);

  // Sync state and ref
  const updateWaitingState = useCallback((waiting: boolean) => {
    isWaitingForStableRef.current = waiting;
    setIsWaitingForStable(waiting);
  }, []);

  // Re-sync connection state and last known scale reading on mount
  useEffect(() => {
    const checkAndSyncMount = async () => {
      await syncClassicScaleConnectionState().catch(() => {});
      const currentlyConnected = isScaleConnected();
      console.log(`🔄 useScaleConnection mount check: scaleConnected=${currentlyConnected}`);
      if (currentlyConnected !== scaleConnected) {
        setScaleConnected(currentlyConnected);
      }
      if (currentlyConnected) {
        const lastKnown = getLastKnownScaleWeight();
        if (lastKnown && typeof lastKnown.weight === 'number') {
          console.log(`⚖️ Seeding initial scale weight on mount: ${lastKnown.weight} kg (${lastKnown.scaleType})`);
          setLiveWeight(lastKnown.weight);
          if (lastKnown.scaleType) setScaleType(lastKnown.scaleType);
          onWeightChangeRef.current(lastKnown.weight);
          onEntryTypeChangeRef.current('scale');
        }
      }
    };
    checkAndSyncMount();
  }, []);
  
  // Classic Bluetooth state
  const [classicBtAvailable, setClassicBtAvailable] = useState(false);
  const [showPairedDevices, setShowPairedDevices] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<ClassicBluetoothDevice[]>([]);
  const [isLoadingPaired, setIsLoadingPaired] = useState(false);
  
  // Stable reading state
  const [stableReadingProgress, setStableReadingProgress] = useState(0);
  const [lastRawWeight, setLastRawWeight] = useState(0);
  const stableReadingsRef = useRef<number[]>([]);
  const lastStableWeightRef = useRef<number | null>(null);
  const deviatingCountRef = useRef<number>(0);
  const deviatingStartTimeRef = useRef<number>(0);
  const stableTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Get settings
  const appSettings = useAppSettings();
  const { requireStableReading } = appSettings;
  
  // Check Classic BT availability on mount
  useEffect(() => {
    const checkClassicBt = async () => {
      const available = await isClassicBluetoothAvailable();
      setClassicBtAvailable(available);
    };
    checkClassicBt();
  }, []);
  
  // Listen for connection state changes
  useEffect(() => {
    const handleScaleChange = (e: CustomEvent<{ connected: boolean }>) => {
      setScaleConnected(e.detail.connected);
      if (!e.detail.connected) {
        setLiveWeight(0);
      }
    };
    
    window.addEventListener('scaleConnectionChange', handleScaleChange as EventListener);
    
    return () => {
      window.removeEventListener('scaleConnectionChange', handleScaleChange as EventListener);
    };
  }, []);

  // Use refs to avoid stale closures in event handlers
  const onWeightChangeRef = useRef(onWeightChange);
  const onEntryTypeChangeRef = useRef(onEntryTypeChange);
  
  useEffect(() => {
    onWeightChangeRef.current = onWeightChange;
    onEntryTypeChangeRef.current = onEntryTypeChange;
  }, [onWeightChange, onEntryTypeChange]);

  // Listen for global weight updates from any scale connection
  useEffect(() => {
    const handleWeightUpdate = (e: CustomEvent<{ weight: number; scaleType: ScaleType }>) => {
      const { weight: newWeight, scaleType: type } = e.detail;

      if (!isScaleConnected()) {
        syncClassicScaleConnectionState().catch(() => {});
      }

      if (!isScaleConnected()) {
        console.log('🚫 Ignoring scaleWeightUpdate — no scale currently connected (likely printer cross-talk)');
        return;
      }

      // Use the stabilized reading logic
      handleScaleReading(newWeight, type);
    };
    
    window.addEventListener('scaleWeightUpdate', handleWeightUpdate as EventListener);
    console.log('📡 useScaleConnection: Now listening for scaleWeightUpdate events');
    
    return () => {
      console.log('📡 useScaleConnection: Removed scaleWeightUpdate listener');
      window.removeEventListener('scaleWeightUpdate', handleWeightUpdate as EventListener);
    };
  }, [handleScaleReading]);

  // Check if readings are stable (within threshold)
  const areReadingsStable = useCallback((readings: number[]): boolean => {
    if (readings.length < STABLE_READING_COUNT) return false;
    const recentReadings = readings.slice(-STABLE_READING_COUNT);
    const min = Math.min(...recentReadings);
    const max = Math.max(...recentReadings);
    const thresh = isTwoDecimalScale() ? 0.02 : STABLE_READING_THRESHOLD;
    return (max - min) <= thresh && min >= -50;
  }, []);

  const dispatchStabilityChange = useCallback((isStable: boolean, weight: number) => {
    if (globalLastDispatchedStability !== isStable || globalLastDispatchedWeight !== weight) {
      globalLastDispatchedStability = isStable;
      globalLastDispatchedWeight = weight;
      window.dispatchEvent(new CustomEvent('scaleStabilityChange', { detail: { isStable, weight } }));
    }
  }, []);

  // Handle weight reading from scale (BLE or Classic)
  // Uses refs to avoid stale closures
  const handleScaleReading = useCallback((newWeight: number, type?: ScaleType) => {
    const isWaiting = isWaitingForStableRef.current;
    setLastRawWeight(newWeight);
    setLiveWeight(newWeight);
    if (type) setScaleType(type);

    const roundedWeight = roundWeight(newWeight, 3);

    // Always propagate live weight immediately to parent/form so it never gets stuck
    onWeightChangeRef.current(roundedWeight);
    onEntryTypeChangeRef.current('scale');

    // zeroOpt return-to-zero protection: if weight is <= zeroThreshold kg, propagate immediately
    const zeroThresh = getZeroThreshold();
    if (newWeight <= zeroThresh) {
      updateWaitingState(false);
      setStableReadingProgress(newWeight === 0 ? 0 : 100);
      stableReadingsRef.current = [];
      lastStableWeightRef.current = newWeight;
      deviatingCountRef.current = 0;
      deviatingStartTimeRef.current = 0;
      dispatchStabilityChange(true, roundedWeight);
      return;
    }
    
    if (requireStableReading && newWeight !== 0) {
      // Quantize using strict direct truncation (roundWeight) rather than Math.round.
      const quantizedWeight = roundWeight(newWeight, 1);
      const stepThresh = isTwoDecimalScale() ? 0.02 : STABLE_READING_THRESHOLD;

      // FLICKER DETECTOR: If new weight deviates from last stable weight, check if it's a transient glitch.
      const isFlickering = lastStableWeightRef.current !== null &&
        Math.abs(quantizedWeight - lastStableWeightRef.current) > (isTwoDecimalScale() ? 0.02 : 0.08);

      if (isFlickering) {
        const now = Date.now();
        if (deviatingStartTimeRef.current === 0) {
          deviatingStartTimeRef.current = now;
        }
        deviatingCountRef.current += 1;

        // Transient glitch guard: require at least 2 consecutive deviating readings or >= 80ms window before clearing locked stable weight
        const elapsedMs = now - deviatingStartTimeRef.current;
        if (deviatingCountRef.current < 2 && elapsedMs < 80) {
          console.log(`🛡️ [BT][glitch-guard] Suppressed transient reading glitch: ${newWeight} kg (last stable: ${lastStableWeightRef.current} kg, count: ${deviatingCountRef.current})`);
          return;
        }

        // Confirmed true weight change: unlock capture state
        deviatingCountRef.current = 0;
        deviatingStartTimeRef.current = 0;
        lastStableWeightRef.current = null;
        stableReadingsRef.current = [quantizedWeight];
        updateWaitingState(true);
        setStableReadingProgress(33);
        dispatchStabilityChange(false, quantizedWeight);
        return;
      }

      // Reading returned to stable range — reset transient deviation tracker
      deviatingCountRef.current = 0;
      deviatingStartTimeRef.current = 0;

      // Detect step changes and flush previous readings immediately
      const lastReading = stableReadingsRef.current.length > 0 ? stableReadingsRef.current[stableReadingsRef.current.length - 1] : null;
      if (lastReading !== null && Math.abs(quantizedWeight - lastReading) >= stepThresh) {
        stableReadingsRef.current = [quantizedWeight];
      } else {
        stableReadingsRef.current.push(quantizedWeight);
      }
      
      // Keep only recent readings
      if (stableReadingsRef.current.length > STABLE_READING_COUNT * 2) {
        stableReadingsRef.current = stableReadingsRef.current.slice(-STABLE_READING_COUNT);
      }
      
      // Update progress
      const progress = Math.min(100, (stableReadingsRef.current.length / STABLE_READING_COUNT) * 100);
      setStableReadingProgress(progress);
      
      // Check if stable
      if (areReadingsStable(stableReadingsRef.current)) {
        const stableWeight = stableReadingsRef.current.slice(-STABLE_READING_COUNT)
          .reduce((a, b) => a + b, 0) / STABLE_READING_COUNT;
        
        const finalWeight = roundWeight(stableWeight, 3);
        
        const isNewStableReading = lastStableWeightRef.current === null || Math.abs(finalWeight - lastStableWeightRef.current) >= stepThresh;
        if (isNewStableReading) {
          console.log(`⚖️ Stability reached: ${finalWeight} kg (raw: ${newWeight})`);
          lastStableWeightRef.current = finalWeight;
        }

        updateWaitingState(false);
        setStableReadingProgress(100);

        if (stableTimeoutRef.current) {
          clearTimeout(stableTimeoutRef.current);
          stableTimeoutRef.current = null;
        }

        dispatchStabilityChange(true, finalWeight);
      } else {
        updateWaitingState(true);
        lastStableWeightRef.current = null;
        if (stableReadingsRef.current.length > STABLE_READING_COUNT) {
          stableReadingsRef.current = [quantizedWeight];
        }
        dispatchStabilityChange(false, quantizedWeight);
      }
    } else {
      if (newWeight <= 0) {
        updateWaitingState(false);
        setStableReadingProgress(0);
        stableReadingsRef.current = [];
        lastStableWeightRef.current = newWeight;
      }
    }
  }, [requireStableReading, areReadingsStable, updateWaitingState]);

  // Handle Classic BT weight update (without type parameter)
  const handleClassicWeightUpdate = useCallback((newWeight: number) => {
    handleScaleReading(newWeight, 'Classic-SPP');
  }, [handleScaleReading]);

  // Request Bluetooth permissions (local wrapper for hook consistency)
  const handleRequestPermissions = useCallback(async () => {
    return await requestPermissions();
  }, []);

  // Ensure Bluetooth is enabled
  const ensureBluetoothEnabled = useCallback(async (): Promise<boolean> => {
    if (!Capacitor.isNativePlatform()) return true;
    
    try {
      await BleClient.initialize();
      // Check if Bluetooth is enabled
      const isEnabled = await BleClient.isEnabled();
      if (!isEnabled) {
        console.log('📡 Bluetooth is disabled, prompting to enable...');
        // On Android, this will show a system prompt
        await BleClient.enable();
        // Wait a bit for it to actually turn on
        await new Promise(resolve => setTimeout(resolve, 1000));
        return await BleClient.isEnabled();
      }
      return true;
    } catch (error) {
      console.warn('⚠️ Failed to enable Bluetooth:', error);
      return false;
    }
  }, []);

  // Connect via BLE (scan for devices)
  const connectBLE = useCallback(async () => {
    // 1. Ensure BT is enabled
    const btEnabled = await ensureBluetoothEnabled();
    if (!btEnabled) {
      toast.error('Please turn on Bluetooth to connect to the scale');
      return;
    }

    const hasPermission = await handleRequestPermissions();
    if (!hasPermission) return;
    
    setIsConnecting(true);
    stableReadingsRef.current = [];
    setStableReadingProgress(0);
    
    try {
      const result = await connectBluetoothScale(handleScaleReading);

      if (result.success) {
        setScaleConnected(true);
        setScaleType(result.type);
        setConnectionType('ble');
        toast.success(`Scale connected: ${result.type}`);
        
        // Start stable reading timeout if enabled
        if (requireStableReading) {
          stableTimeoutRef.current = setTimeout(() => {
            if (isWaitingForStable) {
              toast.warning('Waiting for stable reading...');
            }
          }, STABLE_READING_TIMEOUT);
        }
      } else {
        // Provide helpful error message with suggestion
        const errorMsg = result.error || 'Failed to connect to scale';
        if (errorMsg.includes('notification') || errorMsg.includes('CCCD')) {
          toast.error('Scale notification setup failed. Try Classic Bluetooth from Settings.');
        } else {
          toast.error(errorMsg);
        }
      }
    } catch (error: any) {
      console.error('BLE connection error:', error);
      const errorMsg = error?.message || String(error);
      
      // Provide actionable error messages
      if (errorMsg.includes('notification') || errorMsg.includes('CCCD') || errorMsg.includes('Settings')) {
        toast.error('BLE notification failed. Try using Classic Bluetooth connection instead.', {
          duration: 5000,
        });
      } else if (errorMsg.includes('cancelled') || errorMsg.includes('canceled')) {
        // User cancelled - no toast needed
      } else {
        toast.error('Connection failed. Please try again.');
      }
    }
    setIsConnecting(false);
  }, [handleScaleReading, requireStableReading, isWaitingForStable, handleRequestPermissions]);

  // Show paired devices dialog for Classic BT
  const showPairedDevicesDialog = useCallback(async () => {
    const hasPermission = await handleRequestPermissions();
    if (!hasPermission) return;
    
    setIsLoadingPaired(true);
    setShowPairedDevices(true);
    
    try {
      const scales = await getPairedScales();
      setPairedDevices(scales);
      
      // Silent - no toast notification for empty device list
    } catch (error) {
      console.error('Error getting paired devices:', error);
    }
    
    setIsLoadingPaired(false);
  }, [handleRequestPermissions]);

  // Connect to a specific Classic BT device
  const connectClassicDevice = useCallback(async (device: ClassicBluetoothDevice) => {
    // 1. Ensure BT is enabled
    const btEnabled = await ensureBluetoothEnabled();
    if (!btEnabled) {
      toast.error('Please turn on Bluetooth to connect to the scale');
      return;
    }

    setShowPairedDevices(false);
    setIsConnecting(true);
    stableReadingsRef.current = [];
    setStableReadingProgress(0);

    try {
      const result = await connectClassicScale(device, handleClassicWeightUpdate);

      if (result.success) {
        setScaleConnected(true);
        setScaleType('Classic-SPP');
        setConnectionType('classic-spp');
        toast.success(`Connected to ${device.name}`);
        
        if (requireStableReading) {
          stableTimeoutRef.current = setTimeout(() => {
            if (isWaitingForStable) {
              toast.warning('Waiting for stable reading...');
            }
          }, STABLE_READING_TIMEOUT);
        }
      } else {
        toast.error(result.error || 'Failed to connect');
      }
    } catch (error) {
      console.error('Classic BT connection error:', error);
      toast.error('Classic BT connection failed');
    }
    
    setIsConnecting(false);
  }, [handleClassicWeightUpdate, requireStableReading, isWaitingForStable]);

  // Quick reconnect to last used device (supports both Classic SPP and BLE scales)
  const autoReconnect = useCallback(async () => {
    if (scaleConnected) return;

    const classicDevice = getStoredClassicDevice();
    const bleDevice = getStoredDeviceInfo();

    if (!classicDevice && !bleDevice) return;

    // Ensure Bluetooth is enabled before attempting auto-reconnect
    if (Capacitor.isNativePlatform()) {
      const isEnabled = await BleClient.isEnabled();
      if (!isEnabled) {
        console.log('📡 autoReconnect skipped: Bluetooth is disabled');
        return;
      }
    }

    const isClassic = Boolean(
      classicDevice &&
      (!bleDevice || (classicDevice.timestamp || 0) >= (bleDevice.timestamp || 0) || bleDevice.connectionType === 'classic-spp')
    );

    setIsConnecting(true);

    if (isClassic && classicDevice) {
      console.log(`🔄 autoReconnect attempting Classic SPP reconnect to ${classicDevice.name} (${classicDevice.address})`);
      const result = await quickReconnectClassicScale(handleClassicWeightUpdate);
      setIsConnecting(false);

      if (result.success) {
        setScaleConnected(true);
        setScaleType('Classic-SPP');
        setConnectionType('classic-spp');
      }
    } else if (bleDevice) {
      // v2.10.69: Guard for integrated POS hardware. If a Classic printer is
      // currently connected and its address matches the stored "scale" device id
      if (isClassicPrinterConnected()) {
        const printerInfo = getCurrentClassicPrinterInfo();
        const storedId = (bleDevice.deviceId || '').toUpperCase();
        const printerAddr = (printerInfo?.address || '').toUpperCase();
        if (printerInfo && storedId && printerAddr && storedId === printerAddr) {
          console.warn(
            `🚫 [v2.10.69] Skipping BLE scale autoReconnect — stored scale id (${storedId}) matches connected printer (${printerAddr}).`
          );
          setIsConnecting(false);
          return;
        }
      }

      console.log(`🔄 autoReconnect attempting BLE reconnect to ${bleDevice.deviceName} (${bleDevice.deviceId})`);
      const result = await quickReconnect(bleDevice.deviceId, handleScaleReading);
      setIsConnecting(false);

      if (result.success) {
        setScaleConnected(true);
        setScaleType(result.type);
        setConnectionType('ble');
      }
    } else {
      setIsConnecting(false);
    }
  }, [handleScaleReading, handleClassicWeightUpdate, scaleConnected]);

  // Force re-subscribe to BLE notifications (when weight stops flowing)
  const forceResubscribe = useCallback(async () => {
    if (!scaleConnected || connectionType !== 'ble') {
      toast.error('No BLE scale connected');
      return;
    }
    
    setIsConnecting(true);
    toast.info('Re-subscribing to scale notifications...');
    
    const result = await resubscribeScaleNotifications(handleScaleReading);
    
    setIsConnecting(false);
    
    if (result.success) {
      toast.success('Notifications restored');
    } else {
      toast.error(result.error || 'Resubscribe failed');
    }
  }, [scaleConnected, connectionType, handleScaleReading]);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (stableTimeoutRef.current) {
        clearTimeout(stableTimeoutRef.current);
      }
    };
  }, []);

  return {
    // Connection state
    scaleConnected,
    scaleType,
    connectionType,
    isConnecting,
    liveWeight,
    
    // Classic BT state
    classicBtAvailable,
    showPairedDevices,
    setShowPairedDevices,
    pairedDevices,
    isLoadingPaired,
    
    // Stable reading state
    isWaitingForStable,
    stableReadingProgress,
    lastRawWeight,
    requireStableReading,
    
    // Actions
    connectBLE,
    showPairedDevicesDialog,
    connectClassicDevice,
    autoReconnect,
    forceResubscribe,
    requestPermissions: handleRequestPermissions,
  };
};
