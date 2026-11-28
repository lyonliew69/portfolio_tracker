import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import {
    analyzeDeduplication,
    applyDeduplicationDecisions,
    findLedgerDuplicates
} from '../src/parsers/deduplicator';
import { parseSchwabContent } from '../src/parsers/schwabParser';
import type { Transaction } from '../src/types/portfolio';

describe('Smart 3-Way Deduplicator & Schwab Re-Import Protection', () => {
    const portfolioPath = resolve(__dirname, '../portfolio.json');
    const schwabJsonPath = resolve(__dirname, '../Individual_XXX347_Transactions_20260905-005020.json');

    it('hydrates existing Security Transfer prices and detects SPLG -> SPYM rename on real Schwab re-import', () => {
        if (!existsSync(portfolioPath) || !existsSync(schwabJsonPath)) return;

        const existing: Transaction[] = JSON.parse(readFileSync(portfolioPath, 'utf-8'));
        const schwabContent = readFileSync(schwabJsonPath, 'utf-8');

        // 1. Parse WITHOUT alias configured, WITH existingTransactions hydration
        const parsedNoAlias = parseSchwabContent(schwabContent, 'Individual_XXX347_Transactions_20260905-005020.json', {
            existingTransactions: existing
        });

        const analysisNoAlias = analyzeDeduplication(existing, parsedNoAlias.transactions);

        // Zero $0 Security Transfer stock duplicates should appear in newTrades
        const zeroTransferNew = analysisNoAlias.newTrades.filter(
            t => t.assetType === 'Stock' && t.originalAction === 'Security Transfer'
        );
        expect(zeroTransferNew.length).toBe(0);

        // Ticker rename suggestion should automatically catch SPLG -> SPYM
        const splgSuggestion = analysisNoAlias.aliasSuggestions.find(s => s.from === 'SPLG' && s.to === 'SPYM');
        expect(splgSuggestion).toBeDefined();
        expect(splgSuggestion!.matchedCount).toBeGreaterThanOrEqual(10);

        // 2. Now re-parse WITH SPLG -> SPYM alias active
        const resolveWithAlias = (s?: string | null) => {
            const up = (s || '').trim().toUpperCase();
            return up === 'SPLG' ? 'SPYM' : up;
        };
        const parsedWithAlias = parseSchwabContent(schwabContent, 'Individual_XXX347_Transactions_20260905-005020.json', {
            existingTransactions: existing,
            resolveTickerFn: resolveWithAlias
        });

        const analysisWithAlias = analyzeDeduplication(existing, parsedWithAlias.transactions, {
            resolveTickerFn: resolveWithAlias
        });

        // ZERO stock duplicates should be added at all!
        const newStocks = analysisWithAlias.newTrades.filter(t => t.assetType === 'Stock');
        expect(newStocks.length).toBe(0);
    });

    it('flags unhydrated $0 Security Transfers as TRANSFER_PRICE_DIFF conflicts defaulting to skip', () => {
        if (!existsSync(portfolioPath) || !existsSync(schwabJsonPath)) return;

        const existing: Transaction[] = JSON.parse(readFileSync(portfolioPath, 'utf-8'));
        const schwabContent = readFileSync(schwabJsonPath, 'utf-8');

        // Deliberately parse WITHOUT existingTransactions so incoming transfers have price = 0
        const parsedRaw = parseSchwabContent(schwabContent, 'report.json');
        const analysis = analyzeDeduplication(existing, parsedRaw.transactions);

        const transferConflicts = analysis.conflicts.filter(c => c.reason === 'TRANSFER_PRICE_DIFF');
        expect(transferConflicts.length).toBe(7);
        transferConflicts.forEach(c => {
            expect(c.defaultResolution).toBe('skip');
            expect(c.existing.price).toBeGreaterThan(0);
            expect(c.incoming.price).toBe(0);
        });

        // Default merge must NOT add any of those 7 $0 transfers
        const result = applyDeduplicationDecisions(existing, analysis);
        const addedTransfers = result.merged.slice(existing.length).filter(
            t => t.assetType === 'Stock' && t.originalAction === 'Security Transfer'
        );
        expect(addedTransfers.length).toBe(0);
    });

    it('normalizes option settle actions (Assigned vs Expire), strike formats, and half-cent rounding', () => {
        const existing: Transaction[] = [
            {
                id: 'manual_1',
                date: '2025-04-08',
                assetType: 'Stock',
                ticker: 'SPYM',
                action: 'Buy',
                quantity: 2,
                price: 61.30,
                fee: 0
            },
            {
                id: 'manual_opt_1',
                date: '2025-05-16',
                assetType: 'Option',
                ticker: 'SOFI',
                action: 'Assigned',
                quantity: 1,
                price: 0,
                fee: 0,
                optionType: 'Put',
                strike: '15.00',
                expiration: '2025-05-16'
            }
        ];

        const incoming: Transaction[] = [
            {
                id: 'schwab_1',
                date: '2025-04-08',
                assetType: 'Stock',
                ticker: 'SPYM',
                action: 'Buy',
                quantity: 2,
                price: 61.299, // within 0.005 rounding tolerance
                fee: 0
            },
            {
                id: 'schwab_opt_1',
                date: '2025-05-16',
                assetType: 'Option',
                ticker: 'SOFI',
                action: 'Expire',
                originalAction: 'Assigned',
                quantity: 1,
                price: 0,
                fee: 0,
                optionType: 'Put',
                strike: 15, // numeric vs string "15.00"
                expiration: '2025-05-16'
            }
        ];

        const analysis = analyzeDeduplication(existing, incoming);
        expect(analysis.newTrades.length).toBe(0);
        expect(analysis.exactDuplicates.length).toBe(2);
        expect(analysis.conflicts.length).toBe(0);
    });

    it('supports skip, replace, and import_new conflict resolutions', () => {
        const existing: Transaction[] = [
            {
                id: 'ex_1',
                date: '2025-01-10',
                assetType: 'Stock',
                ticker: 'NVDA',
                action: 'Buy',
                quantity: 10,
                price: 120.00,
                fee: 0
            }
        ];
        const incoming: Transaction[] = [
            {
                id: 'in_1',
                date: '2025-01-10',
                assetType: 'Stock',
                ticker: 'NVDA',
                action: 'Buy',
                quantity: 10,
                price: 121.50,
                fee: 1.00
            }
        ];

        const analysis = analyzeDeduplication(existing, incoming);
        expect(analysis.conflicts.length).toBe(1);
        const cid = analysis.conflicts[0].id;

        const skipped = applyDeduplicationDecisions(existing, analysis, { [cid]: 'skip' });
        expect(skipped.merged.length).toBe(1);
        expect(skipped.merged[0].price).toBe(120.00);

        const replaced = applyDeduplicationDecisions(existing, analysis, { [cid]: 'replace' });
        expect(replaced.merged.length).toBe(1);
        expect(replaced.replacedCount).toBe(1);
        expect(replaced.merged[0].price).toBe(121.50);
        expect(replaced.merged[0].id).toBe('ex_1');

        const importedNew = applyDeduplicationDecisions(existing, analysis, { [cid]: 'import_new' });
        expect(importedNew.merged.length).toBe(2);
        expect(importedNew.addedCount).toBe(1);
    });

    it('detects existing exact and near duplicates inside a ledger and recommends keeping priced record', () => {
        const txs: Transaction[] = [
            {
                id: 'good_xfer',
                date: '2023-12-13',
                assetType: 'Stock',
                ticker: 'NVDA',
                action: 'Buy',
                originalAction: 'Security Transfer',
                quantity: 3,
                price: 480,
                fee: 0
            },
            {
                id: 'bad_zero_xfer',
                date: '2023-12-13',
                assetType: 'Stock',
                ticker: 'NVDA',
                action: 'Buy',
                originalAction: 'Security Transfer',
                quantity: 3,
                price: 0,
                fee: 0
            },
            {
                id: 'dup_a',
                date: '2025-02-01',
                assetType: 'Stock',
                ticker: 'AAPL',
                action: 'Buy',
                quantity: 5,
                price: 200,
                fee: 0
            },
            {
                id: 'dup_b',
                date: '2025-02-01',
                assetType: 'Stock',
                ticker: 'AAPL',
                action: 'Buy',
                quantity: 5,
                price: 200,
                fee: 0
            }
        ];

        const { exactDuplicates, nearDuplicates } = findLedgerDuplicates(txs);
        expect(nearDuplicates.length).toBe(1);
        expect(nearDuplicates[0].recommendedKeepId).toBe('good_xfer');
        expect(exactDuplicates.length).toBe(1);
    });
});
