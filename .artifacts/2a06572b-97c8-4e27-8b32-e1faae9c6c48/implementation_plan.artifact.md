# Fix CS10 Printer Native Library Error and Bluetooth Scale Auto-Connect Issues

Investigate and resolve two critical hardware integration issues on the DeliCoop app (`app.delicoop101`):
1. **CS10 Internal Printer**: `PosApi.appInit` fails with `java.lang.UnsatisfiedLinkError: No implementation found for void vpos.apipackage.Sys.Lib_AppInit(android.content.Context)`.
2. **Bluetooth Scale**: Auto-connect and notification setup fail with `Setting notification failed` (CCCD descriptor `00002902` write rejection / GATT contention).

## User Review Required

> [!IMPORTANT]
> The CS10 printer relies on vendor 32-bit native library (`libPosApi.so`). We need to ensure `extractNativeLibs="true"` is explicitly set in `AndroidManifest.xml` and that connection retries / delays are robustly implemented for BLE scales.

## Proposed Changes

### Android Native & Configuration Layer

#### [MODIFY] [AndroidManifest.xml](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/android/app/src/main/AndroidManifest.xml)
- Ensure `android:extractNativeLibs="true"` is set on the `<application>` tag so 32-bit native `.so` libraries (`libPosApi.so`) are correctly extracted and loaded by Android on 64-bit devices running 32-bit POS hardware.
- Review service and permission declarations.

#### [MODIFY] [PosApi.java](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/android/app/src/main/java/app/delicoop101/posapi/PosApi.java)
- Add robust fallback / error handling during `appInit` and native library loading.
- Ensure proper logging of architecture and library load status.

### Bluetooth Scale Service Layer

#### [MODIFY] [bluetooth.ts](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/services/bluetooth.ts)
- Add a settling delay (e.g., 300ms) after connection / service discovery before invoking `BleClient.startNotifications` to prevent GATT status 201 / descriptor write failures (`Setting notification failed`).
- Implement backoff and retry logic for auto-connect and notification subscription loops.

## Verification Plan

### Automated Tests
- Build test APK (`./gradlew assembleDebug`) and verify successful compilation and packaging of native libraries.

### Manual Verification
- Deploy APK to target Android POS device (`app.delicoop101`).
- Verify CS10 printer initialization succeeds (`PosApi.appInit` returns rc=0).
- Verify Bluetooth scale connects successfully and notifications are enabled without `Setting notification failed` errors.
