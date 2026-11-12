/**
 * Bluetooth Connection Manager (v2.10.85)
 *
 * Single source of truth for SCALE and PRINTER connection lifecycle.
 *
 * Wraps existing low-level drivers in `services/bluetooth.ts` and
 * `services/bluetoothClassic.ts` — does NOT replace them. Adds:
 *   - Per-role state machine: idle → connecting → connected
 *                                          ↘ failed → reconnecting → connected
 *     connected → disconnected (auto) → reconnecting → connected | failed
 *   - Per-role mutex (no duplicate / parallel connect attempts)
 *   - Exponential backoff retry (2s, 4s, 8s, 15s, 30s, then steady 30s)
 *   - Health monitor every 15s while connected (paused while document hidden)
 *   - Auto-reconnect on app resume / online / adapter on
 *   - Persistent last-paired memory (localStorage) — survives logout / reload
 *   - All transitions emit `btStatusChange` and forward to console.log("[BT] …")
 *     so the persistent debug console at /debug captures every event.
 *
 * Public API:
 *   bt.ensureConnected(role)
 *   bt.getStatus(role) / bt.getDeviceName(role)
 *   bt.subscribe(cb) / unsubscribe
 *   bt.forget(role)
 *   bt.installAutoReconnect()  ← called once from main.tsx
 */

import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import {
  isBluetoothAdapterEnabled,
  isScaleConnected,
  isPrinterConnected,
  verifyScaleConnection,
  verifyPrinterConnection,
  quickReconnect as quickReconnectBleScale,
  quickReconnectPrinter as quickReconnectBlePrinter,
  getStoredDeviceInfo,
  getStoredPrinterInfo,
  isBleHalfOfDualModeScale,
  clearStoredDevice,
  clearStoredPrinter,
  disconnectBluetoothScale,
  disconnectBluetoothPrinter,
  disconnectClassicScale,
  disconnectClassicPrinter,
  isClassicScaleConnected,
  syncClassicScaleConnectionState,
  quickReconnectClassicScale,
  isClassicPrinterConnected,
  quickReconnectClassicPrinter,
  getStoredClassicDevice,
  getStoredClassicPrinter,
  clearStoredClassicDevice,
  isInternalPosPrinter,
  getPairedPrinters,
} from "./bluetooth";

export type BtRole = "scale" | "printer";
export type BtStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "failed";

interface RoleState {
  status: BtStatus;
  deviceName: string | null;
  lastError: string | null;
  retryAt: number | null; // ms timestamp
  attempt: number;
  forgotten: boolean;
  pausedForGesture: boolean; // v2.10.87: Web BT requires user gesture
  inFlight: Promise<void> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

const initialState = (): RoleState => ({
  status: "idle",
  deviceName: null,
  lastError: null,
  retryAt: null,
  attempt: 0,
  forgotten: false,
  pausedForGesture: false,
  inFlight: null,
  retryTimer: null,
});

const state: Record<BtRole, RoleState> = {
  scale: initialState(),
  printer: initialState(),
};

type Listener = (role: BtRole, snap: BtSnapshot) => void;
const listeners = new Set<Listener>();

export interface BtSnapshot {
  status: BtStatus;
  deviceName: string | null;
  lastError: string | null;
  retryInMs: number | null;
}

const BACKOFF_MS = [2000, 4000, 8000, 15000, 30000];
const HEALTH_INTERVAL_MS = 15000;

function btlog(level: "info" | "warn" | "error", role: BtRole, msg: string, data?: unknown) {
  // Tagged with [BT] so persistentLogger picks it up automatically.
  const line = `[BT][${role}] ${msg}`;
  if (level === "error") console.error(line, data ?? "");
  else if (level === "warn") console.warn(line, data ?? "");
  else console.log(line, data !== undefined ? data : "");
}

function snapshot(role: BtRole): BtSnapshot {
  const s = state[role];
  return {
    status: s.status,
    deviceName: s.deviceName,
    lastError: s.lastError,
    retryInMs: s.retryAt ? Math.max(0, s.retryAt - Date.now()) : null,
  };
}

function emit(role: BtRole) {
  const snap = snapshot(role);
  for (const l of listeners) {
    try {
      l(role, snap);
    } catch (e) {
      btlog("warn", role, "listener threw", e);
    }
  }
  try {
    window.dispatchEvent(
      new CustomEvent("btStatusChange", { detail: { role, ...snap } })
    );
  } catch {
    /* noop */
  }
}

function setStatus(role: BtRole, status: BtStatus, patch: Partial<RoleState> = {}) {
  const s = state[role];
  const prev = s.status;
  Object.assign(s, patch, { status });
  if (prev !== status) {
    btlog("info", role, `status: ${prev} → ${status}${s.deviceName ? ` (${s.deviceName})` : ""}${s.lastError ? ` err=${s.lastError}` : ""}`);
  }
  emit(role);
}

// ─── persistent memory ─────────────────────────────────────────────────────────

interface SavedDevice {
  deviceId: string;
  deviceName: string;
  type: "ble" | "classic";
}

function getSavedDevice(role: BtRole): SavedDevice | null {
  if (role === "scale") {
    const cls = getStoredClassicDevice();
    const ble = getStoredDeviceInfo();
    if (cls && ble) {
      const clsTime = (cls as any).timestamp || 0;
      const bleTime = ble.timestamp || 0;
      if (clsTime > bleTime) {
        return { deviceId: cls.address, deviceName: cls.name, type: "classic" };
      } else {
        return { deviceId: ble.deviceId, deviceName: ble.deviceName, type: ble.connectionType === "classic-spp" ? "classic" : "ble" };
      }
    }
    if (cls) {
      return { deviceId: cls.address, deviceName: cls.name, type: "classic" };
    }
    if (ble) {
      return { deviceId: ble.deviceId, deviceName: ble.deviceName, type: ble.connectionType === "classic-spp" ? "classic" : "ble" };
    }
    return null;
  }

  // printer: Compare timestamps if both exist so the most recent selection (BLE vs Classic) is used
  const cls = getStoredClassicPrinter();
  const ble = getStoredPrinterInfo();
  if (cls && ble) {
    const clsTime = (cls as any).timestamp || 0;
    const bleTime = ble.timestamp || 0;
    if (clsTime > bleTime) {
      return { deviceId: cls.address, deviceName: cls.name, type: "classic" };
    } else {
      return { deviceId: ble.deviceId, deviceName: ble.deviceName, type: "ble" };
    }
  }
  if (cls) return { deviceId: cls.address, deviceName: cls.name, type: "classic" };
  if (ble) return { deviceId: ble.deviceId, deviceName: ble.deviceName, type: "ble" };
  return null;
}


function isLowLevelConnected(role: BtRole): boolean {
  if (role === "scale") {
    const connected = isScaleConnected() || isClassicScaleConnected();
    if (!connected && Capacitor.isNativePlatform()) {
      void syncClassicScaleConnectionState();
      return isScaleConnected() || isClassicScaleConnected();
    }
    return connected;
  }
  return isPrinterConnected() || isClassicPrinterConnected();
}

// ─── cross-role lock & anti-oscillation tracker ──────────────────────────────────

let globalConnectionLock: Promise<void> = Promise.resolve();

function withGlobalLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalConnectionLock;
  let resolveCurrent: () => void;
  globalConnectionLock = new Promise<void>((resolve) => {
    resolveCurrent = resolve;
  });
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      resolveCurrent!();
    }
  });
}

const lastConnectAttemptAt: Record<BtRole, number> = { scale: 0, printer: 0 };
const lastConnectedAt: Record<BtRole, number> = { scale: 0, printer: 0 };
const crossRoleDisconnectCount: Record<BtRole, number> = { scale: 0, printer: 0 };

// ─── connect attempts ──────────────────────────────────────────────────────────

async function tryConnectOnce(role: BtRole, saved: SavedDevice): Promise<{ ok: boolean; requiresGesture?: boolean }> {
  try {
    if (role === "scale") {
      if (saved.type === "classic") {
        const r = await quickReconnectClassicScale(() => {});
        if (!r.success) throw new Error(r.error || "classic scale reconnect failed");
      } else {
        const r = await quickReconnectBleScale(saved.deviceId, () => {}, 1);
        if (!r.success) throw new Error(r.error || "BLE scale reconnect failed");
      }
    } else {
      if (saved.type === "classic") {
        const r = await quickReconnectClassicPrinter();
        if (!r.success) throw new Error(r.error || "classic printer reconnect failed");
      } else {
        const r = await quickReconnectBlePrinter(saved.deviceId, 1);
        if (!r.success) throw new Error(r.error || "BLE printer reconnect failed");
      }
    }
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const name = e instanceof Error ? e.name : "";
    // Web Bluetooth requires a user gesture for requestDevice — looping
    // is pointless and floods the log. Pause until next gesture instead.
    const requiresGesture =
      name === "NotAllowedError" ||
      /user gesture|requestDevice/i.test(msg);
    btlog("warn", role, `connect attempt failed: ${msg}`);
    return { ok: false, requiresGesture };
  }
}

function scheduleRetry(role: BtRole) {
  const s = state[role];
  if (s.forgotten) return;

  // v2.12.108: Capped backoff cooldown (60s) after 5 consecutive failures, then resets attempt count for a fresh cycle.
  if (s.attempt >= 5) {
    const cooldownDelay = 60000; // 60s steady cooldown between auto-retry cycles
    s.retryAt = Date.now() + cooldownDelay;
    setStatus(role, "failed", { retryAt: s.retryAt });
    btlog("warn", role, `max retry attempts (${s.attempt}) reached; entering steady background retry cooldown (${cooldownDelay / 1000}s)`);
    if (s.retryTimer) clearTimeout(s.retryTimer);
    s.retryTimer = setTimeout(() => {
      s.retryTimer = null;
      s.attempt = 0; // reset attempts for fresh cycle
      void ensureConnected(role);
    }, cooldownDelay);
    return;
  }

  const delay = BACKOFF_MS[Math.min(s.attempt, BACKOFF_MS.length - 1)];
  s.retryAt = Date.now() + delay;
  setStatus(role, "reconnecting", {});
  btlog("info", role, `retry in ${delay}ms (attempt ${s.attempt + 1})`);
  if (s.retryTimer) clearTimeout(s.retryTimer);
  s.retryTimer = setTimeout(() => {
    s.retryTimer = null;
    void ensureConnected(role);
  }, delay);
}

async function ensureConnected(role: BtRole, isAuto: boolean = true): Promise<void> {
  const s = state[role];
  if (s.inFlight) return s.inFlight;
  if (s.forgotten) return;
  if (s.pausedForGesture) return; // wait for next user gesture / manual pair
  if (isAuto && s.status === "disconnected") {
    // User explicitly disconnected — do not auto-reconnect in background
    return;
  }

  // v2.12.108: If entering a new explicit ensureConnected cycle from failed state, reset attempt counter
  if (s.status === "failed" || s.attempt >= 5) {
    s.attempt = 0;
  }

  if (Capacitor.isNativePlatform()) {
    const btEnabled = await isBluetoothAdapterEnabled();
    if (!btEnabled) {
      btlog("info", role, "Bluetooth adapter is disabled — aborting ensureConnected");
      if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
      s.attempt = 0;
      s.lastError = "Bluetooth disabled";
      setStatus(role, "failed", { retryAt: null });
      return;
    }
  }

  let saved = getSavedDevice(role);

  // Check if scale and printer share the exact same physical device MAC address
  const otherRole: BtRole = role === "scale" ? "printer" : "scale";
  const otherSaved = getSavedDevice(otherRole);
  if (
    !s.forgotten &&
    s.status !== "disconnected" &&
    saved &&
    otherSaved &&
    saved.deviceId &&
    otherSaved.deviceId &&
    saved.deviceId.toUpperCase() === otherSaved.deviceId.toUpperCase() &&
    saved.deviceId.toUpperCase() !== 'CS10-INTERNAL-PRINTER'
  ) {
    if (isLowLevelConnected(otherRole)) {
      btlog(
        "info",
        role,
        `Scale and printer share device address (${saved.deviceId}). ${otherRole} is active.`
      );
      setStatus(role, "connected", {
        deviceName: saved.deviceName,
        lastError: null,
        retryAt: null,
        attempt: 0,
      });
      return;
    }
  }

  // v2.11.15: Auto-discovery for internal POS printers (CS10 etc)
  if (!saved && role === 'printer' && Capacitor.isNativePlatform()) {
    try {
      const paired = await getPairedPrinters();
      const internal = paired.find(d => isInternalPosPrinter(d.name));
      if (internal) {
        btlog("info", "printer", `auto-discovery: found internal POS printer "${internal.name}" (${internal.address})`);
        saved = { deviceId: internal.address, deviceName: internal.name, type: "classic" };
      }
    } catch (e) {
      btlog("warn", "printer", "auto-discovery failed", e);
    }
  }

  if (!saved) {
    setStatus(role, "idle", { deviceName: null, lastError: null, retryAt: null, attempt: 0 });
    return;
  }

  // Already healthy? Verify native socket state and exit, or proceed to reconnect if stale.
  if (isLowLevelConnected(role)) {
    if (Capacitor.isNativePlatform()) {
      const verifier = role === "scale" ? verifyScaleConnection : verifyPrinterConnection;
      const healthy = await verifier().catch(() => false);
      if (!healthy) {
        btlog("warn", role, "ensureConnected: low-level reported connected but native verifier failed — clearing stale state & reconnecting");
      } else {
        setStatus(role, "connected", { deviceName: saved.deviceName, lastError: null, retryAt: null, attempt: 0 });
        return;
      }
    } else {
      setStatus(role, "connected", { deviceName: saved.deviceName, lastError: null, retryAt: null, attempt: 0 });
      return;
    }
  }

  setStatus(role, s.attempt > 0 ? "reconnecting" : "connecting", {
    deviceName: saved.deviceName,
    retryAt: null,
  });

  lastConnectAttemptAt[role] = Date.now();

  const op = (async () => {
    // Serialize connection attempts using the global lock to prevent radio collision
    const result = await withGlobalLock(() => tryConnectOnce(role, saved));
    if (result.ok) {
      lastConnectedAt[role] = Date.now();
      crossRoleDisconnectCount[role] = 0;
      setStatus(role, "connected", { lastError: null, retryAt: null, attempt: 0 });
    } else if (result.requiresGesture) {
      if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
      s.pausedForGesture = true;
      s.attempt = 0;
      s.lastError = "needs manual reconnect";
      setStatus(role, "failed", { retryAt: null });
      btlog("warn", role, "paused — needs user gesture to reconnect");
    } else {
      s.attempt += 1;
      s.lastError = "connect failed";
      if (s.attempt >= BACKOFF_MS.length) {
        setStatus(role, "failed", {});
      }
      scheduleRetry(role);
    }
  })().finally(() => {
    s.inFlight = null;
  });

  s.inFlight = op;
  return op;
}

// v2.10.87: clear gesture-pause flags when a real user input arrives.
function resumeFromGesture() {
  let resumed = false;
  for (const role of ["scale", "printer"] as const) {
    if (state[role].pausedForGesture) {
      state[role].pausedForGesture = false;
      state[role].attempt = 0;
      resumed = true;
      btlog("info", role, "user gesture detected → resuming auto-reconnect");
      void ensureConnected(role);
    }
  }
  return resumed;
}

// ─── health monitor ────────────────────────────────────────────────────────────

let healthTimer: ReturnType<typeof setInterval> | null = null;

function startHealthMonitor() {
  if (healthTimer) return;
  healthTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return; // pause when backgrounded
    void runHealthCheck();
  }, HEALTH_INTERVAL_MS);
}

async function runHealthCheck() {
  for (const role of ["scale", "printer"] as const) {
    const s = state[role];
    if ((s.status === "failed" || s.status === "disconnected") && s.lastError === "Bluetooth disabled") {
      if (Capacitor.isNativePlatform()) {
        const enabled = await isBluetoothAdapterEnabled();
        if (enabled) {
          btlog("info", role, "Bluetooth adapter re-enabled (detected in health check) → auto-reconnecting");
          s.attempt = 0;
          s.lastError = null;
          s.pausedForGesture = false;
          s.forgotten = false;
          void ensureConnected(role);
          continue;
        }
      }
    }
    if (s.status !== "connected") {
      // v2.12.108: Periodic health recovery for failed/disconnected devices when 30s+ elapsed since last attempt
      const elapsedSinceLastAttempt = Date.now() - lastConnectAttemptAt[role];
      if ((s.status === "failed" || s.status === "disconnected") && elapsedSinceLastAttempt > 30000 && !s.inFlight && !s.pausedForGesture && !s.forgotten) {
        btlog("info", role, `health check: device ${s.status} for ${Math.round(elapsedSinceLastAttempt / 1000)}s → triggering background auto-reconnect`);
        s.attempt = 0;
        s.lastError = null;
        void ensureConnected(role);
      }
      continue;
    }
    try {
      const verifier = role === "scale" ? verifyScaleConnection : verifyPrinterConnection;
      const ok = await verifier();
      if (!ok) {
        btlog("warn", role, "health check failed → triggering reconnect");
        s.attempt = 0;
        s.lastError = "health check failed";
        setStatus(role, "disconnected", {});
        scheduleRetry(role);
      }
    } catch (e) {
      btlog("warn", role, "health check threw", e);
    }
  }
}

// ─── lifecycle integration ─────────────────────────────────────────────────────

let installed = false;

export function installAutoReconnect() {
  if (installed) return;
  installed = true;
  btlog("info", "scale", "BT manager installed");

  // Listen for low-level disconnect broadcasts and trigger reconnect with oscillation protection.
  const handle = (role: BtRole) => async (e: Event) => {
    const detail = (e as CustomEvent<{ connected: boolean }>).detail;
    if (!detail) return;
    if (detail.connected) {
      const saved = getSavedDevice(role);
      state[role].pausedForGesture = false; // manual pair clears the pause
      setStatus(role, "connected", {
        deviceName: saved?.deviceName ?? state[role].deviceName,
        lastError: null,
        retryAt: null,
        attempt: 0,
      });
    } else {
      if (state[role].forgotten) {
        setStatus(role, "idle", { deviceName: null });
        return;
      }

      if (Capacitor.isNativePlatform()) {
        const btEnabled = await isBluetoothAdapterEnabled();
        if (!btEnabled) {
          btlog("info", role, "disconnect event while Bluetooth is disabled — skipping auto-retry schedule");
          if (state[role].retryTimer) { clearTimeout(state[role].retryTimer!); state[role].retryTimer = null; }
          state[role].attempt = 0;
          state[role].lastError = "Bluetooth disabled";
          setStatus(role, "failed", { retryAt: null });
          return;
        }
      }

      // Check if low-level disconnect occurred immediately after the other role connected
      const otherRole: BtRole = role === "scale" ? "printer" : "scale";
      const timeSinceOtherConnectAttempt = Date.now() - lastConnectAttemptAt[otherRole];

      if (timeSinceOtherConnectAttempt < 10000) {
        crossRoleDisconnectCount[role] = (crossRoleDisconnectCount[role] || 0) + 1;
        const count = crossRoleDisconnectCount[role];
        const staggerDelay = Math.min(30000, 8000 + count * 3000);

        btlog(
          "warn",
          role,
          `Low-level disconnect coincided with ${otherRole} connection (${timeSinceOtherConnectAttempt}ms ago). Staggering ${role} reconnect by ${staggerDelay}ms to break ping-pong loop.`
        );

        state[role].attempt = Math.max(state[role].attempt, 2);
        state[role].retryAt = Date.now() + staggerDelay;
        setStatus(role, "reconnecting", {});

        if (state[role].retryTimer) clearTimeout(state[role].retryTimer!);
        state[role].retryTimer = setTimeout(() => {
          state[role].retryTimer = null;
          void ensureConnected(role);
        }, staggerDelay);
        return;
      }

      btlog("warn", role, "low-level disconnect event → reconnecting");
      // v2.12.108: Do NOT reset state[role].attempt = 0 on disconnect events.
      // Preserving backoff attempt count across disconnects prevents rapid reconnection churn.
      setStatus(role, "disconnected", {});
      scheduleRetry(role);
    }
  };

  window.addEventListener("scaleConnectionChange", handle("scale"));
  window.addEventListener("printerConnectionChange", handle("printer"));

  // Handle Bluetooth Adapter state changes (ON or OFF)
  const handleAdapterStateChange = (enabled: boolean) => {
    if (enabled) {
      btlog("info", "scale", "Bluetooth adapter turned ON → triggering auto-reconnect for scale and printer");
      for (const role of ["scale", "printer"] as const) {
        state[role].attempt = 0;
        state[role].lastError = null;
        state[role].pausedForGesture = false;
        state[role].forgotten = false;
        if (state[role].retryTimer) {
          clearTimeout(state[role].retryTimer!);
          state[role].retryTimer = null;
        }
        setStatus(role, "idle", { deviceName: getSavedDevice(role)?.deviceName ?? null, lastError: null, retryAt: null });
      }
      setTimeout(() => {
        void ensureConnected("scale", false);
        setTimeout(() => void ensureConnected("printer", false), 600);
      }, 1500);
    } else {
      btlog("info", "scale", "Bluetooth adapter turned OFF → marking roles failed/disconnected and clearing low-level connections");
      disconnectBluetoothScale(false).catch(() => {});
      disconnectClassicScale().catch(() => {});
      disconnectBluetoothPrinter(false).catch(() => {});
      disconnectClassicPrinter().catch(() => {});

      for (const role of ["scale", "printer"] as const) {
        if (state[role].retryTimer) {
          clearTimeout(state[role].retryTimer!);
          state[role].retryTimer = null;
        }
        state[role].attempt = 0;
        state[role].lastError = "Bluetooth disabled";
        setStatus(role, "failed", { retryAt: null });
      }
    }
  };

  try {
    const btClassic = Capacitor.isNativePlatform() ? (window as any).Capacitor?.Plugins?.BluetoothClassic : null;
    if (btClassic && typeof btClassic.addListener === "function") {
      btClassic.addListener("adapterStateChanged", (data: { enabled: boolean }) => {
        handleAdapterStateChange(data?.enabled ?? true);
      });
    }
  } catch (e) {
    btlog("warn", "scale", "Failed to register Capacitor BluetoothClassic adapterStateChanged listener", e);
  }

  window.addEventListener("BluetoothClassic:adapterStateChanged", (e: Event) => {
    const detail = (e as CustomEvent<{ enabled: boolean }>).detail;
    handleAdapterStateChange(detail?.enabled ?? true);
  });
  window.addEventListener("adapterStateChanged", (e: Event) => {
    const detail = (e as CustomEvent<{ enabled: boolean }>).detail;
    handleAdapterStateChange(detail?.enabled ?? true);
  });

  // Resume from background: try to (re)connect both roles with stagger.
  let lastResumeAt = 0;
  const onResume = () => {
    const now = Date.now();
    if (now - lastResumeAt < 1500) return; // Debounce simultaneous appStateChange / visibilitychange / online events
    lastResumeAt = now;

    // Only retry on resume if scale/printer hasn't failed max retries (prevent background socket flooding)
    if (state.scale.attempt < 5) {
      btlog("info", "scale", "app resumed → ensureConnected scale");
      void ensureConnected("scale");
    }
    if (state.printer.attempt < 5) {
      setTimeout(() => {
        btlog("info", "printer", "app resumed → ensureConnected printer");
        void ensureConnected("printer");
      }, 600);
    }
  };

  if (Capacitor.isNativePlatform()) {
    try {
      CapacitorApp.addListener("appStateChange", ({ isActive }) => {
        if (isActive) onResume();
      });
    } catch (e) {
      btlog("warn", "scale", "App.addListener failed", e);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) onResume();
  });

  window.addEventListener("online", () => {
    btlog("info", "scale", "network online → ensureConnected both roles (staggered)");
    state.scale.attempt = 0;
    state.printer.attempt = 0;
    void ensureConnected("scale");
    setTimeout(() => void ensureConnected("printer"), 600);
  });

  // v2.10.87: Web Bluetooth requires a user gesture for requestDevice. If
  // a previous attempt was paused with `pausedForGesture`, the next real
  // pointer/key/touch event triggers a fresh attempt inside the gesture window.
  const onUserGesture = () => { resumeFromGesture(); };
  window.addEventListener("pointerdown", onUserGesture, { passive: true });
  window.addEventListener("keydown", onUserGesture, { passive: true });
  window.addEventListener("touchstart", onUserGesture, { passive: true });

  startHealthMonitor();

  // Initial sweep — auto-reconnect anything we already know about.
  // Defer slightly so the rest of the app finishes booting first.
  setTimeout(() => {
    void ensureConnected("scale");
    void ensureConnected("printer");
  }, 1500);
}

async function forceReconnect(role: BtRole): Promise<{ success: boolean; error?: string }> {
  state[role].forgotten = false;
  state[role].pausedForGesture = false;
  state[role].attempt = 0;
  if (state[role].retryTimer) {
    clearTimeout(state[role].retryTimer);
    state[role].retryTimer = null;
  }
  state[role].inFlight = null;
  setStatus(role, "idle", { deviceName: getSavedDevice(role)?.deviceName ?? null, lastError: null, retryAt: null });

  let saved = getSavedDevice(role);

  if (!saved && role === 'printer' && Capacitor.isNativePlatform()) {
    try {
      const paired = await getPairedPrinters();
      const internal = paired.find(d => isInternalPosPrinter(d.name));
      if (internal) {
        btlog("info", "printer", `forceReconnect auto-discovery: found internal POS printer "${internal.name}" (${internal.address})`);
        saved = { deviceId: internal.address, deviceName: internal.name, type: "classic" };
      }
    } catch (e) {
      btlog("warn", "printer", "auto-discovery failed", e);
    }
  }

  if (!saved) {
    return { success: false, error: `No previously connected ${role} found` };
  }

  try {
    await ensureConnected(role, false);
    const connected = isLowLevelConnected(role) || state[role].status === "connected";
    if (connected) {
      return { success: true };
    } else {
      return { success: false, error: state[role].lastError || `${role} connection failed` };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, error: msg };
  }
}

async function disconnect(role: BtRole, clearSaved: boolean = false): Promise<void> {
  const s = state[role];
  s.forgotten = clearSaved;
  s.pausedForGesture = false;
  if (s.retryTimer) {
    clearTimeout(s.retryTimer);
    s.retryTimer = null;
  }
  try {
    if (role === "scale") {
      if (clearSaved) {
        clearStoredDevice();
        clearStoredClassicDevice();
      }
      await disconnectBluetoothScale(clearSaved).catch(() => {});
      await disconnectClassicScale().catch(() => {});
    } else {
      if (clearSaved) {
        clearStoredPrinter();
      }
      await disconnectBluetoothPrinter(clearSaved).catch(() => {});
      await disconnectClassicPrinter().catch(() => {});
    }
  } finally {
    setStatus(role, "disconnected", { deviceName: null, lastError: null, retryAt: null, attempt: 0 });
    setTimeout(() => {
      s.forgotten = false;
    }, 1000);
  }
}

// ─── public api ────────────────────────────────────────────────────────────────

export const bt = {
  ensureConnected,
  forceReconnect,
  disconnect,
  getStatus(role: BtRole): BtStatus {
    return state[role].status;
  },
  getSnapshot(role: BtRole): BtSnapshot {
    return snapshot(role);
  },
  getDeviceName(role: BtRole): string | null {
    return state[role].deviceName ?? getSavedDevice(role)?.deviceName ?? null;
  },
  subscribe(cb: Listener): () => void {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  async forget(role: BtRole): Promise<void> {
    await disconnect(role, true);
  },
  installAutoReconnect,
};

export default bt;
