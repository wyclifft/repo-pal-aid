import { useState, useEffect, useCallback } from "react";
import { Capacitor } from "@capacitor/core";
import { ArrowLeft, Bluetooth, Printer, CheckCircle2, XCircle, Zap, Bug, RefreshCw, Building2, Loader2, Settings2, Trash2, Terminal } from "lucide-react";
import { BluetoothConnectionDialog } from "@/components/BluetoothConnectionDialog";
import { PrinterConnectionDialog } from "@/components/PrinterConnectionDialog";
import { useAppSettings } from "@/hooks/useAppSettings";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { 
  connectBluetoothScale, 
  disconnectBluetoothScale, 
  quickReconnect,
  getStoredDeviceInfo,
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  quickReconnectPrinter,
  getStoredPrinterInfo,
  printToBluetoothPrinter,
  isScaleConnected,
  isPrinterConnected,
  verifyScaleConnection,
  verifyPrinterConnection,
  getLastKnownScaleWeight,
  getStoredClassicDevice,
  getStoredClassicPrinter,
  isInternalPosPrinter,
  ScaleType
} from "@/services/bluetooth";

import { runBluetoothDiagnostics, logConnectionTips } from "@/utils/bluetoothDiagnostics";
import { generateDeviceFingerprint } from "@/utils/deviceFingerprint";
import { FarmerSyncDashboard } from "@/components/FarmerSyncDashboard";
import { bt } from "@/services/btConnectionManager";

const getScaleTypeDisplay = (currentScaleType: string, device: any) => {
  if (currentScaleType && currentScaleType !== 'Unknown') return currentScaleType;
  if (device?.scaleType && device.scaleType !== 'Unknown') return device.scaleType;
  if (getStoredClassicDevice()) return 'Classic-SPP';
  return 'BLE Scale';
};

const getPrinterTypeDisplay = (printerObj: any, name: string) => {
  const targetName = name || printerObj?.deviceName || printerObj?.name || getStoredClassicPrinter()?.name || '';
  if (isInternalPosPrinter(targetName)) return 'Internal POS';
  if (getStoredClassicPrinter() || printerObj?.address) return 'Classic BT';
  return 'BLE';
};

const Settings = () => {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const { settings, isLoading: isLoadingSettings, refreshSettings, routeLabel } = useAppSettings();
  
  // Initialize from actual bluetooth state
  const [scaleConnected, setScaleConnected] = useState(() => isScaleConnected());

  // Check authentication
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);
  
  const [scaleType, setScaleType] = useState<ScaleType>("Unknown");
  const [isConnectingScale, setIsConnectingScale] = useState(false);
  const [lastWeight, setLastWeight] = useState<number | null>(null);
  const [storedDevice, setStoredDevice] = useState<any>(null);
  
  // Initialize printer connected from actual bluetooth state
  const [printerConnected, setPrinterConnected] = useState(() => isPrinterConnected());
  const [printerName, setPrinterName] = useState<string>("");
  const [isConnectingPrinter, setIsConnectingPrinter] = useState(false);
  const [storedPrinter, setStoredPrinter] = useState<any>(null);
  
  // Company refresh state
  const [companyName, setCompanyName] = useState<string>(() => {
    return localStorage.getItem('device_company_name') || '';
  });
  const [isRefreshingCompany, setIsRefreshingCompany] = useState(false);
  
  // Bluetooth connection dialog state
  const [showConnectionDialog, setShowConnectionDialog] = useState(false);
  const [showPrinterDialog, setShowPrinterDialog] = useState(false);

  // Device identification
  const [deviceFingerprint, setDeviceFingerprint] = useState<string>('');
  const [devcode, setDevcode] = useState<string>(() => {
    return localStorage.getItem('devcode') || '';
  });

  useEffect(() => {
    // Load device fingerprint
    generateDeviceFingerprint().then(fp => {
      setDeviceFingerprint(fp);
    });
    
    const deviceInfo = getStoredDeviceInfo() || getStoredClassicDevice();
    setStoredDevice(deviceInfo);
    if (deviceInfo?.scaleType && deviceInfo.scaleType !== 'Unknown') {
      setScaleType(deviceInfo.scaleType);
    } else {
      const lastKnown = getLastKnownScaleWeight();
      if (lastKnown?.scaleType && lastKnown.scaleType !== 'Unknown') {
        setScaleType(lastKnown.scaleType);
      } else {
        const savedClassic = getStoredClassicDevice();
        if (savedClassic) {
          setScaleType('Classic-SPP');
        } else if (scaleConnected) {
          setScaleType('BLE Scale');
        }
      }
    }

    const printerInfo = getStoredPrinterInfo() || getStoredClassicPrinter();
    setStoredPrinter(printerInfo);
    const activePrinterName = printerInfo?.deviceName || printerInfo?.name || bt.getDeviceName('printer') || getStoredClassicPrinter()?.name || '';
    if (activePrinterName) {
      setPrinterName(activePrinterName);
    }
  }, [scaleConnected, printerConnected]);

  useEffect(() => {
    if (scaleConnected) {
      const deviceInfo = getStoredDeviceInfo() || getStoredClassicDevice();
      const lastKnown = getLastKnownScaleWeight();
      const savedClassic = getStoredClassicDevice();
      const resolved = deviceInfo?.scaleType !== 'Unknown' ? deviceInfo?.scaleType :
                       lastKnown?.scaleType !== 'Unknown' ? lastKnown?.scaleType :
                       savedClassic ? 'Classic-SPP' : 'BLE Scale';
      if (resolved && scaleType === 'Unknown') {
        setScaleType(resolved);
      }
    }
  }, [scaleConnected, scaleType]);

  useEffect(() => {
    if (printerConnected && !printerName) {
      const printerInfo = getStoredPrinterInfo() || getStoredClassicPrinter();
      const name = printerInfo?.deviceName || printerInfo?.name || bt.getDeviceName('printer') || getStoredClassicPrinter()?.name || 'Bluetooth Printer';
      setPrinterName(name);
    }
  }, [printerConnected, printerName]);
  
  // Listen for connection state changes
  useEffect(() => {
    const handleScaleChange = async (e: CustomEvent<{ connected: boolean }>) => {
      // v2.10.54: verify before flipping to "disconnected" to ignore spurious
      // callbacks triggered by the printer's GATT renegotiation.
      if (e.detail.connected === false) {
        const reallyConnected = await verifyScaleConnection();
        if (reallyConnected) {
          console.log('🛡️ [Settings] Ignored spurious scale disconnect — still connected');
          return;
        }
      }
      setScaleConnected(e.detail.connected);
    };
    const handlePrinterChange = async (e: CustomEvent<{ connected: boolean }>) => {
      if (e.detail.connected === false) {
        const reallyConnected = await verifyPrinterConnection();
        if (reallyConnected) {
          console.log('🛡️ [Settings] Ignored spurious printer disconnect — still connected');
          return;
        }
      }
      setPrinterConnected(e.detail.connected);
    };
    
    window.addEventListener('scaleConnectionChange', handleScaleChange as EventListener);
    window.addEventListener('printerConnectionChange', handlePrinterChange as EventListener);
    
    return () => {
      window.removeEventListener('scaleConnectionChange', handleScaleChange as EventListener);
      window.removeEventListener('printerConnectionChange', handlePrinterChange as EventListener);
    };
  }, []);

  // Force refresh company name and settings from server
  const handleRefreshCompany = useCallback(async () => {
    if (!navigator.onLine) {
      toast.error('Cannot refresh while offline');
      return;
    }
    
    setIsRefreshingCompany(true);
    toast.info('Refreshing company data...');
    
    try {
      // Clear cached company name to force fresh fetch
      localStorage.removeItem('device_company_name');
      
      // Refresh app settings which includes company info from psettings
      await refreshSettings();
      
      // Update local state with company name from settings
      const updatedCompanyName = settings.company_name || localStorage.getItem('device_company_name') || 'DAIRY COLLECTION';
      setCompanyName(updatedCompanyName);
      localStorage.setItem('device_company_name', updatedCompanyName);
      
      toast.success(`Company data refreshed: ${updatedCompanyName}`);
      
      // Dispatch event to notify other components
      window.dispatchEvent(new CustomEvent('companyNameUpdated', { 
        detail: { companyName: updatedCompanyName } 
      }));
      
    } catch (error) {
      console.error('Failed to refresh company:', error);
      // Even on error, try to use cached device company name
      const cachedName = localStorage.getItem('device_company_name');
      if (cachedName) {
        setCompanyName(cachedName);
        toast.info(`Using cached: ${cachedName}`);
      } else {
        toast.error('Failed to refresh company data');
      }
    } finally {
      setIsRefreshingCompany(false);
    }
  }, [refreshSettings, settings.company_name]);

  const handleQuickReconnect = async () => {
    setIsConnectingScale(true);
    const result = await bt.forceReconnect('scale');
    setIsConnectingScale(false);

    if (result.success) {
      const name = bt.getDeviceName('scale') || 'Scale';
      setScaleConnected(true);
      toast.success(`Reconnected to ${name}`);
    } else {
      toast.error(result.error || "Failed to reconnect scale.");
    }
  };

  const handleConnectScale = () => {
    // Open the new BLE/Classic selector dialog
    setShowConnectionDialog(true);
  };
  
  // Handle connection success from dialog
  const handleScaleConnected = (type: 'ble' | 'classic-spp', scaleType: ScaleType) => {
    setScaleConnected(true);
    setScaleType(scaleType);
    setStoredDevice(getStoredDeviceInfo());
  };
  
  // Handle weight updates from dialog connection
  const handleDialogWeightUpdate = (weight: number, scaleType?: ScaleType) => {
    setLastWeight(weight);
    if (scaleType) setScaleType(scaleType);
  };
  
  const handleDisconnectScale = async () => {
    await bt.disconnect('scale', false);
    setScaleConnected(false);
    setScaleType("Unknown");
    setLastWeight(null);
    toast.info("Scale disconnected");
  };

  const handleForgetDevice = async () => {
    await bt.forget('scale');
    setScaleConnected(false);
    setScaleType("Unknown");
    setLastWeight(null);
    setStoredDevice(null);
    toast.info("Device forgotten");
  };

  const handleRunDiagnostics = async () => {
    toast.info("Running Bluetooth diagnostics...");
    logConnectionTips();
    const result = await runBluetoothDiagnostics();
    console.log('📋 Diagnostic Results:', result);
    toast.success("Diagnostics complete! Check the browser console (F12) for details.");
  };

  const handleQuickReconnectPrinter = async () => {
    setIsConnectingPrinter(true);
    const result = await bt.forceReconnect('printer');
    setIsConnectingPrinter(false);

    if (result.success) {
      const name = bt.getDeviceName('printer') || 'Printer';
      setPrinterConnected(true);
      setPrinterName(name);
      toast.success(`Reconnected to ${name}`);
    } else {
      toast.error(result.error || "Failed to reconnect printer.");
    }
  };

  const handleConnectPrinter = async () => {
    setShowPrinterDialog(true);
  };

  const handlePrinterConnected = (name: string, type: 'ble' | 'classic') => {
    setPrinterConnected(true);
    setPrinterName(name);
    setStoredPrinter(getStoredPrinterInfo());
  };

  const handleDisconnectPrinter = async () => {
    await bt.disconnect('printer', false);
    setPrinterConnected(false);
    setPrinterName("");
    toast.info("Printer disconnected");
  };

  const handleForgetPrinter = async () => {
    await bt.forget('printer');
    setPrinterConnected(false);
    setPrinterName("");
    setStoredPrinter(null);
    toast.info("Printer forgotten");
  };

  const isBluetoothAvailable = Capacitor.isNativePlatform() || ('bluetooth' in navigator);

  return (
    <div className="min-h-screen bg-background p-4" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))', paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
      <div className="max-w-2xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center gap-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate("/")}
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div>
            <h1 className="text-2xl font-bold">Device Settings</h1>
            <p className="text-sm text-muted-foreground">Configure scales and printers</p>
          </div>
        </div>

        {/* Bluetooth Scale Settings */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Bluetooth className="h-5 w-5 text-primary" />
                <div>
                  <CardTitle>Bluetooth Scale</CardTitle>
                </div>
              </div>
              {scaleConnected ? (
                <Badge className="bg-green-600 text-white gap-1 hover:bg-green-700">
                  <CheckCircle2 className="h-3 w-3" />
                  Connected
                </Badge>
              ) : (
                <Badge className="bg-red-600 text-white gap-1 hover:bg-red-700">
                  <XCircle className="h-3 w-3" />
                  Disconnected
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {!isBluetoothAvailable && (
              <div className="p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
                Bluetooth is not available on this device
              </div>
            )}

            {storedDevice && !scaleConnected && (
              <div className="p-3 rounded-lg bg-primary/10 border border-primary/20 space-y-1">
                <p className="text-sm font-medium mb-1">Last Connected Scale</p>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Scale Name:</span>
                  <span className="font-medium text-foreground">{storedDevice.deviceName || storedDevice.name}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Scale Type:</span>
                  <span className="font-medium text-foreground">{getScaleTypeDisplay(scaleType, storedDevice)}</span>
                </div>
              </div>
            )}

            {scaleConnected && (
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Scale Name:</span>
                  <span className="font-medium">{storedDevice?.deviceName || storedDevice?.name || bt.getDeviceName('scale') || getStoredClassicDevice()?.name || 'Connected Scale'}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Scale Type:</span>
                  <span className="font-medium">{getScaleTypeDisplay(scaleType, storedDevice)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Status:</span>
                  <span className="font-medium text-green-600">Ready</span>
                </div>
                {lastWeight !== null && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Last Reading:</span>
                    <span className="font-medium">{lastWeight} kg</span>
                  </div>
                )}
              </div>
            )}

            <Separator />

            <div className="flex flex-col gap-2">
              {!scaleConnected ? (
                <div className="flex gap-2">
                  <Button
                    onClick={handleConnectScale}
                    disabled={!isBluetoothAvailable || isConnectingScale}
                    className="flex-1"
                  >
                    {isConnectingScale ? "Connecting..." : "Connect Scale (BLE/Classic)"}
                  </Button>
                  <Button
                    onClick={handleRunDiagnostics}
                    variant="outline"
                    size="icon"
                    title="Run Diagnostics"
                  >
                    <Bug className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <Button
                  onClick={handleForgetDevice}
                  variant="outline"
                  disabled={isConnectingScale}
                  className="w-full"
                >
                  Forget Device
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Printer Settings */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Printer className="h-5 w-5 text-primary" />
                <div>
                  <CardTitle>Printer</CardTitle>
                </div>
              </div>
              {printerConnected ? (
                <Badge className="bg-green-600 text-white gap-1 hover:bg-green-700">
                  <CheckCircle2 className="h-3 w-3" />
                  Connected
                </Badge>
              ) : (
                <Badge className="bg-red-600 text-white gap-1 hover:bg-red-700">
                  <XCircle className="h-3 w-3" />
                  Disconnected
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {!isBluetoothAvailable && (
              <div className="p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
                Bluetooth is not available on this device
              </div>
            )}

            {storedPrinter && !printerConnected && (
              <div className="p-3 rounded-lg bg-primary/10 border border-primary/20 space-y-1">
                <p className="text-sm font-medium mb-1">Last Connected Printer</p>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Printer Name:</span>
                  <span className="font-medium text-foreground">{storedPrinter.deviceName || storedPrinter.name}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Printer Type:</span>
                  <span className="font-medium text-foreground">{getPrinterTypeDisplay(storedPrinter, storedPrinter?.deviceName)}</span>
                </div>
              </div>
            )}

            {printerConnected && (
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Printer Name:</span>
                  <span className="font-medium">{printerName || storedPrinter?.deviceName || storedPrinter?.name || bt.getDeviceName('printer') || getStoredClassicPrinter()?.name || 'Bluetooth Printer'}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Printer Type:</span>
                  <span className="font-medium">{getPrinterTypeDisplay(storedPrinter, printerName)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Status:</span>
                  <span className="font-medium text-green-600">Ready</span>
                </div>
              </div>
            )}

            {!printerConnected && !storedPrinter && (
              <div className="text-sm text-muted-foreground text-center py-2">
                No printer connected
              </div>
            )}

            <Separator />

            <div className="flex gap-2">
              {!printerConnected ? (
                <Button
                  onClick={handleConnectPrinter}
                  disabled={!isBluetoothAvailable || isConnectingPrinter}
                  className="flex-1"
                >
                  {isConnectingPrinter ? "Scanning..." : "Search for Printer"}
                </Button>
              ) : (
                <>
                  <Button
                    onClick={handleForgetPrinter}
                    variant="outline"
                    disabled={isConnectingPrinter}
                    className="flex-1"
                  >
                    Forget Device
                  </Button>
                  <Button
                    variant="outline"
                    onClick={async () => {
                      const testText = `
================================
       TEST PRINT
================================

This is a test print from your
Bluetooth thermal printer.

If you can read this, your
printer is working correctly!

Date: ${new Date().toLocaleString()}

================================
`;
                      const result = await printToBluetoothPrinter(testText);
                      if (result.success) {
                        toast.success("Test print sent successfully");
                      } else {
                        toast.error(result.error || "Failed to print");
                      }
                    }}
                  >
                    Test Print
                  </Button>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Company Status - Full Details from psettings */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Building2 className="h-5 w-5 text-primary" />
                <div>
                  <CardTitle>Company Status</CardTitle>
                  <CardDescription>Company details from assigned ccode</CardDescription>
                </div>
              </div>
              {isRefreshingCompany && (
                <Badge variant="secondary" className="gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Refreshing...
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Company Code:</span>
                <span className="font-medium">
                  {(() => {
                    const raw = localStorage.getItem('device_ccode');
                    return (raw && raw !== '000' && raw !== '0') ? raw : 'Not assigned';
                  })()}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-sm text-muted-foreground">Company Name (cname):</span>
                <span className="font-semibold text-lg">{settings.company_name || companyName || 'Not set'}</span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-sm text-muted-foreground">Address (caddress):</span>
                <span className="font-medium">{settings.caddress || 'Not set'}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Telephone (tel):</span>
                <span className="font-medium">{settings.tel || 'Not set'}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Email:</span>
                <span className="font-medium">{settings.email || 'Not set'}</span>
              </div>
            </div>

            <Separator />

            <Button
              onClick={handleRefreshCompany}
              disabled={isRefreshingCompany || !navigator.onLine}
              className="w-full gap-2"
            >
              {isRefreshingCompany ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Refreshing...
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4" />
                  Refresh Company Data
                </>
              )}
            </Button>
            
            <p className="text-xs text-muted-foreground text-center">
              Fetches latest company details from psettings table based on assigned ccode.
            </p>
          </CardContent>
        </Card>

        {/* App Settings */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Settings2 className="h-5 w-5 text-primary" />
                <div>
                  <CardTitle>App Settings</CardTitle>
                  <CardDescription>Settings synced from psettings table</CardDescription>
                </div>
              </div>
              {isLoadingSettings && (
                <Badge variant="secondary" className="gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Loading...
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Route Label (rdesc):</span>
                <span className="font-medium">{settings.rdesc || '(empty)'}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Computed Route Label:</span>
                <span className="font-medium">{routeLabel}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Org Type:</span>
                <span className="font-medium">{settings.orgtype} ({settings.orgtype === 'D' ? 'Dairy' : 'Coffee'})</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Print Copies:</span>
                <span className="font-medium">{settings.printoptions}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Store Print Copies:</span>
                <span className="font-medium">{settings.store_print_copies || `${settings.printoptions} (default)`}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Store Photo Required:</span>
                <span className={`font-medium ${settings.capture_photo === 1 ? 'text-green-600' : 'text-amber-600'}`}>
                  {settings.capture_photo === 1 ? 'Yes' : 'No'}
                </span>
              </div>
              {settings.orgtype === 'C' && (
                <>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Sack Tare Weight:</span>
                    <span className="font-medium">{settings.sackTare ?? 1} kg</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Sack Edit (sackEdit):</span>
                    <span className={`font-medium ${settings.allowSackEdit === 1 ? 'text-green-600' : 'text-amber-600'}`}>
                      {settings.allowSackEdit === 1 ? '1 (Editable)' : '0 (Fixed/Locked)'}
                    </span>
                  </div>
                </>
              )}
            </div>

            <Separator />

            <div className="flex gap-2">
              <Button
                onClick={async () => {
                  await refreshSettings();
                  toast.success('App settings refreshed');
                }}
                disabled={isLoadingSettings || !navigator.onLine}
                className="flex-1 gap-2"
              >
                <RefreshCw className="h-4 w-4" />
                Refresh Settings
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  localStorage.removeItem('app_settings');
                  localStorage.removeItem('app_settings_ccode');
                  window.location.reload();
                }}
                className="gap-2"
              >
                <Trash2 className="h-4 w-4" />
                Clear Cache
              </Button>
            </div>
            
            <p className="text-xs text-muted-foreground text-center">
              Clear cache forces a complete refresh from the database (psettings table).
            </p>
          </CardContent>
        </Card>

        {/* Farmer Sync Status Dashboard */}
        <FarmerSyncDashboard />

        {/* Debug Console (replaces removed Bluetooth Debug Panel) */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <Terminal className="h-4 w-4" />
              Debug Console
            </CardTitle>
            <CardDescription>
              View persistent app logs (errors, sync, Bluetooth, IndexedDB). Survives logout & restarts.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" className="w-full" onClick={() => navigate('/debug')}>
              <Terminal className="h-4 w-4 mr-2" />
              Open Debug Console
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">System Information</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Platform:</span>
              <span className="font-medium">
                {Capacitor.isNativePlatform() ? Capacitor.getPlatform() : "Web Browser"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Bluetooth Available:</span>
              <span className="font-medium">
                {isBluetoothAvailable ? "Yes" : "No"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Device Fingerprint:</span>
              <span className="font-mono font-medium">
                {deviceFingerprint ? deviceFingerprint.substring(0, 5).toUpperCase() : '...'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Device Code:</span>
              <span className="font-mono font-medium">
                {devcode || 'Not assigned'}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
      
      {/* Bluetooth Connection Dialog (BLE/Classic selector) */}
      <BluetoothConnectionDialog
        open={showConnectionDialog}
        onOpenChange={setShowConnectionDialog}
        onConnected={handleScaleConnected}
        onWeightUpdate={handleDialogWeightUpdate}
      />

      <PrinterConnectionDialog
        open={showPrinterDialog}
        onOpenChange={setShowPrinterDialog}
        onConnected={handlePrinterConnected}
      />
    </div>
  );
};

export default Settings;
