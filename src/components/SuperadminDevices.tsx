import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { ShieldAlert, RefreshCw, Smartphone, Building2, Search, ChevronDown, ChevronUp, CheckCircle2, AlertTriangle, HelpCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { mysqlApi, type CompanyDeviceGroup, type SuperadminDevice } from '@/services/mysqlApi';
import { useAuth } from '@/contexts/AuthContext';
import { generateDeviceFingerprint } from '@/utils/deviceFingerprint';
import { APP_VERSION } from '@/constants/appVersion';

interface SuperadminDevicesProps {
  selectedOrgType: 'C' | 'D' | null;
  onSelectOrgType: (orgType: 'C' | 'D' | null) => void;
}

const formatVersion = (ver?: string | null) => {
  if (!ver) return '-';
  const clean = String(ver).trim();
  if (clean.toLowerCase().startsWith('v')) return clean;
  return `v${clean}`;
};

/**
 * Parses a version string like "v2.12.112" or "2.12.99" into numeric array [2, 12, 112]
 * Returns null if invalid or missing.
 */
const parseSemver = (ver?: string | null): number[] | null => {
  if (!ver) return null;
  const clean = String(ver).trim().replace(/^v/i, '');
  if (!clean || clean === '-') return null;
  const parts = clean.split(/[-.+]/).map((p) => parseInt(p, 10)).filter((n) => !isNaN(n));
  return parts.length > 0 ? parts : null;
};

/**
 * Compares two numeric semver arrays.
 * Returns positive if a > b, negative if a < b, 0 if equal.
 */
const compareSemver = (a: number[] | null, b: number[] | null): number => {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;

  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const valA = a[i] ?? 0;
    const valB = b[i] ?? 0;
    if (valA !== valB) {
      return valA - valB;
    }
  }
  return 0;
};

const formatRawDateTime = (val?: string | null) => {
  if (!val) return '-';
  const str = String(val).trim();
  if (str.startsWith('0000') || str === '-') return '-';
  if (str.includes('T')) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
  }
  return str;
};

export const SuperadminDevices: React.FC<SuperadminDevicesProps> = ({
  selectedOrgType,
  onSelectOrgType,
}) => {
  const { currentUser } = useAuth();
  const [groups, setGroups] = useState<CompanyDeviceGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [search, setSearch] = useState('');
  const [expandedDevices, setExpandedDevices] = useState<Record<string, boolean>>({});
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Listen to network status changes dynamically
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const fetchDevices = useCallback(async (orgType: 'C' | 'D', isSilent = false) => {
    if (!currentUser?.user_id) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      if (!isSilent) setLoading(false);
      return;
    }

    if (!isSilent) setLoading(true);
    setIsRefreshing(true);
    setAccessDenied(false);
    if (!isSilent) setErrorMessage('');

    try {
      const fingerprint = await generateDeviceFingerprint();
      const resp = await mysqlApi.superadmin.getDevices(currentUser.user_id, fingerprint, orgType);

      if (resp.success && resp.data) {
        setGroups(resp.data);
        setIsOnline(true);
      } else {
        if (resp.status === 401 || resp.status === 403 || resp.error?.toLowerCase().includes('access denied')) {
          setAccessDenied(true);
        }
        if (!isSilent) {
          setErrorMessage(resp.error || 'Failed to fetch devices');
        }
      }
    } catch (err: any) {
      console.error('Superadmin devices fetch error:', err);
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOnline(false);
      }
      if (err?.status === 401 || err?.status === 403) {
        setAccessDenied(true);
      }
      if (!isSilent) {
        setErrorMessage(err?.message || 'Access denied or network error');
      }
    } finally {
      if (!isSilent) setLoading(false);
      setIsRefreshing(false);
    }
  }, [currentUser]);

  // Initial load and periodic background auto-refresh (15 seconds)
  useEffect(() => {
    if (!selectedOrgType) {
      setGroups([]);
      return;
    }

    fetchDevices(selectedOrgType, false);

    const interval = setInterval(() => {
      fetchDevices(selectedOrgType, true);
    }, 15000);

    return () => clearInterval(interval);
  }, [selectedOrgType, fetchDevices]);

  // System's official latest app release version (constant regardless of orgtype)
  const systemLatestVersionObj = useMemo(() => {
    const raw = formatVersion(APP_VERSION);
    const parsed = parseSemver(APP_VERSION);
    return { raw, parsed };
  }, []);

  // Compute highest device version present in the current dataset
  const highestDeviceVersionObj = useMemo(() => {
    let maxParsed: number[] | null = null;
    let maxStr: string | null = null;

    for (const group of groups) {
      for (const dev of group.devices) {
        const parsed = parseSemver(dev.appVersion);
        if (parsed && (maxParsed === null || compareSemver(parsed, maxParsed) > 0)) {
          maxParsed = parsed;
          maxStr = formatVersion(dev.appVersion);
        }
      }
    }

    return { parsed: maxParsed, raw: maxStr };
  }, [groups]);

  // Authoritative Latest Version benchmark (max of official APP_VERSION and any device in DB)
  const targetLatestVersionObj = useMemo(() => {
    if (
      highestDeviceVersionObj.parsed &&
      compareSemver(highestDeviceVersionObj.parsed, systemLatestVersionObj.parsed) > 0
    ) {
      return highestDeviceVersionObj;
    }
    return systemLatestVersionObj;
  }, [systemLatestVersionObj, highestDeviceVersionObj]);

  /**
   * Helper to derive version badge styling and status label
   */
  const getVersionBadgeInfo = useCallback((devVersion?: string | null) => {
    const parsed = parseSemver(devVersion);
    const formatted = formatVersion(devVersion);

    if (!parsed || formatted === '-') {
      return {
        status: 'no_version',
        label: 'No Version',
        badgeClass: 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400',
        icon: <HelpCircle className="h-3 w-3 text-slate-500" />,
      };
    }

    if (targetLatestVersionObj.parsed && compareSemver(parsed, targetLatestVersionObj.parsed) >= 0) {
      return {
        status: 'newest',
        label: formatted,
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/80 dark:text-emerald-300 font-bold',
        icon: <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />,
      };
    }

    return {
      status: 'older',
      label: formatted,
      badgeClass: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/80 dark:text-amber-300 font-medium',
      icon: <AlertTriangle className="h-3 w-3 text-amber-600 dark:text-amber-400" />,
    };
  }, [targetLatestVersionObj]);

  const toggleExpand = (key: string) => {
    setExpandedDevices((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  // Choice screen when no orgtype is selected yet
  if (!selectedOrgType) {
    return (
      <div className="p-4 md:p-8 max-w-sm mx-auto space-y-4 animate-in fade-in duration-300">
        <h2 className="text-xl font-bold tracking-tight text-center text-gray-900 dark:text-white">
          Select Organization Type
        </h2>

        <div className="flex flex-col gap-3 pt-2">
          <Button
            size="lg"
            onClick={() => onSelectOrgType('C')}
            className="w-full bg-[#26A69A] hover:bg-[#1f877d] text-white font-bold py-6 text-base rounded-xl shadow-sm"
          >
            Coffee
          </Button>

          <Button
            size="lg"
            onClick={() => onSelectOrgType('D')}
            className="w-full bg-[#26A69A] hover:bg-[#1f877d] text-white font-bold py-6 text-base rounded-xl shadow-sm"
          >
            Dairy
          </Button>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-12 gap-3 text-muted-foreground">
        <RefreshCw className="h-8 w-8 animate-spin text-[#26A69A]" />
        <p className="text-sm font-medium">Loading {selectedOrgType === 'C' ? 'Coffee' : 'Dairy'} device data...</p>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="p-4 md:p-6 max-w-2xl mx-auto">
        <Alert variant="destructive" className="border-red-500/50 bg-red-50 dark:bg-red-950/20">
          <ShieldAlert className="h-5 w-5 text-red-600" />
          <AlertTitle className="text-base font-bold text-red-800 dark:text-red-400">Access Denied</AlertTitle>
          <AlertDescription className="mt-2 text-sm text-red-700 dark:text-red-300 space-y-2">
            <p>
              {errorMessage || 'Access denied. The endpoint requires the user’s current device to be authorized and bound to them.'}
            </p>
            <p className="text-xs text-red-600/80">
              Please verify your supervisor level (Supervisor 8 required) and that your current device is authorized and bound to your account.
            </p>
          </AlertDescription>
        </Alert>
        <div className="mt-4 flex justify-center">
          <Button variant="outline" size="sm" onClick={() => fetchDevices(selectedOrgType, false)} className="gap-2">
            <RefreshCw className="h-4 w-4" /> Retry
          </Button>
        </div>
      </div>
    );
  }

  // Filter groups by company description or code, or matching device devcode
  const searchTerm = search.trim().toLowerCase();
  const filteredGroups = groups.filter((group) => {
    if (!searchTerm) return true;
    const nameMatch = group.company_name?.toLowerCase().includes(searchTerm);
    const codeMatch = group.ccode?.toLowerCase().includes(searchTerm);
    const devMatch = group.devices.some(
      (d) => d.devcode?.toLowerCase().includes(searchTerm) || d.userid?.toLowerCase().includes(searchTerm)
    );
    return nameMatch || codeMatch || devMatch;
  });

  const totalDevicesCount = filteredGroups.reduce((acc, g) => acc + g.devices.length, 0);

  return (
    <div className="space-y-4 p-3 md:p-6 animate-in fade-in duration-300 max-w-4xl mx-auto">
      {/* Top Header & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {selectedOrgType === 'C' ? (
            <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border-amber-300 gap-1.5 px-2.5 py-1">
              Coffee
            </Badge>
          ) : (
            <Badge className="bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border-blue-300 gap-1.5 px-2.5 py-1">
              Dairy
            </Badge>
          )}
          <span className="text-xs text-muted-foreground font-medium">
            {totalDevicesCount} Total Devices
          </span>

          {/* System Latest Version */}
          <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300 gap-1 px-2.5 py-1 text-xs font-bold shadow-xs">
            <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            Latest: {systemLatestVersionObj.raw}
          </Badge>

          {/* Highest Device Version in active view (icon removed) */}
          {highestDeviceVersionObj.raw && (
            <Badge className="bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300 border-teal-300 px-2.5 py-1 text-xs font-bold shadow-xs">
              Highest: {highestDeviceVersionObj.raw}
            </Badge>
          )}

          {/* Dynamic Online / Offline status indicator */}
          {isOnline ? (
            <span className="text-[10px] text-muted-foreground/80 flex items-center gap-1 font-mono">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Auto-refresh 15s
            </span>
          ) : (
            <span className="text-[10px] text-red-600 dark:text-red-400 font-medium flex items-center gap-1 font-mono">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
              Offline
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 w-full sm:w-72">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search company or dev code..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 text-sm h-9"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchDevices(selectedOrgType, false)}
            className="h-9 shrink-0 gap-1.5"
            title="Refresh devices"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin text-[#26A69A]' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Empty State */}
      {filteredGroups.length === 0 ? (
        <Card className="text-center p-8 text-muted-foreground border-dashed">
          <CardContent className="pt-6">
            <Smartphone className="h-12 w-12 mx-auto mb-3 opacity-30 text-[#26A69A]" />
            <p className="text-base font-semibold">No devices found</p>
            <p className="text-xs text-muted-foreground mt-1">
              {search
                ? 'No companies or devices matched your search query.'
                : `No registered devices found for ${selectedOrgType === 'C' ? 'Coffee' : 'Dairy'} societies.`}
            </p>
          </CardContent>
        </Card>
      ) : (
        filteredGroups.map((group) => (
          <Card key={group.ccode} className="shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
            {/* Group Header */}
            <CardHeader className="bg-slate-50 dark:bg-slate-900/50 py-3 px-4 border-b border-slate-200 dark:border-slate-800 flex flex-row items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-md bg-[#26A69A]/10 text-[#26A69A]">
                  <Building2 className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base font-bold text-gray-900 dark:text-white">
                    {group.company_name}
                  </CardTitle>
                  <CardDescription className="text-xs font-mono text-slate-600 dark:text-slate-400">
                    Code: {group.ccode}
                  </CardDescription>
                </div>
              </div>
              <Badge variant="secondary" className="font-semibold text-xs">
                {group.devices.length} {group.devices.length === 1 ? 'Device' : 'Devices'}
              </Badge>
            </CardHeader>

            {/* Compact Device List with Tappable Expand */}
            <CardContent className="p-0 divide-y divide-slate-100 dark:divide-slate-800">
              {group.devices.map((dev, idx) => {
                const itemKey = `${group.ccode}-${dev.devcode || 'dev'}-${idx}`;
                const isExpanded = Boolean(expandedDevices[itemKey]);
                const versionBadge = getVersionBadgeInfo(dev.appVersion);

                return (
                  <div key={itemKey} className="transition-colors">
                    {/* Compact Row (Always visible) */}
                    <button
                      type="button"
                      onClick={() => toggleExpand(itemKey)}
                      className="w-full text-left py-3 px-4 flex items-start gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 active:bg-slate-100 dark:active:bg-slate-800 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-full bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-400 flex items-center justify-center font-mono text-xs font-bold shrink-0 border border-teal-200 dark:border-teal-800 mt-0.5">
                        {dev.devcode ? dev.devcode.substring(0, 4) : 'DEV'}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-mono font-bold text-sm text-teal-800 dark:text-teal-300 truncate">
                            {dev.devcode || 'No Dev Code'}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {/* Version Color Coded Badge */}
                            <Badge variant="outline" className={`gap-1 px-2 py-0.5 text-xs border ${versionBadge.badgeClass}`}>
                              {versionBadge.icon}
                              <span>{versionBadge.label}</span>
                            </Badge>

                            <span className="text-[11px] text-teal-600 dark:text-teal-400 font-medium hidden sm:inline">
                              {isExpanded ? 'Hide' : 'Details'}
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4 text-muted-foreground" />
                            ) : (
                              <ChevronDown className="h-4 w-4 text-muted-foreground" />
                            )}
                          </div>
                        </div>

                        <div className="text-xs text-muted-foreground flex items-center gap-3 truncate mt-0.5">
                          <span>Prev User: {dev.userid || 'Unbound'}</span>
                          {dev.lastLogin && (
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {formatRawDateTime(dev.lastLogin)}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    {/* Expanded Device Information */}
                    {isExpanded && (
                      <div className="bg-slate-50/70 dark:bg-slate-900/40 px-4 py-3 border-t border-slate-100 dark:border-slate-800 animate-in slide-in-from-top-1 duration-200">
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Dev Code</span>
                            <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{dev.devcode || '-'}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Prev User</span>
                            <span className="font-mono text-slate-800 dark:text-slate-200">{dev.userid || 'Unbound'}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">App Version</span>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <Badge variant="outline" className={`gap-1 px-2 py-0.5 text-xs border ${versionBadge.badgeClass}`}>
                                {versionBadge.icon}
                                <span>{versionBadge.label}</span>
                              </Badge>
                              {versionBadge.status === 'newest' && (
                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">(Latest)</span>
                              )}
                              {versionBadge.status === 'older' && (
                                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">(Outdated)</span>
                              )}
                            </div>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">TRN ID</span>
                            <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{dev.trnid ?? 0}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Milk ID</span>
                            <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{dev.milkid ?? 0}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Store ID</span>
                            <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{dev.storeid ?? 0}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">AI ID</span>
                            <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{dev.aiid ?? 0}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Created On</span>
                            <span className="font-mono text-slate-800 dark:text-slate-200">{dev.transdate && !String(dev.transdate).startsWith('0000') ? dev.transdate : '-'}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Last Synced On</span>
                            <span className="text-slate-700 dark:text-slate-300">
                              {formatRawDateTime(dev.lastSynced)}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Last Updated On</span>
                            <span className="text-slate-700 dark:text-slate-300">
                              {formatRawDateTime(dev.lastUpdate)}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block text-[10px] uppercase tracking-wider font-semibold">Last Login</span>
                            <span className="text-slate-700 dark:text-slate-300">
                              {formatRawDateTime(dev.lastLogin)}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
};

