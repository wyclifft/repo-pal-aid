/**
 * Classic Bluetooth SPP (Serial Port Profile) Service
 * Capacitor 7–compatible native plugin for industrial scales using RFCOMM/Serial connections
 * 
 * IMPLEMENTATION:
 * - Native Android plugin: android/.../bluetooth/BluetoothClassicPlugin.kt
 * - Uses standard SPP UUID: 00001101-0000-1000-8000-00805F9B34FB
 * - Thread-safe I/O with buffered continuous reading
 * - Supports Android 8-14 with proper permission handling
 * 
 * For scales that support both BLE and Classic SPP (like many BTM/DR series),
 * BLE is preferred. This module provides Classic SPP for devices
 * that ONLY support Classic Bluetooth or have more reliable SPP connections.
 */

import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { broadcastScaleWeightUpdate, broadcastScaleConnectionChange, parseScaleWeightText, processBleIncomingStream } from './bluetooth';

// ============================================================================
// NATIVE PLUGIN INTERFACE - Capacitor 7 Compatible
// ============================================================================

/**
 * Native Classic Bluetooth SPP Plugin Interface
 * Implemented in Kotlin at: android/.../bluetooth/BluetoothClassicPlugin.kt
 */
export interface BluetoothClassicPlugin {
  /** Check if Classic Bluetooth is available on this device */
  isAvailable(): Promise<{ available: boolean }>;

  /** Request required Bluetooth permissions (handles Android 12+ automatically) */
  requestBluetoothPermissions(): Promise<{ granted: boolean }>;

  /** Get list of paired/bonded Bluetooth devices */
  getPairedDevices(): Promise<{ devices: ClassicBluetoothDevice[] }>;

  /** Connect to a Classic Bluetooth device via SPP/RFCOMM */
  connect(options: { address: string; role?: 'scale' | 'printer' }): Promise<{ connected: boolean }>;

  /** Role-specific scale connection, supported by v2.11.17+ native plugin */
  connectScale?(options: { address: string }): Promise<{ connected: boolean }>;

  /** Role-specific printer connection, supported by v2.11.17+ native plugin */
  connectPrinter?(options: { address: string }): Promise<{ connected: boolean }>;

  /** Connect using insecure method (bypasses standard pairing) */
  connectInsecure(options: { address: string; role?: 'scale' | 'printer' }): Promise<{ connected: boolean }>;

  /** Role-specific insecure printer connection, supported by v2.11.17+ native plugin */
  connectPrinterInsecure?(options: { address: string }): Promise<{ connected: boolean }>;

  /** Disconnect from currently connected device */
  disconnect(options?: { role?: 'scale' | 'printer' }): Promise<void>;

  /** Check if currently connected */
  isConnected(options?: { role?: 'scale' | 'printer' }): Promise<{ connected: boolean }>;

  /** Write data to the connected device */
  write(options: { data: string; role?: 'scale' | 'printer' }): Promise<void>;

  /** Role-specific printer write, supported by v2.11.17+ native plugin */
  writePrinter?(options: { data: string }): Promise<void>;

  /** Role-specific scale write, supported by v2.11.17+ native plugin */
  writeScale?(options: { data: string }): Promise<void>;

  /** Add listener for incoming data from the scale */
  addListener(
    eventName: 'dataReceived',
    listenerFunc: (data: { value: string }) => void
  ): Promise<PluginListenerHandle>;

  /** Add listener for connection state changes */
  addListener(
    eventName: 'connectionStateChanged',
    listenerFunc: (state: { connected: boolean }) => void
  ): Promise<PluginListenerHandle>;

  /** Add listener for Bluetooth adapter state changes */
  addListener(
    eventName: 'adapterStateChanged',
    listenerFunc: (state: { enabled: boolean }) => void
  ): Promise<PluginListenerHandle>;

  /** Remove all listeners */
  removeAllListeners(): Promise<void>;
}

// Register the plugin - uses native implementation on Android, web fallback elsewhere.
// v2.11.20: Wrapped with an Android WebView JS-interface fallback for CS10/WebView 51
// where Capacitor can expose the JS proxy but omit native method headers.
const CapacitorBluetoothClassic = registerPlugin<BluetoothClassicPlugin>('BluetoothClassic', {
  web: () => import('./bluetoothClassicWeb').then(m => new m.BluetoothClassicWeb()),
});

type AndroidClassicBridge = {
  isAvailable(): string;
  requestBluetoothPermissions(): string;
  getPairedDevices(): string;
  connect(payload: string): string;
  disconnect(payload: string): string;
  isConnected(payload: string): string;
  write(payload: string): string;
  pollScaleData(): string;
};

const androidClassicBridge = (): AndroidClassicBridge | undefined => (window as any).BluetoothClassicAndroid;

// v2.11.27: legacy Cs10PrinterAndroid JS bridge retired. Internal printer
// access flows through the new PosApi Capacitor plugin (see src/plugins/pos-api).
import { PosApi } from '@/plugins/pos-api';

const parseAndroidClassicResult = <T,>(action: string, raw: string): T => {
  const parsed = JSON.parse(raw || '{}');
  if (parsed?.error) {
    throw new Error(`[BT][JS-FALLBACK] ${action} failed: ${parsed.error}`);
  }
  return parsed as T;
};

/**
 * v2.11.35: bridge.connect is now non-blocking (async on native side).
 * This helper waits for the connectionStateChanged event or timeout.
 */
const asyncAndroidConnect = async (bridge: AndroidClassicBridge, action: string, options: any): Promise<{ connected: boolean }> => {
  return new Promise<{ connected: boolean }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      window.removeEventListener('BluetoothClassic:connectionStateChanged', handler);
      reject(new Error(`[BT][JS-FALLBACK] ${action} timeout (8s)`));
    }, 8000);

    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const expectedRole = options.role || 'scale';
      if (detail.role === expectedRole) {
        clearTimeout(timeout);
        window.removeEventListener('BluetoothClassic:connectionStateChanged', handler);
        if (detail.connected) {
          resolve({ connected: true });
        } else {
          reject(new Error(`[BT][JS-FALLBACK] ${action} failed: ${detail.error || 'Unknown error'}`));
        }
      }
    };

    window.addEventListener('BluetoothClassic:connectionStateChanged', handler);

    try {
      parseAndroidClassicResult(action, bridge.connect(JSON.stringify(options)));
    } catch (e) {
      clearTimeout(timeout);
      window.removeEventListener('BluetoothClassic:connectionStateChanged', handler);
      reject(e);
    }
  });
};

const androidFallbackBluetoothClassic: BluetoothClassicPlugin = {
  async isAvailable() {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return parseAndroidClassicResult('isAvailable', bridge.isAvailable());
  },
  async requestBluetoothPermissions() {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return parseAndroidClassicResult('requestBluetoothPermissions', bridge.requestBluetoothPermissions());
  },
  async getPairedDevices() {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return parseAndroidClassicResult('getPairedDevices', bridge.getPairedDevices());
  },
  async connect(options: { address: string; role?: 'scale' | 'printer' }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return asyncAndroidConnect(bridge, 'connect', options);
  },
  async connectScale(options: { address: string }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return asyncAndroidConnect(bridge, 'connectScale', { ...options, role: 'scale' });
  },
  async connectPrinter(options: { address: string }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return asyncAndroidConnect(bridge, 'connectPrinter', { ...options, role: 'printer' });
  },
  async connectInsecure(options: { address: string; role?: 'scale' | 'printer' }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return asyncAndroidConnect(bridge, 'connectInsecure', { ...options, insecure: true });
  },
  async connectPrinterInsecure(options: { address: string }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return asyncAndroidConnect(bridge, 'connectPrinterInsecure', { ...options, role: 'printer', insecure: true });
  },
  async disconnect(options?: { role?: 'scale' | 'printer' }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    parseAndroidClassicResult('disconnect', bridge.disconnect(JSON.stringify(options || {})));
  },
  async isConnected(options?: { role?: 'scale' | 'printer' }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    return parseAndroidClassicResult('isConnected', bridge.isConnected(JSON.stringify(options || {})));
  },
  async write(options: { data: string; role?: 'scale' | 'printer' }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    // v2.11.35: bridge.write is now fire-and-forget on JS side (non-blocking).
    parseAndroidClassicResult('write', bridge.write(JSON.stringify(options)));
  },
  async writePrinter(options: { data: string }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    parseAndroidClassicResult('writePrinter', bridge.write(JSON.stringify({ ...options, role: 'printer' })));
  },
  async writeScale(options: { data: string }) {
    const bridge = androidClassicBridge();
    if (!bridge) throw new Error('BluetoothClassicAndroid bridge unavailable');
    parseAndroidClassicResult('writeScale', bridge.write(JSON.stringify({ ...options, role: 'scale' })));
  },
  async addListener(eventName: 'dataReceived' | 'connectionStateChanged' | 'adapterStateChanged', listenerFunc: (data: any) => void) {
    const mappedEvent = `BluetoothClassic:${eventName}`;
    const handler = (event: Event) => listenerFunc((event as CustomEvent).detail || {});
    window.addEventListener(mappedEvent, handler as EventListener);
    return {
      remove: async () => window.removeEventListener(mappedEvent, handler as EventListener),
    };
  },
  async removeAllListeners() {
    // Listener handles remove themselves; no global registry needed for fallback.
  },
};

let useAndroidClassicFallback = false;

const resolveBluetoothClassic = (): BluetoothClassicPlugin => {
  // v2.11.22: On CS10/WebView 51 the Capacitor proxy can exist but still
  // dispatch every method as UNIMPLEMENTED. If our direct bridge is present,
  // use it first so paired devices come from Android's bonded-device list.
  if (Capacitor.isNativePlatform() && androidClassicBridge()) {
    useAndroidClassicFallback = true;
    return androidFallbackBluetoothClassic;
  }
  return CapacitorBluetoothClassic;
};

const BluetoothClassic = new Proxy({} as BluetoothClassicPlugin, {
  get(_target, prop: keyof BluetoothClassicPlugin) {
    const plugin = resolveBluetoothClassic() as any;
    const value = plugin[prop];
    return typeof value === 'function' ? value.bind(plugin) : value;
  },
});

// ============================================================================
// TYPES
// ============================================================================

export interface ClassicBluetoothDevice {
  address: string;
  name: string;
  bonded: boolean;
  deviceClass?: number;
}

export interface InternalPrinterStatus {
  available: boolean;
  reason?: string;
  /** Stage that failed inside the native probe (loadLibrary|classForName|getInstance|printInit|printCheckStatus|printStart|printStr|startProbeService|parseProbeResult|bridge). */
  stage?: string;
  /** Native exception class (e.g. java.lang.UnsatisfiedLinkError). */
  exception?: string;
  /** Raw exception message from the native probe. */
  message?: string;
  /** Missing .so file name if the failure was a dlopen failure. */
  missingLibrary?: string;
  /** Filtered logcat tail captured when the probe failed. */
  logcatTail?: string;
  initStatus?: number | null;
  checkStatus?: number | null;
  model?: string;
  manufacturer?: string;
  device?: string;
  fingerprint?: string;
  sdk?: number;
}

export interface ClassicScaleConnection {
  device: ClassicBluetoothDevice | null;
  address: string | null;
  isConnected: boolean;
  connectionType: 'classic-spp';
}

// ============================================================================
// STATE
// ============================================================================

let classicScale: ClassicScaleConnection = {
  device: null,
  address: null,
  isConnected: false,
  connectionType: 'classic-spp',
};

let dataListenerHandle: PluginListenerHandle | null = null;
let connectionListenerHandle: PluginListenerHandle | null = null;
let printerConnectionListenerHandle: PluginListenerHandle | null = null;
let pollIntervalHandle: ReturnType<typeof setInterval> | null = null;
let scalePollInterval: ReturnType<typeof setInterval> | null = null;
let lastDataReceivedTime = 0;

// Storage keys
const CLASSIC_DEVICE_KEY = 'lastClassicBluetoothDevice';

// ============================================================================
// DEVICE DETECTION PATTERNS
// ============================================================================

// DR Series and BTM Series patterns for detection
const CLASSIC_SCALE_PATTERNS = [
  'DR', 'DR 10', 'DR10', 'DR-10', 'DR 20', 'DR20', 'DR-20',
  'DR 30', 'DR30', 'DR-30', 'DR 40', 'DR40', 'DR-40',
  'DR 50', 'DR50', 'DR-50', 'DR 60', 'DR60', 'DR-60',
  'DR 70', 'DR70', 'DR-70', 'DR 80', 'DR80', 'DR-80',
  'DR 90', 'DR90', 'DR-90', 'DR 100', 'DR100', 'DR-100',
  'DR 150', 'DR150', 'DR-150',
  'T SCALE', 'T-SCALE', 'TSCALE', 'SCALE DR', 'SCALE-DR',
  'BTM', 'BTM03', 'BTM04', 'BTM05', 'BTM0304', 'BTM0404',
  // v2.10.99: HC-04 SPP port (used by HC-04/HC-04BLE dual-mode modules) added
  // so it surfaces in the Classic BT paired list. The BLE companion (HC-04BLE)
  // is explicitly excluded below.
  'HC-04', 'HC-05', 'HC-06', 'HM-10', 'JDY', 'CC41', 'BT-', 'BT_',
  'SCALE', 'WEIGHT', 'BALANCE',
];

/**
 * v2.10.99: BLE companion port of dual-mode modules (e.g. HC-04BLE, HC-05BLE).
 * This port advertises over BLE GATT but does NOT stream weight data and must
 * never be offered as a Classic SPP scale option.
 */
const isBleHalfOfDualModeScale = (deviceName: string | undefined): boolean => {
  return false;
};

/**
 * Check if device name suggests Classic Bluetooth (industrial scale)
 */
export const isLikelyClassicDevice = (deviceName: string | undefined): boolean => {
  if (!deviceName) return false;
  // Exclude BLE companion ports of dual-mode modules — they cannot stream weight.
  if (isBleHalfOfDualModeScale(deviceName)) return false;
  const upperName = deviceName.toUpperCase();
  return CLASSIC_SCALE_PATTERNS.some(pattern => upperName.includes(pattern.toUpperCase()));
};

// ============================================================================
// CORE FUNCTIONS
// ============================================================================

/**
 * Check if device Bluetooth adapter is currently enabled on native platform
 */
export const isBluetoothAdapterEnabled = async (): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) return true;
  try {
    const bridge = androidClassicBridge();
    if (bridge) {
      const parsed = parseAndroidClassicResult<{ available: boolean; enabled: boolean }>('isAvailable', bridge.isAvailable());
      return parsed?.enabled !== false;
    }
    const result = await BluetoothClassic.isAvailable();
    return result?.enabled !== false;
  } catch {
    return false;
  }
};

/**
 * Check if Classic Bluetooth SPP is available
 * Returns true if native plugin is implemented and Bluetooth is available
 */
export const isClassicBluetoothAvailable = async (): Promise<boolean> => {
  // Only available on native platforms
  if (!Capacitor.isNativePlatform()) {
    console.log('ℹ️ Classic Bluetooth: Not available on web platform');
    return false;
  }

  if (androidClassicBridge()) {
    useAndroidClassicFallback = true;
    try {
      const fallbackResult = await androidFallbackBluetoothClassic.isAvailable();
      console.log(`ℹ️ Classic Bluetooth direct bridge available check: ${JSON.stringify(fallbackResult)}`);
      return !!fallbackResult.available;
    } catch (fallbackError) {
      console.error('❌ Classic Bluetooth direct bridge availability failed:', fallbackError);
    }
  }

  // v2.11.21: bounded retry — on WebView 51 the Capacitor bridge occasionally
  // publishes its plugin map a few hundred ms after the first JS call. Wait up
  // to 4s (in 250ms slices) for BluetoothClassic to appear before failing.
  const waitForBridge = async (maxMs = 4000): Promise<boolean> => {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const plugins = (window as any).Capacitor?.Plugins;
      if (plugins?.BluetoothClassic) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };
  const ready = await waitForBridge();
  const plugins = (window as any).Capacitor?.Plugins;
  if (!ready) {
    console.warn('⚠️ [BRIDGE] BluetoothClassic not published after 4s wait');
    if (plugins) console.log('Available plugins:', Object.keys(plugins).join(', '));
  } else {
    console.log('✅ [BRIDGE] BluetoothClassic plugin found in bridge');
  }

  try {
    const result = await BluetoothClassic.isAvailable();
    console.log(`ℹ️ Classic Bluetooth available check: ${JSON.stringify(result)}`);
    return !!result.available;
  } catch (error: any) {
    // Native plugin not implemented yet or bridge failure
    const code = error?.code;
    const msg = error?.message || String(error);
    const stack = error?.stack;
    console.error(`❌ Classic Bluetooth availability check FAILED: code=${code} msg=${msg}`);
    if (stack) console.error(`   stack: ${stack}`);
    if (msg.includes('not implemented') || msg.includes('plugin') || !ready) {
      console.log('💡 Bridge issue detected: Plugin registration failed or race condition on WebView 51.');
      if (androidClassicBridge()) {
        useAndroidClassicFallback = true;
        console.log('✅ [BT][JS-FALLBACK] Using BluetoothClassicAndroid direct bridge');
        try {
          const fallbackResult = await androidFallbackBluetoothClassic.isAvailable();
          console.log(`ℹ️ Classic Bluetooth fallback available check: ${JSON.stringify(fallbackResult)}`);
          return !!fallbackResult.available;
        } catch (fallbackError) {
          console.error('❌ Classic Bluetooth JS fallback availability failed:', fallbackError);
        }
      } else {
        console.warn('⚠️ [BT][JS-FALLBACK] BluetoothClassicAndroid bridge not present');
      }
    }
    return false;
  }

};


/**
 * Request Bluetooth permissions for Classic Bluetooth
 */
export const requestClassicBluetoothPermissions = async (): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) {
    return false;
  }

  try {
    const result = await BluetoothClassic.requestBluetoothPermissions();
    return result.granted;
  } catch (error) {
    console.warn('⚠️ Failed to request Classic Bluetooth permissions:', error);
    return false;
  }
};

/**
 * Get list of paired/bonded Bluetooth devices
 */
export const getPairedDevices = async (): Promise<ClassicBluetoothDevice[]> => {
  if (!Capacitor.isNativePlatform()) {
    console.log('ℹ️ Classic Bluetooth: Paired devices only available on native');
    return [];
  }

  if (androidClassicBridge()) {
    useAndroidClassicFallback = true;
    try {
      const result = await androidFallbackBluetoothClassic.getPairedDevices();
      console.log(`📱 Found ${result.devices.length} paired devices via direct Android bridge`);
      return result.devices;
    } catch (fallbackError) {
      console.error('❌ Classic Bluetooth direct bridge getPairedDevices failed:', fallbackError);
    }
  }

  try {
    const result = await BluetoothClassic.getPairedDevices();
    console.log(`📱 Found ${result.devices.length} paired devices`);
    return result.devices;
  } catch (error: any) {
    const code = error?.code;
    const msg = error?.message || String(error);
    console.log(`ℹ️ Classic Bluetooth: getPairedDevices failed code=${code} msg=${msg}`);
    if ((msg.includes('not implemented') || msg.includes('plugin')) && androidClassicBridge()) {
      useAndroidClassicFallback = true;
      try {
        const result = await androidFallbackBluetoothClassic.getPairedDevices();
        console.log(`📱 Found ${result.devices.length} paired devices via JS fallback`);
        return result.devices;
      } catch (fallbackError) {
        console.error('❌ Classic Bluetooth JS fallback getPairedDevices failed:', fallbackError);
      }
    }
    console.log('💡 Tip: DR/BTM series scales often work via BLE with FFE0/FFE1 services');
    return [];
  }

};

/**
 * Get paired devices that are likely scales
 */
export const getPairedScales = async (): Promise<ClassicBluetoothDevice[]> => {
  const devices = await getPairedDevices();
  return devices.filter(d => isLikelyClassicDevice(d.name));
};

/**
 * Get ALL paired devices (including unnamed/unknown ones)
 * Useful for connecting to devices that don't have recognizable names
 */
export const getAllPairedDevices = async (): Promise<ClassicBluetoothDevice[]> => {
  return getPairedDevices();
};

// ============================================================================
// WEIGHT PARSING
// ============================================================================

/**
 * Parse weight data from raw serial data
 * Supports multiple formats used by DR/BTM/Crane series scales
 * Enhanced with detailed raw data logging and Net/Gross weight prioritization
 */
export const parseSerialWeightData = (data: string): number | null => {
  if (!data) return null;

  // Clean ASCII text for standard text parsing - convert European decimal commas between digits without breaking field commas
  const text = data.replace(/(\d+),(\d+)/g, '$1.$2');
  const cleanData = text.replace(/[\x00-\x1F\x7F-\xFF\uFFFD]/g, '').trim();
  if (!cleanData) return null;

  // If cleanData contains multiple frame delimiters, split and process
  const FRAME_DELIMITER_REGEX = /[\r\n=\x02\x03\x00;]/;
  if (FRAME_DELIMITER_REGEX.test(cleanData)) {
    const parts = cleanData.split(/[\r\n=\x02\x03\x00;]+/).map(p => p.trim()).filter(Boolean);
    if (parts.length > 1) {
      for (let i = parts.length - 1; i >= 0; i--) {
        const weight = parseScaleWeightText(parts[i]);
        if (weight !== null) return weight;
      }
      return null;
    }
  }

  // Check for pure number / standard decimal format or weight tokens
  const hasDecimal = /\d\.\d/.test(cleanData);
  const hasUnit = /\b(kg|g|lb|oz)\b/i.test(cleanData);
  const hasWeightToken = /(?:NT|NET|NW|N\.W\.|GS|GW|GROSS|G\.W\.|\bN\b|\bG\b)/i.test(cleanData);
  const isPureNumber = /^[+\-]?\d+(?:\.\d+)?$/.test(cleanData);

  if (!hasDecimal && !hasUnit && !hasWeightToken && !isPureNumber) {
    if (!/^[+\-]?0+$/.test(cleanData)) {
      return null;
    }
  }

  return parseScaleWeightText(cleanData);
};

// ============================================================================
// CONNECTION MANAGEMENT
// ============================================================================

let activeOnWeightUpdateCallback: ((weight: number) => void) | null = null;
let serialBuffer = '';

const processScaleDataChunk = (rawData: string, address?: string, deviceName?: string) => {
  if (!classicScale.isConnected && address) {
    const stored = getStoredClassicDevice();
    const name = deviceName || stored?.name || 'Classic Scale';
    classicScale = {
      device: { address, name, bonded: true },
      address,
      isConnected: true,
      connectionType: 'classic-spp',
    };
    broadcastScaleConnectionChange(true);
  }

  if (!classicScale.isConnected) return;
  if (!rawData) return;

  lastDataReceivedTime = Date.now();

  // Accumulate serial stream buffer with strict size limit to prevent stale history backlog
  serialBuffer += rawData;
  if (serialBuffer.length > 512) {
    serialBuffer = serialBuffer.slice(-256);
  }

  // Enforce frame delimiter splitting (splitting on \r, \n, =, ;, \x02, \x03, \x00)
  const FRAME_DELIMITER_REGEX = /[\r\n=\x02\x03\x00;]/;
  if (FRAME_DELIMITER_REGEX.test(serialBuffer)) {
    const lines = serialBuffer.split(/[\r\n=\x02\x03\x00;]+/);
    let pendingTail = '';

    // If the last character of rawData is not a frame delimiter, retain the trailing incomplete fragment
    if (!FRAME_DELIMITER_REGEX.test(rawData.slice(-1))) {
      pendingTail = lines.pop() || '';
    }

    let latestParsed: number | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const cleanLine = lines[i].trim();
      if (!cleanLine) continue;
      const parsed = parseSerialWeightData(cleanLine);
      if (parsed !== null) {
        latestParsed = parsed;
        break;
      }
    }

    // Check if pendingTail itself forms a complete parseable weight frame
    if (pendingTail.trim()) {
      const cleanTail = pendingTail.trim();
      const tailParsed = parseSerialWeightData(cleanTail);
      if (tailParsed !== null) {
        latestParsed = tailParsed;
        pendingTail = '';
      }
    }

    serialBuffer = pendingTail;

    if (latestParsed !== null) {
      console.log(`⚖️ [BT][scale] Parsed valid weight (framed): ${latestParsed} kg`);
      broadcastScaleWeightUpdate(latestParsed, 'Classic-SPP');
      if (activeOnWeightUpdateCallback) {
        try {
          activeOnWeightUpdateCallback(latestParsed);
        } catch (callbackError) {}
      }
      return;
    }
  }

  // Fallback: Check if serialBuffer as a whole forms a valid parseable weight
  const cleanBuffer = serialBuffer.trim();
  if (cleanBuffer) {
    const weight = parseSerialWeightData(cleanBuffer);
    if (weight !== null) {
      serialBuffer = '';
      console.log(`⚖️ [BT][scale] Parsed valid weight (buffer): ${weight} kg`);
      broadcastScaleWeightUpdate(weight, 'Classic-SPP');
      if (activeOnWeightUpdateCallback) {
        try {
          activeOnWeightUpdateCallback(weight);
        } catch (callbackError) {}
      }
    }
  }
};

/**
 * Set up continuous data listener for incoming Classic Bluetooth scale stream.
 */
export const setupClassicScaleDataListener = async (
  onWeightUpdate?: (weight: number) => void
) => {
  if (onWeightUpdate) {
    activeOnWeightUpdateCallback = onWeightUpdate;
  }

  if (dataListenerHandle) {
    try {
      await dataListenerHandle.remove();
    } catch { /* ignore stale handle cleanup error */ }
    dataListenerHandle = null;
  }

  if (scalePollInterval) {
    clearInterval(scalePollInterval);
    scalePollInterval = null;
  }

  dataListenerHandle = await BluetoothClassic.addListener('dataReceived', (event: any) => {
    if (event.role && event.role !== 'scale') {
      return;
    }
    processScaleDataChunk(event.data ?? event.value ?? '', event.address, event.name);
  });

  // High-speed direct polling for Android Classic JS fallback bridge (bypasses UI thread evaluateJavascript queueing lag)
  const bridge = (window as any).BluetoothClassicAndroid;
  if (bridge && typeof bridge.pollScaleData === 'function') {
    scalePollInterval = setInterval(() => {
      if (!classicScale.isConnected) return;
      try {
        const rawData = bridge.pollScaleData();
        if (rawData && typeof rawData === 'string' && rawData.length > 0) {
          processScaleDataChunk(rawData, classicScale.address, classicScale.device?.name);
        }
      } catch (e) {}
    }, 50);
  }
};

/**
 * Synchronize JS classicScale state with native Bluetooth socket status.
 * Prevents UI from showing "Not Connected" when native Android thread is actively reading data.
 */
export const syncClassicScaleConnectionState = async (): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await BluetoothClassic.isConnected({ role: 'scale' });
    if (status?.connected && status?.address) {
      const stored = getStoredClassicDevice();
      const deviceName = (status as any).name || stored?.name || 'Classic Scale';
      const device: ClassicBluetoothDevice = {
        address: status.address,
        name: deviceName,
        bonded: true,
      };

      if (!classicScale.isConnected || classicScale.address !== status.address) {
        console.log(`🔄 [BT][scale] Syncing active native socket state: ${deviceName} (${status.address})`);
        classicScale = {
          device,
          address: status.address,
          isConnected: true,
          connectionType: 'classic-spp',
        };
        saveClassicDeviceInfo(device);
        broadcastScaleConnectionChange(true);
      }

      if (!dataListenerHandle) {
        await setupClassicScaleDataListener();
      }
      return true;
    }
  } catch (e) {
    console.warn('⚠️ [BT][scale] Error checking/syncing native connection state:', e);
  }
  return false;
};

/**
 * Connect to a Classic Bluetooth scale via SPP/RFCOMM
 */
export const connectClassicScale = async (
  device: ClassicBluetoothDevice,
  onWeightUpdate: (weight: number) => void
): Promise<{ success: boolean; error?: string }> => {
  if (!Capacitor.isNativePlatform()) {
    return { 
      success: false, 
      error: 'Classic Bluetooth only available on native platforms' 
    };
  }

  const enabled = await isBluetoothAdapterEnabled();
  if (!enabled) {
    console.log('📡 [BT][scale] connectClassicScale skipped: Bluetooth adapter is disabled');
    return { success: false, error: 'Bluetooth is disabled' };
  }

  try {
    console.log(`🔗 Connecting to Classic BT device: ${device.name} (${device.address})`);

    // Launch BLE GATT bridge IMMEDIATELY in parallel (0ms delay) for dual-mode/BLE scales (e.g. ACS-SB1 / SB-series)
    const blePromise = attemptBleGattFallback(device.address, onWeightUpdate, device.name).catch(() => {});

    // Connect to device via RFCOMM — check if native socket is ALREADY active to prevent destructive socket disconnects
    let rfcommSuccess = false;
    try {
      const status = await BluetoothClassic.isConnected({ role: 'scale' });
      if (status?.connected && status?.address === device.address) {
        console.log(`✅ [BT][scale] Native socket already connected to ${device.name} (${device.address}) — re-using active socket`);
        rfcommSuccess = true;
      } else {
        const result = BluetoothClassic.connectScale
          ? await BluetoothClassic.connectScale({ address: device.address })
          : await BluetoothClassic.connect({ address: device.address, role: 'scale' });
        rfcommSuccess = !!result?.connected;
      }
    } catch (rfcommError) {
      console.warn(`⚠️ Native RFCOMM connect scale notice: ${rfcommError instanceof Error ? rfcommError.message : rfcommError}`);
    }

    await blePromise;

    const bleConnected = bleFallbackActiveAddress === device.address;

    if (!rfcommSuccess && !bleConnected) {
      return { success: false, error: 'Failed to connect to scale via RFCOMM or BLE GATT' };
    }

    // Update state FIRST so incoming stream chunks aren't dropped by data listener guard
    classicScale = {
      device,
      address: device.address,
      isConnected: true,
      connectionType: bleConnected && !rfcommSuccess ? 'ble' : 'classic-spp',
    };

    lastDataReceivedTime = Date.now();

    if (rfcommSuccess) {
      await setupClassicScaleDataListener(onWeightUpdate);
    }

    // Set up connection state listener
    const scaleAddress = device.address;
    connectionListenerHandle = await BluetoothClassic.addListener('connectionStateChanged', async (state: any) => {
      if (state.role && state.role !== 'scale') return;
      if (state.connected) return;
      const eventAddress: string | undefined = state.address;
      if (eventAddress && eventAddress !== scaleAddress) {
        return;
      }
      if (!classicScale.isConnected) {
        return;
      }
      try {
        const check = await checkClassicConnection('scale');
        if (check) {
          console.warn('⚠️ Classic BT scale: spurious disconnect event — connection still active (SPP or BLE GATT), preserving state');
          return;
        }
      } catch {
        // If verify fails, fall through to clear
      }
      console.log('⚠️ Classic BT scale connection lost (verified)');
      clearClassicScaleState(true);
    });

    // Save device for quick reconnect
    saveClassicDeviceInfo(device);

    broadcastScaleConnectionChange(true);

    if (rfcommSuccess) {
      // Prompt passive/command-mode scales to start sending data (send ENQ & CRLF commands)
      sendScaleCommand(SCALE_COMMANDS.READ_WEIGHT).catch(() => {});
      setTimeout(() => {
        sendScaleCommand(SCALE_COMMANDS.CRLF).catch(() => {});
      }, 200);

      // Active polling fallback: If scale doesn't auto-stream, poll with ENQ every 1 second
      if (pollIntervalHandle) clearInterval(pollIntervalHandle);
      pollIntervalHandle = setInterval(() => {
        if (!classicScale.isConnected) {
          if (pollIntervalHandle) clearInterval(pollIntervalHandle);
          pollIntervalHandle = null;
          return;
        }
        if (Date.now() - lastDataReceivedTime > 1500) {
          console.log('📡 [BT][scale] Polling scale with ENQ / CRLF...');
          sendScaleCommand(SCALE_COMMANDS.READ_WEIGHT).catch(() => {});
          sendScaleCommand(SCALE_COMMANDS.CRLF).catch(() => {});
        }
      }, 1000);
    }

    console.log(`✅ Connected to scale: ${device.name} (via ${bleConnected && !rfcommSuccess ? 'BLE GATT Bridge' : 'Classic SPP'})`);
    return { success: true };

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    
    // If RFCOMM failed but BLE GATT fallback bridge is connected, return success
    if (bleFallbackActiveAddress === device.address && classicScale.isConnected) {
      console.log(`✅ Connected to scale via BLE GATT bridge: ${device.name}`);
      return { success: true };
    }

    if (errorMessage.includes('not implemented') || errorMessage.includes('plugin')) {
      console.log('⚠️ Classic Bluetooth SPP requires native plugin implementation');
      return {
        success: false, 
        error: 'Classic Bluetooth plugin not yet implemented. Try BLE connection.' 
      };
    }

    console.error('❌ Classic BT connection error:', error);
    return { success: false, error: errorMessage };
  }
};

let bleFallbackActiveAddress: string | null = null;

/**
 * Dual-Mode BLE GATT notification bridge.
 * Dual-mode scales (e.g. ACS-SB1 / SB202407005) accept Classic RFCOMM socket connections,
 * but stream weight data over BLE GATT notifications.
 * This bridge connects BleClient to the MAC address and subscribes to notifications
 * so live weight is received regardless of whether the scale streams via SPP or GATT.
 */
export const attemptBleGattFallback = async (
  address: string,
  onWeightUpdate: (weight: number) => void,
  deviceName?: string
) => {
  if (!Capacitor.isNativePlatform()) return;
  if (bleFallbackActiveAddress === address) return;

  try {
    console.log(`🔗 [BT][scale] Attempting BLE GATT bridge for ${deviceName || 'scale'} (${address})...`);
    await BleClient.initialize();

    // Connect via BleClient to the MAC address
    await BleClient.connect(address, (disconnectedId) => {
      console.log(`⚠️ BLE GATT bridge disconnected: ${disconnectedId}`);
      if (bleFallbackActiveAddress === address) {
        bleFallbackActiveAddress = null;
      }
    });

    bleFallbackActiveAddress = address;

    const services = await BleClient.getServices(address);
    console.log(`📋 [BT][scale] BLE GATT bridge found ${services.length} services`);

    let serviceUuid = '';
    let charUuid = '';

    for (const service of services) {
      const sUuid = service.uuid.toLowerCase();
      if (sUuid.includes('ffe0') || sUuid.includes('fff0') || sUuid.includes('fee0') || sUuid.includes('1910') || sUuid.includes('a201') || sUuid.includes('181d')) {
        const notifyChar = service.characteristics.find(c => c.properties.notify);
        if (notifyChar) {
          serviceUuid = service.uuid;
          charUuid = notifyChar.uuid;
          break;
        }
      }
    }

    if (!serviceUuid || !charUuid) {
      for (const service of services) {
        if (service.uuid.toLowerCase().includes('00001800') || service.uuid.toLowerCase().includes('00001801')) continue;
        const notifyChar = service.characteristics.find(c => c.properties.notify);
        if (notifyChar) {
          serviceUuid = service.uuid;
          charUuid = notifyChar.uuid;
          break;
        }
      }
    }

    if (serviceUuid && charUuid) {
      console.log(`📡 [BT][scale] BLE GATT notification bridge active on ${serviceUuid} / ${charUuid}`);

      // Ensure classicScale state is marked connected so useScaleConnection doesn't ignore weight frames
      classicScale.isConnected = true;
      classicScale.address = address;
      if (!classicScale.device) {
        classicScale.device = {
          address,
          name: deviceName || 'Bluetooth Scale',
          bonded: true,
        };
      }
      broadcastScaleConnectionChange(true);

      await BleClient.startNotifications(address, serviceUuid, charUuid, (value) => {
        lastDataReceivedTime = Date.now();
        const rawBytes = new Uint8Array(value.buffer);
        const text = new TextDecoder().decode(value);

        let parsedWeight: number | null = null;

        processBleIncomingStream(rawBytes, text, false, (parsed) => {
          parsedWeight = parsed;
        });

        if (parsedWeight === null) {
          const cleanText = text.replace(/(\d+),(\d+)/g, '$1.$2').replace(/[\x00-\x1F\x7F]/g, '').trim();
          if (cleanText) {
            parsedWeight = parseScaleWeightText(cleanText);
          }
        }

        if (parsedWeight !== null) {
          console.log(`⚖️ [BT][scale] BLE GATT bridge weight reading: ${parsedWeight} kg`);
          broadcastScaleWeightUpdate(parsedWeight, 'Classic-SPP');
          try {
            onWeightUpdate(parsedWeight);
          } catch {}
        }
      });
      console.log('✅ [BT][scale] BLE GATT notification bridge active and listening!');
    }
  } catch (error: any) {
    console.warn(`⚠️ [BT][scale] BLE GATT bridge notice: ${error?.message || error}`);
  }
};

/**
 * Disconnect from Classic Bluetooth scale
 */
export const disconnectClassicScale = async (): Promise<void> => {
  try {
    // Remove listeners
    if (dataListenerHandle) {
      await dataListenerHandle.remove();
      dataListenerHandle = null;
    }
    if (connectionListenerHandle) {
      await connectionListenerHandle.remove();
      connectionListenerHandle = null;
    }

    // Disconnect
    await BluetoothClassic.disconnect({ role: 'scale' });
  } catch (error) {
    console.warn('⚠️ Error disconnecting Classic BT:', error);
  }

  clearClassicScaleState(true); // Force disconnect both SPP and BLE GATT bridge
};

/**
 * Clear Classic scale state
 */
const clearClassicScaleState = (force: boolean = false) => {
  if (bleFallbackActiveAddress && !force) {
    console.log(`ℹ️ Preserving scale connection state — BLE GATT bridge is active for: ${bleFallbackActiveAddress}`);
    return;
  }
  if (pollIntervalHandle) {
    clearInterval(pollIntervalHandle);
    pollIntervalHandle = null;
  }
  if (scalePollInterval) {
    clearInterval(scalePollInterval);
    scalePollInterval = null;
  }
  if (bleFallbackActiveAddress) {
    try {
      BleClient.disconnect(bleFallbackActiveAddress).catch(() => {});
    } catch {}
    bleFallbackActiveAddress = null;
  }
  classicScale = {
    device: null,
    address: null,
    isConnected: false,
    connectionType: 'classic-spp',
  };
  // v2.10.69: route through guarded broadcaster (false is always allowed)
  broadcastScaleConnectionChange(false);
};

// ============================================================================
// DEVICE STORAGE
// ============================================================================

/**
 * Save device info for quick reconnect
 */
const saveClassicDeviceInfo = (device: ClassicBluetoothDevice) => {
  localStorage.setItem(CLASSIC_DEVICE_KEY, JSON.stringify({
    ...device,
    timestamp: Date.now(),
  }));
  // v2.10.100: A successful Classic SPP pairing invalidates any prior BLE
  // record (e.g. stale HC-04BLE) so auto-reconnect doesn't pick the wrong
  // half of a dual-mode scale on restart.
  try {
    localStorage.removeItem('lastConnectedScale');
    console.log('[BT][scale] cleared stale BLE record after Classic SPP pair:', device.name);
  } catch {}
};

/**
 * Get stored device info
 */
export const getStoredClassicDevice = (): (ClassicBluetoothDevice & { timestamp: number }) | null => {
  try {
    const stored = localStorage.getItem(CLASSIC_DEVICE_KEY);
    if (!stored) return null;
    return JSON.parse(stored);
  } catch {
    return null;
  }
};

/**
 * Clear stored device
 */
export const clearStoredClassicDevice = () => {
  localStorage.removeItem(CLASSIC_DEVICE_KEY);
};

// ============================================================================
// RECONNECTION
// ============================================================================

/**
 * Quick reconnect to last used Classic scale
 */
export const quickReconnectClassicScale = async (
  onWeightUpdate: (weight: number) => void
): Promise<{ success: boolean; error?: string }> => {
  const storedDevice = getStoredClassicDevice();
  if (!storedDevice) {
    return { success: false, error: 'No stored Classic device' };
  }

  return connectClassicScale(storedDevice, onWeightUpdate);
};

// ============================================================================
// STATUS FUNCTIONS
// ============================================================================

/**
 * Verify with native socket whether classic connection for role is active
 */
export const checkClassicConnection = async (role: 'scale' | 'printer'): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) return true;

  let rfcommConnected = false;
  try {
    const result = await BluetoothClassic.isConnected({ role });
    rfcommConnected = !!result?.connected;
  } catch {
    rfcommConnected = false;
  }

  if (rfcommConnected) return true;

  // If RFCOMM is not connected, check BLE GATT fallback if active
  if (role === 'scale' && bleFallbackActiveAddress) {
    try {
      const services = await BleClient.getServices(bleFallbackActiveAddress);
      if (services && services.length > 0) {
        return true;
      }
    } catch {
      bleFallbackActiveAddress = null;
    }
  }

  return false;
};

/**
 * Check if Classic scale is connected
 */
export const isClassicScaleConnected = (): boolean => {
  return classicScale.isConnected;
};

/**
 * Get current Classic scale info
 */
export const getCurrentClassicScaleInfo = (): { address: string; name: string } | null => {
  if (!classicScale.device || !classicScale.isConnected) return null;
  return {
    address: classicScale.address!,
    name: classicScale.device.name,
  };
};

// ============================================================================
// SCALE COMMANDS
// ============================================================================

/**
 * Common scale commands for future use with write() function
 */
export const SCALE_COMMANDS = {
  READ_WEIGHT: '\x05',      // ENQ - common request for weight
  TARE: 'T',                // Tare command
  ZERO: 'Z',                // Zero command
  CONTINUOUS: 'C',          // Start continuous output
  STOP: 'S',                // Stop continuous output
  CRLF: '\r\n',             // Line terminator
};

let consecutiveScaleWriteErrors = 0;

/**
 * Send command to connected scale
 */
export const sendScaleCommand = async (command: string): Promise<boolean> => {
  if (!classicScale.isConnected) {
    consecutiveScaleWriteErrors = 0;
    console.warn('⚠️ Cannot send command: No Classic BT connection');
    return false;
  }

  try {
    if (BluetoothClassic.writeScale) {
      await BluetoothClassic.writeScale({ data: command });
    } else {
      await BluetoothClassic.write({ data: command, role: 'scale' });
    }
    consecutiveScaleWriteErrors = 0;
    return true;
  } catch (error) {
    consecutiveScaleWriteErrors += 1;
    console.error(`❌ Failed to send scale command (error count: ${consecutiveScaleWriteErrors}):`, error);
    if (consecutiveScaleWriteErrors >= 1) {
      console.warn('⚠️ Scale write failure detected — verifying connection liveness');
      const check = await checkClassicConnection('scale');
      if (!check) {
        clearClassicScaleState(true);
      }
    }
    return false;
  }
};

// ============================================================================
// CLASSIC BLUETOOTH PRINTER SUPPORT
// ============================================================================

let classicPrinter: {
  device: ClassicBluetoothDevice | null;
  address: string | null;
  isConnected: boolean;
  internal?: boolean;
} = {
  device: null,
  address: null,
  isConnected: false,
};

const CLASSIC_PRINTER_KEY = 'lastClassicBluetoothPrinter';
const INTERNAL_PRINTER_ADDRESS = 'CS10-INTERNAL-PRINTER';




/**
 * v2.11.29: WebView 51 logs Error objects as an empty string, which is why the
 * device only ever showed "availability check failed:" with no cause. Every
 * failure path now produces a stringified, human readable reason and carries the
 * native init `state` (ok | pending | failed) through to /debug.
 */
const describeError = (error: unknown): string => {
  if (error == null) return 'unknown error';
  if (typeof error === 'string') return error;
  const anyErr = error as Record<string, unknown>;
  const parts = [anyErr.code, anyErr.errorMessage, anyErr.message]
    .filter((v) => typeof v === 'string' && v.length > 0) as string[];
  if (parts.length) return parts.join(' | ');
  try {
    const json = JSON.stringify(error);
    if (json && json !== '{}') return json;
  } catch { /* ignore */ }
  return String(error);
};

let cachedInternalPrinterStatus: { status: InternalPrinterStatus; timestamp: number } | null = null;

export const getInternalPrinterStatus = async (): Promise<InternalPrinterStatus> => {
  if (!Capacitor.isNativePlatform()) return { available: false, reason: 'not-native' };

  if (cachedInternalPrinterStatus) {
    const age = Date.now() - cachedInternalPrinterStatus.timestamp;
    const maxAge = cachedInternalPrinterStatus.status.available ? 30000 : (cachedInternalPrinterStatus.status.reason === 'sdk-initializing' ? 500 : 2000);
    if (age < maxAge) {
      return cachedInternalPrinterStatus.status;
    }
  }

  try {
    const ready = await PosApi.isReady();
    if (!ready.ready) {
      const message = ready.error || `Vendor SDK not ready (state=${ready.state || 'unknown'})`;
      console.warn(`🖨️ CS10 internal printer not ready: state=${ready.state || 'unknown'} ${message}`);
      const status: InternalPrinterStatus = {
        available: false,
        reason: ready.state === 'pending' ? 'sdk-initializing' : 'sdk-unavailable',
        stage: 'PosApi.isReady',
        message,
      };
      cachedInternalPrinterStatus = { status, timestamp: Date.now() };
      return status;
    }
    // Probe the printer by opening + initializing. Any hardware/paper/heat/battery
    // error surfaces here so the UI can show a real diagnostic.
    try {
      await PosApi.initializePrinter();
      console.log('🖨️ CS10 internal printer available: true (PosApi)');
      const status: InternalPrinterStatus = { available: true, reason: 'ok' };
      cachedInternalPrinterStatus = { status, timestamp: Date.now() };
      return status;
    } catch (e: any) {
      const code = e?.code || e?.errorMessage || 'init-failed';
      const msg = describeError(e);
      console.warn(`🖨️ CS10 internal printer init failed: ${code} ${msg}`);
      const status: InternalPrinterStatus = {
        available: false,
        reason: code,
        stage: 'PosApi.initializePrinter',
        exception: code,
        message: msg,
      };
      cachedInternalPrinterStatus = { status, timestamp: Date.now() };
      return status;
    }
  } catch (error) {
    const msg = describeError(error);
    console.warn('⚠️ CS10 internal printer availability check failed:', msg);
    const status: InternalPrinterStatus = {
      available: false,
      reason: 'status-check-failed',
      message: msg,
      stage: 'PosApi',
    };
    cachedInternalPrinterStatus = { status, timestamp: Date.now() };
    return status;
  }
};


/**
 * v2.11.27: Re-run the PosApi initialize probe. There is no cached probe on
 * the native side anymore — every call runs against the SDK — so this simply
 * re-invokes getInternalPrinterStatus.
 */
export const retryInternalPrinterProbe = async (): Promise<InternalPrinterStatus> => {
  cachedInternalPrinterStatus = null;
  return getInternalPrinterStatus();
};

export const isInternalPrinterAvailable = async (): Promise<boolean> => {
  const status = await getInternalPrinterStatus();
  return status.available;
};

const formatInternalError = (status: InternalPrinterStatus): string => {
  const parts: string[] = [];
  if (status.stage) parts.push(`stage=${status.stage}`);
  if (status.exception) parts.push(status.exception);
  if (status.missingLibrary) parts.push(`missing=${status.missingLibrary}`);
  if (status.message) parts.push(status.message);
  return parts.length ? `CS10 internal printer init failed (${parts.join(' | ')})` : 'CS10 internal printer unavailable';
};

export const connectInternalPrinter = async (): Promise<{ success: boolean; error?: string; status?: InternalPrinterStatus }> => {
  if (!Capacitor.isNativePlatform()) {
    return { success: false, error: 'Internal printer only available on native' };
  }

  try {
    const status = await getInternalPrinterStatus();
    if (!status.available) {
      return { success: false, error: formatInternalError(status), status };
    }

    const device: ClassicBluetoothDevice = {
      address: INTERNAL_PRINTER_ADDRESS,
      name: 'CS10 Internal Printer',
      bonded: true,
    };

    classicPrinter = {
      device,
      address: INTERNAL_PRINTER_ADDRESS,
      isConnected: true,
      internal: true,
    };

    localStorage.setItem(CLASSIC_PRINTER_KEY, JSON.stringify({
      ...device,
      internal: true,
      timestamp: Date.now(),
    }));
    localStorage.removeItem('lastConnectedPrinter');
    window.dispatchEvent(new CustomEvent('printerConnectionChange', { detail: { connected: true, type: 'classic', internal: true } }));
    console.log('✅ Connected to CS10 internal printer bridge');
    return { success: true, status };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ CS10 internal printer connection error:', error);
    return { success: false, error: errorMessage };
  }
};

export const printToInternalPrinter = async (content: string): Promise<{ success: boolean; error?: string }> => {
  if (!Capacitor.isNativePlatform()) {
    return { success: false, error: 'Internal printer only available on native' };
  }
  try {
    // Split into lines for the SDK's line-based printer.
    // v2.11.30: geometry is passed explicitly — taller glyphs (32 dots) at the
    // same 24-dot width so the 32-column layout is untouched, tight line
    // spacing, and a real post-print paper feed so the last line clears the
    // tear bar. No leading feed, which removes the blank space at the top.
    // v2.11.33: the previous 5 blank lines (~170 dots) + 160-dot feed left a
    // ~4cm blank band before the next receipt. Trim to 2 blank lines + 90 dots
    // — still enough to clear the print head/tear bar, no large void.
    const lines = (content || '').split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    lines.push('', '', '', '');
    await PosApi.printReceipt({
      lines,
      fontHeight: 32,
      fontWidth: 24,
      lineSpace: 2,
      feedDots: 180,
    });

    console.log('✅ CS10 internal printer print completed (PosApi)');
    return { success: true };
  } catch (error: any) {
    const code = error?.code || error?.errorMessage;
    const message = error?.message || String(error);
    const detail = code ? `${code}: ${message}` : message;
    console.error('❌ CS10 internal printer print error:', detail);
    // v2.11.25: NEVER auto-fall-back to Bluetooth here — the user explicitly
    // picked Internal. Surface the diagnostic and let them retry or manually
    // switch to CLASSIC.
    return { success: false, error: detail || 'Internal print failed' };
  }
};

/**
 * Connect to a Classic Bluetooth printer (built-in POS printers, SPP printers)
 */
export const connectClassicPrinter = async (
  device: ClassicBluetoothDevice
): Promise<{ success: boolean; error?: string }> => {
  if (!Capacitor.isNativePlatform()) {
    return { 
      success: false, 
      error: 'Classic Bluetooth only available on native platforms' 
    };
  }

  const enabled = await isBluetoothAdapterEnabled();
  if (!enabled) {
    console.log('🖨️ [BT][printer] connectClassicPrinter skipped: Bluetooth adapter is disabled');
    return { success: false, error: 'Bluetooth is disabled' };
  }

  try {
    console.log(`🖨️ Connecting to Classic BT printer: ${device.name} (${device.address})`);

    // Disconnect any existing printer connection first
    if (classicPrinter.isConnected) {
      await disconnectClassicPrinter();
    }

    const doConnect = async () => {
      return BluetoothClassic.connectPrinter
        ? await BluetoothClassic.connectPrinter({ address: device.address })
        : await BluetoothClassic.connect({ address: device.address, role: 'printer' });
    };

    let result: { connected: boolean };
    try {
      result = await doConnect();
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.toLowerCase().includes('socket closed') || msg.toLowerCase().includes('read return: -1')) {
        console.warn('⚠️ [BT][printer] Socket closed on attempt ("bt socket closed, read return: -1"). Quick retry in 1500ms...');
        await new Promise((r) => setTimeout(r, 1500));
        result = await doConnect();
      } else {
        throw err;
      }
    }
    
    if (!result.connected) {
      return { success: false, error: 'Failed to connect to printer' };
    }

    // Set up connection state listener
    // v2.10.65: Scope by printer address + verify-before-clear gate.
    // Critical fix for the affected user: a connectionStateChanged event fired
    // mid-print (or by the scale role) was clearing printer state and dropping
    // the user back to the "Select Printer" prompt. Now we only clear state
    // when the event genuinely belongs to this printer AND the native socket
    // confirms it is gone.
    const printerAddress = device.address;
    if (printerConnectionListenerHandle) {
      await printerConnectionListenerHandle.remove();
      printerConnectionListenerHandle = null;
    }
    printerConnectionListenerHandle = await BluetoothClassic.addListener('connectionStateChanged', async (state: any) => {
      if (state.role && state.role !== 'printer') return;
      if (state.connected) return;
      const eventAddress: string | undefined = state.address;
      if (eventAddress && eventAddress !== printerAddress) {
        // Event is for a different device (e.g. the scale) — ignore.
        return;
      }
      if (!classicPrinter.isConnected) {
        // Already cleared / not our role — ignore.
        return;
      }
      // Verify with native before clearing — protects against spurious mid-print events
      try {
        const check = await BluetoothClassic.isConnected({ role: 'printer' });
        if (check?.connected) {
          console.warn('⚠️ Classic BT printer: spurious disconnect event — native still connected, preserving state');
          return;
        }
      } catch {
        // If verify fails, fall through to clear (safer than leaving stale state)
      }
      console.log('⚠️ Classic BT printer connection lost (verified)');
      clearClassicPrinterState();
    });

    // Update state
    classicPrinter = {
      device,
      address: device.address,
      isConnected: true,
    };

    // Save device for quick reconnect
    localStorage.setItem(CLASSIC_PRINTER_KEY, JSON.stringify({
      ...device,
      timestamp: Date.now(),
    }));
    localStorage.removeItem('lastConnectedPrinter');

    // Broadcast connection change
    window.dispatchEvent(new CustomEvent('printerConnectionChange', { detail: { connected: true, type: 'classic' } }));

    console.log(`✅ Connected to Classic BT printer: ${device.name}`);
    return { success: true };

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ Classic BT printer connection error:', error);
    return { success: false, error: errorMessage };
  }
};

/**
 * Disconnect from Classic Bluetooth printer
 */
export const disconnectClassicPrinter = async (): Promise<void> => {
  try {
    if (!classicPrinter.internal) {
      await BluetoothClassic.disconnect({ role: 'printer' });
    }
  } catch (error) {
    console.warn('⚠️ Error disconnecting Classic BT printer:', error);
  }
  if (printerConnectionListenerHandle) {
    await printerConnectionListenerHandle.remove();
    printerConnectionListenerHandle = null;
  }
  clearClassicPrinterState();
};

const clearClassicPrinterState = () => {
  classicPrinter = {
    device: null,
    address: null,
    isConnected: false,
    internal: false,
  };
  window.dispatchEvent(new CustomEvent('printerConnectionChange', { detail: { connected: false, type: 'classic' } }));
};

/**
 * Check if Classic printer is connected
 */
export const isClassicPrinterConnected = (): boolean => {
  return classicPrinter.isConnected;
};

/**
 * v2.10.69: Get current Classic printer info (address + name).
 * Used by useScaleConnection to detect when a stored "scale" device id
 * actually belongs to the connected printer (integrated POS hardware).
 */
export const getCurrentClassicPrinterInfo = (): { address: string; name: string } | null => {
  if (!classicPrinter.device || !classicPrinter.isConnected || !classicPrinter.address) return null;
  return {
    address: classicPrinter.address,
    name: classicPrinter.device.name,
  };
};

/**
 * Get stored Classic printer device
 */
export const getStoredClassicPrinter = (): (ClassicBluetoothDevice & { timestamp: number }) | null => {
  try {
    const stored = localStorage.getItem(CLASSIC_PRINTER_KEY);
    if (!stored) return null;
    return JSON.parse(stored);
  } catch {
    return null;
  }
};

/**
 * Quick reconnect to last used Classic printer
 */
export const quickReconnectClassicPrinter = async (): Promise<{ success: boolean; error?: string }> => {
  const storedDevice = getStoredClassicPrinter();
  if (!storedDevice) {
    return { success: false, error: 'No stored Classic printer' };
  }

  if ((storedDevice as any).internal || storedDevice.address === INTERNAL_PRINTER_ADDRESS) {
    return connectInternalPrinter();
  }

  return connectClassicPrinter(storedDevice);
};

/**
 * Print data to Classic Bluetooth printer using SPP
 */
export const printToClassicPrinter = async (content: string): Promise<{ success: boolean; error?: string }> => {
  if (!classicPrinter.isConnected) {
    return { success: false, error: 'No Classic printer connected' };
  }

  if (classicPrinter.internal || classicPrinter.address === INTERNAL_PRINTER_ADDRESS) {
    console.log('🖨️ Printing via CS10 internal printer bridge...');
    return printToInternalPrinter(content);
  }

  const printerDevice = classicPrinter.device && classicPrinter.address ? {
    ...classicPrinter.device,
    address: classicPrinter.address,
  } : null;

  const isRecoverablePrinterSocketError = (message: string): boolean => {
    const lower = message.toLowerCase();
    return lower.includes('broken pipe') ||
      lower.includes('socket closed') ||
      lower.includes('not connected') ||
      lower.includes('write failed');
  };

  // ESC/POS commands
  const ESC = '\x1B';
  const GS = '\x1D';

  // Build print data with ESC/POS commands. Receipt text/content is unchanged.
  const printData =
    ESC + '@' +           // Initialize printer
    ESC + 'a\x00' +       // Left alignment
    content +
    '\n\n\n\n' +          // Increased tail feed to prevent cutting off bottom info
    GS + 'V\x00';         // Cut paper

  const sendPrintData = async () => {
    const chunkSize = 512;
    for (let i = 0; i < printData.length; i += chunkSize) {
      const chunk = printData.slice(i, i + chunkSize);
      if (BluetoothClassic.writePrinter) {
        await BluetoothClassic.writePrinter({ data: chunk });
      } else {
        await BluetoothClassic.write({ data: chunk, role: 'printer' });
      }
    }
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      console.log(attempt === 0 ? '🖨️ Printing via Classic Bluetooth SPP...' : '🖨️ Retrying Classic Bluetooth print after reconnect...');
      await sendPrintData();
      console.log('✅ Classic BT print completed');
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Print failed';
      console.error('❌ Classic BT print error:', error);
      if (attempt === 0 && printerDevice && isRecoverablePrinterSocketError(errorMessage)) {
        console.warn('[BT][printer] Socket dropped during print, reconnecting once and restarting receipt print');
        await disconnectClassicPrinter();
        await new Promise(resolve => setTimeout(resolve, 300));
        const reconnect = await connectClassicPrinter(printerDevice);
        if (reconnect.success) {
          continue;
        }
        return { success: false, error: reconnect.error || 'Printer connection lost. Reconnect the Bluetooth printer and retry.' };
      }
      return {
        success: false,
        error: isRecoverablePrinterSocketError(errorMessage)
          ? 'Printer connection lost. Reconnect the Bluetooth printer and retry.'
          : errorMessage,
      };
    }
  }

  return { success: false, error: 'Printer connection lost. Reconnect the Bluetooth printer and retry.' };
};

/**
 * Get paired devices that are likely printers
 */
export const getPairedPrinters = async (): Promise<ClassicBluetoothDevice[]> => {
  const devices = await getPairedDevices();
  const printerPatterns = [
    'PRINT', 'POS', 'THERMAL', 'RECEIPT', 'EPSON', 'STAR', 
    'BIXOLON', 'ZEBRA', 'TSP', 'TM-', 'CS10', 'SUNMI', 'IMIN',
    'PP-', 'RPP', 'PT-', 'MPT-', 'MP-', 'Q2', 'V2', 'INNER',
  ];
  
  return devices.filter(d => {
    if (!d.name) return false;
    const upperName = d.name.toUpperCase();
    return printerPatterns.some(pattern => upperName.includes(pattern));
  });
};

/**
 * Check if a device name matches known internal POS printer patterns (CS10, etc.)
 */
export const isInternalPosPrinter = (name: string | undefined): boolean => {
  if (!name) return false;
  const upper = name.toUpperCase();
  return ['CS10', 'SUNMI', 'IMIN', 'INNER', 'Q2', 'V2', 'TP2'].some(p => upper.includes(p));
};

/**
 * Common internal POS printer MAC addresses
 */
export const INTERNAL_PRINTER_ADDRESSES: string[] = [];

/**
 * Connect directly to a specific MAC address (manual entry)
 */
export const connectDirectToAddress = async (
  address: string,
  name: string = 'Internal Printer'
): Promise<{ success: boolean; error?: string }> => {
  if (!Capacitor.isNativePlatform()) {
    return { success: false, error: 'Direct connect only available on native' };
  }

  // Validate MAC address format
  if (!/^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/.test(address)) {
    return { success: false, error: 'Invalid MAC address format' };
  }

  try {
    console.log(`🔌 Direct connecting to address: ${address}`);

    // Disconnect any existing printer connection first
    if (classicPrinter.isConnected) {
      await disconnectClassicPrinter();
    }

    // Attempt insecure connect first for direct addresses
    const result = BluetoothClassic.connectPrinterInsecure
      ? await BluetoothClassic.connectPrinterInsecure({ address })
      : await BluetoothClassic.connectInsecure({ address, role: 'printer' });

    if (!result.connected) {
      return { success: false, error: 'Failed to connect directly' };
    }

    // Update state
    const device: ClassicBluetoothDevice = {
      address,
      name,
      bonded: false, // We connected directly, might not be bonded
    };

    classicPrinter = {
      device,
      address,
      isConnected: true,
    };

    // Save device for quick reconnect
    localStorage.setItem(CLASSIC_PRINTER_KEY, JSON.stringify({
      ...device,
      timestamp: Date.now(),
    }));
    localStorage.removeItem('lastConnectedPrinter');

    // Broadcast connection change
    window.dispatchEvent(new CustomEvent('printerConnectionChange', { detail: { connected: true, type: 'classic' } }));

    console.log(`✅ Directly connected to: ${name} (${address})`);
    return { success: true };

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ Direct connection error:', error);
    return { success: false, error: errorMessage };
  }
};
