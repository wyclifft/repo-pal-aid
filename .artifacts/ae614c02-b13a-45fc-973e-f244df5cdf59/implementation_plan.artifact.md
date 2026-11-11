# Implementation Plan - Scale Stability Message & Classic Scale zeroOpt Fix

Implement "Weight not stable" message near the stability status light without layout shifts, and ensure classic scales (and all scales) correctly respect `psettings.zeroOpt` return-to-zero unlock.

## User Review Required

> [!IMPORTANT]
> - **UI Placement**: The "Weight not stable" message will be positioned using absolute positioning next to the red pulsing indicator light in `LiveWeightDisplay.tsx` and `CoffeeWeightDisplay.tsx` so it does not affect document layout or cause UI elements to jump/move up and down.
> - **zeroOpt Fix**: When a scale (Classic or BLE) reading drops to $\le 0.2$ kg, it will now bypass stability holding so that return-to-zero (`zeroOpt`) unlocks the capture lock immediately even if the scale is settling.

## Proposed Changes

### Component UI & Scale Hook

#### [MODIFY] [LiveWeightDisplay.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/components/LiveWeightDisplay.tsx)
- Add "Weight not stable" label next to the red pulsing stability indicator using absolute positioning.

#### [MODIFY] [CoffeeWeightDisplay.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/components/CoffeeWeightDisplay.tsx)
- Add "Weight not stable" label next to the red pulsing stability indicator on the Gross weight display using absolute positioning.

#### [MODIFY] [useScaleConnection.ts](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/hooks/useScaleConnection.ts)
- Update `handleScaleReading` so that when `newWeight <= 0.2` (return-to-zero threshold for `zeroOpt`), weight updates are propagated immediately (`onWeightChangeRef.current(newWeight)`) even if stability readings are still buffering. This ensures classic scales and BLE scales correctly trigger `zeroOpt` unlock when weights drop back to zero.

## Verification Plan

### Automated Tests
- Build test via `run_shell_command` (`npm run build`).

### Manual Verification
- Test scale stability indicator showing "Weight not stable" text without layout shifts.
- Test `zeroOpt` capture locking and unlocking when scale weight returns to $\le 0.2$ kg using classic and BLE scale simulation.
