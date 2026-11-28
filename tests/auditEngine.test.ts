import { readFileSync } from 'fs';
import { createPinia, setActivePinia } from 'pinia';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { computeDataHealthReport, getTransactionIssueBadges } from '../src/engine/auditEngine';
import { analyzeOptionsLedger } from '../src/engine/optionsEngine';
import { compareChronologicalAscending } from '../src/engine/sorting';
import { analyzeStockLedger } from '../src/engine/taxLots';
import { usePortfolioStore } from '../src/stores/portfolio';
import type { Transaction } from '../src/types/portfolio';

describe('Data Health Audit Engine & Unified Accounting Edge Cases', () => {
    const portfolio: Transaction[] = JSON.parse(
        readFileSync(resolve(__dirname, '../portfolio.json'), 'utf-8')
    );

    it('reports 100/100 health score on clean portfolio.json before option expiry dates', () => {
        const report = computeDataHealthReport(portfolio, {
            costBasisMethod: 'FIFO',
            referenceDate: '2026-09-15'
        });
        expect(report.healthScore).toBe(100);
        expect(report.totalIssues).toBe(0);
        expect(report.exactDuplicates.length).toBe(0);
        expect(report.nearDuplicates.length).toBe(0);
        expect(report.oversells.length).toBe(0);
        expect(report.orphanOptionCloses.length).toBe(0);
        expect(report.zeroCostTransfers.length).toBe(0);
        expect(report.staleExpiredOptions.length).toBe(0);
    });

    it('detects duplicates, oversells, orphan option closes, $0 buys, and past-expiry options', () => {
        const dirtyLedger: Transaction[] = [
            // Near-duplicate $0 transfer + priced transfer
            { id: 't1', date: '2024-01-02', assetType: 'Stock', ticker: 'PLTR', action: 'Buy', originalAction: 'Security Transfer', quantity: 10, price: 20 },
            { id: 't2', date: '2024-01-02', assetType: 'Stock', ticker: 'PLTR', action: 'Buy', originalAction: 'Security Transfer', quantity: 10, price: 0 },
            // Oversell (sell 50 when only 20 bought)
            { id: 't3', date: '2024-02-01', assetType: 'Stock', ticker: 'PLTR', action: 'Sell', quantity: 50, price: 25 },
            // Orphan option close (never opened)
            { id: 't4', date: '2024-03-01', assetType: 'Option', ticker: 'NVDA', action: 'Buy to Close', quantity: 1, price: 1.5, optionType: 'Put', strike: 100, expiration: '2024-03-15' },
            // Past-expiry open option
            { id: 't5', date: '2024-04-01', assetType: 'Option', ticker: 'AMD', action: 'Sell to Open', quantity: 1, price: 2.0, optionType: 'Put', strike: 150, expiration: '2024-04-19' }
        ];

        const report = computeDataHealthReport(dirtyLedger, { referenceDate: '2025-01-01' });
        expect(report.nearDuplicates.length).toBe(1);
        expect(report.zeroCostTransfers.length).toBe(1);
        expect(report.oversells.length).toBe(1);
        expect(report.orphanOptionCloses.length).toBe(1);
        expect(report.staleExpiredOptions.length).toBe(1);
        expect(report.healthScore).toBeLessThan(100);

        const badges = getTransactionIssueBadges(report);
        expect(badges['t2'].label).toBe('Near-Dup');
        expect(badges['t3'].label).toBe('Oversell');
        expect(badges['t4'].label).toBe('Orphan Close');
    });

    it('handles Stock Splits cleanly in AVG cost basis mode (matching FIFO total cost & shares)', () => {
        const splitTxs: Transaction[] = [
            { id: 'b1', date: '2024-01-10', assetType: 'Stock', ticker: 'NVDA', action: 'Buy', quantity: 4, price: 500, fee: 0 },
            // Even if statement carries a non-zero price on Stock Split row, AVG must ignore it
            { id: 'sp1', date: '2024-06-07', assetType: 'Stock', ticker: 'NVDA', action: 'Buy', originalAction: 'Stock Split', quantity: 36, price: 120.888, fee: 0 },
            { id: 's1', date: '2025-07-01', assetType: 'Stock', ticker: 'NVDA', action: 'Sell', quantity: 10, price: 140, fee: 0 }
        ];

        const fifo = analyzeStockLedger(splitTxs, {}, 'FIFO');
        const avg = analyzeStockLedger(splitTxs, {}, 'AVG');

        expect(avg.holdings[0].quantity).toBe(30);
        expect(Number(avg.holdings[0].totalCost.toFixed(2))).toBe(1500.00);
        expect(Number(avg.holdings[0].avgCost.toFixed(2))).toBe(50.00);
        expect(avg.holdings[0].quantity).toBe(fifo.holdings[0].quantity);
        expect(Number(avg.holdings[0].totalCost.toFixed(2))).toBe(Number(fifo.holdings[0].totalCost.toFixed(2)));
        expect(avg.realizedRecords[0].term).toBe('Long-Term');
        expect(fifo.realizedRecords[0].matchedLots?.length).toBe(1);
    });

    it('cleanly resets option state when re-opening a closed contract on the same day or flipping sides', () => {
        const txs: Transaction[] = [
            { id: 'o1', rawIndex: 3, importBatchId: 'b1', batchDirection: 'desc', date: '2026-08-17', assetType: 'Option', ticker: 'SOFI', action: 'Buy to Open', quantity: 2, price: 0.80, fee: 1.30, optionType: 'Call', strike: 19, expiration: '2026-09-18' },
            { id: 'o2', rawIndex: 2, importBatchId: 'b1', batchDirection: 'desc', date: '2026-08-17', assetType: 'Option', ticker: 'SOFI', action: 'Sell to Close', quantity: 2, price: 0.81, fee: 3.00, optionType: 'Call', strike: 19, expiration: '2026-09-18' },
            { id: 'o3', rawIndex: 1, importBatchId: 'b1', batchDirection: 'desc', date: '2026-08-17', assetType: 'Option', ticker: 'SOFI', action: 'Sell to Open', quantity: 2, price: 0.90, fee: 1.30, optionType: 'Call', strike: 19, expiration: '2026-09-18' }
        ];

        const analysis = analyzeOptionsLedger(txs);
        expect(analysis.anomalies.length).toBe(0);
        expect(analysis.realizedRecords.length).toBe(1);
        // Gross gain +$2, fees -$4.30 -> net profit -$2.30 -> returnPct must also be negative!
        expect(analysis.realizedRecords[0].profit).toBeLessThan(0);
        expect(analysis.realizedRecords[0].returnPct).toBeLessThan(0);
        expect(analysis.realizedRecords[0].strategy).toBe('Long Call');

        // Re-opened Short position must have clean avgCost without Long carryover
        expect(analysis.holdings.length).toBe(1);
        expect(analysis.holdings[0].positionType).toBe('Short');
        expect(analysis.holdings[0].quantity).toBe(2);
        expect(Number(analysis.holdings[0].totalCost.toFixed(2))).toBe(178.70); // 2 * 0.90 * 100 - 1.30
    });

    it('orders cross-batch same-day trades by action priority rather than unrelated rawIndex values', () => {
        const openFromBatch2: Transaction = {
            id: 'schwab_batch2_open',
            importBatchId: 'batch_2',
            batchDirection: 'desc',
            rawIndex: 1,
            date: '2026-08-17',
            assetType: 'Option',
            ticker: 'NVDA',
            action: 'Sell to Open',
            quantity: 1,
            price: 2.0,
            optionType: 'Put',
            strike: 120,
            expiration: '2026-08-21'
        };
        const closeFromBatch1: Transaction = {
            id: 'schwab_batch1_close',
            importBatchId: 'batch_1',
            batchDirection: 'desc',
            rawIndex: 50, // larger rawIndex in a different batch must NOT sort before Open!
            date: '2026-08-17',
            assetType: 'Option',
            ticker: 'NVDA',
            action: 'Buy to Close',
            quantity: 1,
            price: 1.0,
            optionType: 'Put',
            strike: 120,
            expiration: '2026-08-21'
        };

        const sorted = [closeFromBatch1, openFromBatch2].sort(compareChronologicalAscending);
        expect(sorted[0].action).toBe('Sell to Open');
        expect(sorted[1].action).toBe('Buy to Close');
    });

    it('preserves originalAction metadata on updateTransaction and supports Undo Snapshot in store', async () => {
        setActivePinia(createPinia());
        const store = usePortfolioStore();
        store.setTransactionsDirect([
            {
                id: 'split_1',
                date: '2024-06-07',
                assetType: 'Stock',
                ticker: 'NVDA',
                action: 'Buy',
                originalAction: 'Stock Split',
                rawIndex: 729,
                source: 'Schwab',
                quantity: 36,
                price: 0,
                fee: 0
            }
        ]);

        // Edit without passing originalAction/source explicitly -> store must preserve them
        await store.updateTransaction({
            id: 'split_1',
            date: '2024-06-07',
            assetType: 'Stock',
            ticker: 'NVDA',
            action: 'Buy',
            quantity: 36,
            price: 0,
            fee: 0
        });
        expect(store.transactions[0].originalAction).toBe('Stock Split');
        expect(store.transactions[0].source).toBe('Schwab');

        // Test bulk delete + undo snapshot restoration
        await store.deleteTransactionsBulk(['split_1'], 'Test remove');
        expect(store.transactions.length).toBe(0);
        expect(store.canUndo).toBe(true);

        await store.undoLastChange();
        expect(store.transactions.length).toBe(1);
        expect(store.transactions[0].id).toBe('split_1');
        expect(store.canUndo).toBe(false);
    });
});
