# Fix Z Report "All Z" Session Display and Print Output

## Problem Description

When a user selects the "All Z" row in the Z Report Sessions Overview, the receipt preview and print output currently display `ALL Z: AM` (where `ALL Z` overrides the metadata label prefix and `AM` remains as the session).

The user expects it to be printed and displayed correctly as the session/season header, e.g., **`SESSION ALL Z`** (or `SEASON ALL Z` for coffee organizations).

## Proposed Changes

### [DeviceZReportReceipt.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/components/DeviceZReportReceipt.tsx)

- Update `activeSessionName` and period label resolution in [DeviceZReportReceipt.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/components/DeviceZReportReceipt.tsx) so that:
  1. The label prefix remains the app/company period label (`SESSION` or `SEASON`).
  2. The session/season name value becomes `ALL Z` when `selectedPeriod === 'all'` or when `periodLabelProp === 'All Z'`.

## Verification Plan

### Manual Verification
1. Open the Z Report page (`/zreport`).
2. Click on the **All Z** row in the Sessions Overview table.
3. Verify that the receipt preview displays:
   - `SESSION` (or `SEASON`) as the label prefix.
   - `ALL Z` as the session/season name value.
4. Test printing / PDF export to confirm formatting.
