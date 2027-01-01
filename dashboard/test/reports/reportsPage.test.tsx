/**
 * Unit tests for the Reports landing page (Reports.tsx).
 * Verifies section links, honest "data source not connected" placeholders (no fake numbers),
 * and that the two implemented routes mount their real previews.
 * No Firebase, no production data.
 */
import React from 'react';
import {describe, it, vi, beforeEach} from 'vitest';
import {render, screen, waitFor} from '@testing-library/react';
import '@testing-library/jest-dom';
import {MemoryRouter} from 'react-router-dom';
import {ReportsPage} from '../../src/pages/Reports';
import {previewMerchantReport} from '../../src/services/merchantReportsService';
import {previewDailyOrdersAnalytics} from '../../src/services/dailyOrdersAnalyticsService';

vi.mock('../../src/services/merchantReportsService', () => ({
  previewMerchantReport: vi.fn(),
}));
vi.mock('../../src/services/dailyOrdersAnalyticsService', () => ({
  previewDailyOrdersAnalytics: vi.fn(),
}));

function renderReports(initialEntry = '/reports') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ReportsPage />
    </MemoryRouter>
  );
}

describe('ReportsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders all six report sections on the landing page', () => {
    renderReports();
    expect(screen.getByText('تقارير الطلبات')).toBeInTheDocument();
    expect(screen.getByText('تقارير التجار')).toBeInTheDocument();
    expect(screen.getByText('تقارير الكباتن')).toBeInTheDocument();
    expect(screen.getByText('التقارير المالية')).toBeInTheDocument();
    expect(screen.getByText('تقارير الاشتراكات')).toBeInTheDocument();
    expect(screen.getByText('أداء المنظومة')).toBeInTheDocument();
    expect(screen.getByText(/المنطقة الزمنية: Africa\/Cairo/)).toBeInTheDocument();
  });

  it('shows honest "data source not connected" placeholders for unimplemented reports and no fake numbers', () => {
    renderReports('/reports/captains');
    expect(screen.getByText(/مصدر البيانات غير متصل بعد/)).toBeInTheDocument();
    // Explicit promise: no fake numbers presented as real results
    expect(screen.getByText(/لن نعرض أرقامًا افتراضية/)).toBeInTheDocument();
  });

  it('mounts MerchantReportPreview for /reports/merchants', async () => {
    const {unmount} = renderReports('/reports/merchants');
    await waitFor(() => expect(screen.getByText(/^تحليل نشاط التجار$/)).toBeInTheDocument());
    unmount();
  });

  it('mounts DailyOrdersAnalyticsPreview for /reports/orders', async () => {
    const {unmount} = renderReports('/reports/orders');
    await waitFor(() => expect(screen.getByText(/معاينة تحليلات الطلبات اليومية/)).toBeInTheDocument());
    unmount();
  });

  it('does not call report services on the landing page', () => {
    renderReports();
    expect(previewMerchantReport).not.toHaveBeenCalled();
    expect(previewDailyOrdersAnalytics).not.toHaveBeenCalled();
  });
});
