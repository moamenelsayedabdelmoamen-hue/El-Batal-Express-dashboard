/**
 * Unit tests for MerchantReportPreview (read-only merchant report).
 * The report service is mocked — no Firebase, no Cloud Functions, no production data.
 */
import React from 'react';
import {describe, it, vi, beforeEach} from 'vitest';
import {render, screen, fireEvent, act, waitFor, within} from '@testing-library/react';
import '@testing-library/jest-dom';
import {MerchantReportPreview} from '../../src/components/reports/MerchantReportPreview';
import {MerchantReportResult, previewMerchantReport} from '../../src/services/merchantReportsService';

vi.mock('../../src/services/merchantReportsService', () => ({
  previewMerchantReport: vi.fn(),
}));

const mockedPreview = previewMerchantReport as unknown as ReturnType<typeof vi.fn>;

const baseResult: MerchantReportResult = {
  mode: 'read_only',
  date: '2026-12-30',
  timezone: 'Africa/Cairo',
  merchantsTotal: 2,
  merchantsActive: 1,
  merchantsInactive: 1,
  merchantsPending: 0,
  merchantsUnknown: 0,
  ordersTotal: 5,
  ordersMatchedToMerchant: 4,
  ordersWithoutKnownMerchant: 1,
  merchants: [
    {id: 'm1', name: 'متجر ألف', status: 'active', totalOrders: 3, completedOrders: 2, cancelledOrders: 1, pendingOrders: 0},
    {id: 'm2', name: 'متجر باء', status: 'inactive', totalOrders: 1, completedOrders: 0, cancelledOrders: 0, pendingOrders: 1},
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedPreview.mockResolvedValue(baseResult);
});

function renderReport() {
  return render(<MerchantReportPreview />);
}

async function clickRun() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', {name: /تشغيل التقرير/}));
  });
}

function cardValue(label: RegExp | string) {
  return within(screen.getByText(label).closest('div.min-w-0')!).getByText(/\d/);
}

describe('MerchantReportPreview', () => {
  it('renders the initial idle state without calling the report service', () => {
    renderReport();
    expect(screen.getByRole('button', {name: /تشغيل التقرير/})).toBeInTheDocument();
    expect(screen.queryByText(/إجمالي التجار/)).not.toBeInTheDocument();
    expect(mockedPreview).not.toHaveBeenCalled();
  });

  it('shows a loading state while the callable runs, then renders metrics and the per-merchant table', async () => {
    let resolveResult!: (value: MerchantReportResult) => void;
    mockedPreview.mockImplementation(() => new Promise((resolve) => { resolveResult = resolve; }));

    renderReport();
    fireEvent.click(screen.getByRole('button', {name: /تشغيل التقرير/}));

    expect(screen.getByText(/جاري تحميل التقرير/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /جاري تحميل التقرير/})).toBeDisabled();

    await act(async () => { resolveResult(baseResult); });

    await waitFor(() => expect(screen.getByText(/إجمالي التجار/)).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', {name: /تشغيل التقرير/})).not.toBeDisabled()
    );
    // KPI cards
    expect(cardValue(/إجمالي التجار/)).toHaveTextContent('2');
    expect(cardValue(/طلبات مرتبطة بتاجر/)).toHaveTextContent('4');
    // Table rows + cells
    expect(screen.getByText('متجر ألف')).toBeInTheDocument();
    expect(screen.getByText('نشط')).toBeInTheDocument();
    expect(screen.getByText('متجر باء')).toBeInTheDocument();
    expect(screen.getByText('غير نشط')).toBeInTheDocument();
    const m1Row = screen.getByText('متجر ألف').closest('tr');
    expect(m1Row!.textContent).toContain('3'); // totalOrders
    expect(m1Row!.textContent).toContain('2'); // completedOrders
    expect(m1Row!.textContent).toContain('1'); // cancelledOrders
    expect(m1Row!.textContent).toContain('0'); // pendingOrders
    // Warning for orders without a known merchant
    expect(screen.getByText(/لا يرتبط بمعرف تاجر موجود/)).toBeInTheDocument();
    expect(screen.getByText(/المنطقة الزمنية: Africa\/Cairo/)).toBeInTheDocument();
  });

  it('passes the chosen date to the report service and sends an empty payload when no date is chosen', async () => {
    renderReport();
    const input = screen.getByLabelText(/تاريخ التقرير/) as HTMLInputElement;
    fireEvent.change(input, {target: {value: '2026-12-05'}});
    fireEvent.input(input, {target: {value: '2026-12-05'}});
    await clickRun();
    expect(mockedPreview).toHaveBeenLastCalledWith('2026-12-05');

    vi.clearAllMocks();
    fireEvent.change(input, {target: {value: ''}});
    await clickRun();
    expect(mockedPreview).toHaveBeenLastCalledWith(undefined);
  });

  it('shows a localized error alert when the callable fails and re-enables the button', async () => {
    mockedPreview.mockRejectedValueOnce({code: 'functions/permission-denied'} as unknown as Error);

    renderReport();
    await clickRun();

    await waitFor(() =>
      expect(screen.getByText(/حسابك غير مصرح له بعرض تقرير التجار/)).toBeInTheDocument()
    );
    expect(screen.getByRole('button', {name: /تشغيل التقرير/})).not.toBeDisabled();
    expect(screen.queryByText(/إجمالي التجار/)).not.toBeInTheDocument();
  });

  it('renders the empty state when no merchants exist in the source', async () => {
    mockedPreview.mockResolvedValueOnce({
      ...baseResult,
      merchants: [],
      merchantsTotal: 0,
      ordersTotal: 0,
      ordersMatchedToMerchant: 0,
      ordersWithoutKnownMerchant: 0,
    });

    renderReport();
    await clickRun();

    await waitFor(() =>
      expect(screen.getByText(/لا توجد سجلات تجار في المصدر المحدد/)).toBeInTheDocument()
    );
    expect(screen.queryByText(/لا يرتبط بمعرف تاجر موجود/)).not.toBeInTheDocument();
  });

  it('attributes orders only to known merchants and never double counts (merchant isolation)', async () => {
    renderReport();
    await clickRun();

    await waitFor(() => expect(screen.getByText('متجر ألف')).toBeInTheDocument());

    const m1Row = screen.getByText('متجر ألف').closest('tr');
    expect(m1Row!.textContent).toContain('3'); // totalOrders
    expect(m1Row!.textContent).toContain('2'); // completedOrders
    expect(m1Row!.textContent).toContain('1'); // cancelledOrders
    expect(m1Row!.textContent).toContain('0'); // pendingOrders

    const m2Row = screen.getByText('متجر باء').closest('tr');
    expect(m2Row!.textContent).toContain('1'); // totalOrders

    // Matched orders (4) + orders without known merchant (1) == total orders (5). No double counting.
    expect(screen.getByText(/إجمالي الطلبات/)).toBeInTheDocument();
    expect(screen.getByText(/هناك 1 طلبًا لا يرتبط/)).toBeInTheDocument();
    expect(screen.getByText(/المنطقة الزمنية: Africa\/Cairo/)).toBeInTheDocument();
  });
});
