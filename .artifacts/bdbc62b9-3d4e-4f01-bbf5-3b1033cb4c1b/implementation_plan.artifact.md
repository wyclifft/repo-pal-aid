# Implementation Plan - Separate Store and AI Transactions, Portals, and Dashboard Metrics

## Problem Statement
Currently:
1. Store portal (`Store.tsx`) counts all unsynced sales (including AI sales with `transtype === 3`) as pending store transactions, mixing store and AI transactions.
2. AI portal (`AIPage.tsx`) does not display any pending AI transactions counter/indicator when AI transactions are made.
3. Dashboard (`Dashboard.tsx`) lumps store and AI sales together under a single "Store/AI" counter.
4. Users need store transactions (bags & pending store transactions) in the Store portal, pending AI transactions in the AI portal, and store sold bags, pending store transactions, and pending AI transactions separated on the Dashboard.

## Proposed Changes

### [Store Portal]
#### [MODIFY] [Store.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/pages/Store.tsx)
- Update `updatePendingSalesCount` to filter unsynced sales strictly by `transtype === 2` (Store sales), excluding AI sales (`transtype === 3`).
- Calculate total store sold bags / quantity from unsynced store sales (`transtype === 2`).
- Display both **Bags Sold** and **Pending Store Transactions** in the Store portal header/badge.

### [AI Portal]
#### [MODIFY] [AIPage.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/pages/AIPage.tsx)
- Add `pendingAISalesCount` state and periodic/event-driven updater using `getUnsyncedSales()` filtered strictly by `transtype === 3` (AI sales).
- Display a **Pending AI Transactions** badge in the AI portal header.

### [Dashboard]
#### [MODIFY] [Dashboard.tsx](file:///C:/Users/wycli/StudioProjects/repo-pal-aid/src/components/Dashboard.tsx)
- Separate the combined "Store/AI" sync stats into three distinct metrics:
  1. **Store Sold Bags** (total quantity of store items sold)
  2. **Pending Store Transactions** (`transtype === 2` count)
  3. **Pending AI Transactions** (`transtype === 3` count)

### [Offline Indicator / Global Sync]
- Keep the top global offline/sync banner (`OfflineIndicator.tsx` / `useDataSync.ts`) combining total pending count across milk receipts + store sales + AI sales.

## Verification Plan
### Automated & Manual Verification
- Verify code compilation and build.
- Test making store transactions (verify store portal shows store bags and pending store count, AI portal shows 0 pending AI).
- Test making AI transactions (verify AI portal shows pending AI count, Store portal does not show AI).
- Test Dashboard display showing store sold bags, pending store transactions, and pending AI transactions separately.
- Verify global offline indicator still shows total pending count correctly.
