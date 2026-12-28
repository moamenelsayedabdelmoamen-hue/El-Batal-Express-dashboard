# Dashboard source consolidation

## Scope of this change

The production build and Firebase Hosting workflow use `dashboard/` as the dashboard application root. This change therefore migrates reusable functionality from the root `src/` tree into `dashboard/src/` without changing the build root.

### Migrated and integrated

- `BatalAiAssistant.tsx`: copied into `dashboard/src/components/common/` and mounted by the active `DashboardLayout`.
- `ShiftAwareLiveMapViewer.tsx`: copied into `dashboard/src/components/map/` and selected by the active `LiveMap` page so the map retains shift-aware captain filtering and roster updates.
- `PageSEO.tsx`: copied into `dashboard/src/components/public/` and mounted by the active landing page for route-specific metadata.

### Intentionally retained

The root `src/` directory has **not** been deleted or renamed. The two trees contain 94 same-relative-path files: 67 are byte-identical and 27 differ. They also contain 2 root-only image assets and 6 dashboard-only paths. The differing files include application entry points, authentication, Firebase setup, navigation/layout, map, order and subscription services, and large page components. Replacing these wholesale would risk losing behavior.

The two root-only image assets are referenced by the legacy root landing page; the active dashboard landing page uses its own image assets. They are therefore not copied as unused duplicates.

The active dashboard has since restored the legacy light/dark theme toggle and its CSS overrides while retaining the newer quick search, notification center, Firebase App Check/Performance integration, and Crashlytics routing.

## Remaining consolidation work

Before retiring root `src/`, review and reconcile these 27 differing paths individually:

- `App.tsx`
- `components/common/AdminProfileModal.tsx`
- `components/common/Header.tsx`
- `components/common/Sidebar.tsx`
- `components/dashboard/MetricsSummary.tsx`
- `components/map/LiveMapViewer.tsx`
- `contexts/AuthContext.tsx`
- `firebase/config.ts`
- `index.css`
- `layouts/DashboardLayout.tsx`
- `main.tsx`
- `pages/Admins.tsx`
- `pages/Captains.tsx`
- `pages/Dashboard.tsx`
- `pages/Landing.tsx`
- `pages/LiveMap.tsx`
- `pages/Login.tsx`
- `pages/Orders.tsx`
- `pages/PrivacyPolicy.tsx`
- `pages/Subscriptions.tsx`
- `pages/TermsOfService.tsx`
- `services/captainService.ts`
- `services/dashboardService.ts`
- `services/manualSubscriptionService.ts`
- `services/orderService.ts`
- `types/index.ts`
- `utils/storageUtils.ts`

The 6 dashboard-only paths are `components/common/CommandPalette.tsx`, `components/dashboard/CaptainWalletCard.tsx`, `components/dashboard/DashboardCharts.tsx`, `pages/AIAssistant.tsx`, `services/aiAssistantService.ts`, and `services/cacheService.ts`. These remain in the active source.

## Validation

Run the dashboard TypeScript check and production build on this branch before merging. No production deployment is performed by this change until the PR is merged and the repository's deployment workflow runs.
