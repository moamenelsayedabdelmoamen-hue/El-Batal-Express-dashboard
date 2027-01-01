/**
 * Unit tests for DailyOrdersAnalyticsPreview (dry-run daily orders analytics).
 * The report service is mocked — no Firebase, no Cloud Functions, no production data.
 */
import React from 'react';
import {describe, it, vi, beforeEach} from 'vitest';
import {render, screen, fireEvent, act, waitFor, within} from '@testing-library/react';
import '@testing-library/jest-dom';
import {DailyOrdersAnalyticsPreview} from '../../src/components/reports/DailyOrdersAnalyticsPreview';
import {DailyOrdersDryRunResult, previewDailyOrdersAnalytics} from '../../src/services/dailyOrdersAnalyticsService';

vi.mock('../../src/services/dailyOrdersAnalyticsService', () => ({
  previewDailyOrdersAnalytics: vi.fn(),
}));

const mockedPreview = previewDailyOrdersAnalytics as unknown as ReturnType<typeof vi.fn>;

const baseResult: DailyOrdersDryRunResult = {
  mode: 'dry_run',
  date: '2026-12-30',
  timezone: 'Africa/Cairo',
  firestoreDocumentsRead: 120,
  uniqueOrdersRead: 100,
  merchantDayRows: 8,
  ordersIncluded: 95,
  ordersSkipped: 5,
  supabaseWrites: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedPreview.mockResolvedValue(baseResult);
});

function renderPreview() {
  return render(<DailyOrdersAnalyticsPreview />);
}

async function clickRun() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', {name: /تشغيل المعاينة/}));
  });
}

function cardValue(label: RegExp | string) {
  return within(screen.getByText(label).closest('div.min-w-0')!).getByText(/\d/);
}

describe('DailyOrdersAnalyticsPreview', () => {
  it('renders the initial idle state without calling the report service', () => {
    renderPreview();
    expect(screen.getByRole('button', {name: /تشغيل المعاينة/})).toBeInTheDocument();
    expect(screen.queryByText(/مستندات Firestore المقروءة/)).not.toBeInTheDocument();
    expect(mockedPreview).not.toHaveBeenCalled();
  });

  it('shows a loading state while the callable runs, then renders dry-run metrics', async () => {
    let resolveResult!: (value: DailyOrdersDryRunResult) => void;
    mockedPreview.mockImplementation(() => new Promise((resolve) => { resolveResult = resolve; }));

    renderPreview();
    fireEvent.click(screen.getByRole('button', {name: /تشغيل المعاينة/}));

    expect(screen.getByText(/جاري الفحص/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /جاري الفحص/})).toBeDisabled();

    await act(async () => { resolveResult(baseResult); });

    await waitFor(() => expect(screen.getByText(/نتيجة المعاينة:/)).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', {name: /تشغيل المعاينة/})).not.toBeDisabled()
    );
    expect(screen.getByText(/اكتملت بنجاح — Dry Run/)).toBeInTheDocument();
    expect(cardValue(/مستندات Firestore المقروءة/)).toHaveTextContent('120');
    expect(cardValue(/الطلبات الفريدة/)).toHaveTextContent('100');
    expect(cardValue(/سجلات التاجر واليوم/)).toHaveTextContent('8');
    expect(cardValue(/الطلبات المحتسبة/)).toHaveTextContent('95');
    expect(cardValue(/الطلبات المستبعدة/)).toHaveTextContent('5');
    // Read-only: zero Supabase writes always
    const supabaseCard = screen.getByText(/كتابات Supabase/).closest('div.min-w-0')!;
    expect(supabaseCard.textContent).toContain('0');
    expect(screen.getByText(/المنطقة الزمنية: Africa\/Cairo/)).toBeInTheDocument();
  });

  it('passes the chosen date to the report service and sends an empty payload when no date is chosen', async () => {
    renderPreview();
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
    mockedPreview.mockRejectedValueOnce({code: 'functions/unauthenticated'} as unknown as Error);

    renderPreview();
    await clickRun();

    await waitFor(() =>
      expect(screen.getByText(/انتهت جلسة الدخول/)).toBeInTheDocument()
    );
    expect(screen.getByRole('button', {name: /تشغيل المعاينة/})).not.toBeDisabled();
    expect(screen.queryByText(/نتيجة المعاينة:/)).not.toBeInTheDocument();
  });
});
