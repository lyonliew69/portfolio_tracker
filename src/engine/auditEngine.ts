import { findLedgerDuplicates } from '../parsers/deduplicator';
import type {
    CostBasisMethod,
    DataHealthReport,
    Transaction
} from '../types/portfolio';
import { analyzeOptionsLedger } from './optionsEngine';
import { resolveTicker } from './sorting';
import { analyzeStockLedger } from './taxLots';

export function computeDataHealthReport(
    transactions: Transaction[],
    options: {
        costBasisMethod?: CostBasisMethod;
        resolveTickerFn?: (ticker?: string | null) => string;
        referenceDate?: string; // YYYY-MM-DD (defaults to today)
    } = {}
): DataHealthReport {
    const costBasisMethod = options.costBasisMethod || 'FIFO';
    const resolveTickerFn = options.resolveTickerFn || resolveTicker;
    const todayStr = options.referenceDate || new Date().toISOString().split('T')[0];

    const { exactDuplicates, nearDuplicates } = findLedgerDuplicates(transactions, resolveTickerFn);
    const stockAnalysis = analyzeStockLedger(transactions, {}, costBasisMethod, t => resolveTickerFn(t));
    const optionsAnalysis = analyzeOptionsLedger(transactions, t => resolveTickerFn(t));

    const oversells = stockAnalysis.anomalies.filter(a => a.type === 'OVERSELL');
    const zeroCostTransfers = stockAnalysis.anomalies.filter(a => a.type === 'ZERO_COST_BUY');
    const orphanOptionCloses = optionsAnalysis.anomalies;

    const staleExpiredOptions = optionsAnalysis.holdings.filter(
        h => Boolean(h.expiration && /^\d{4}-\d{2}-\d{2}$/.test(h.expiration) && h.expiration < todayStr)
    );

    const errorCount = oversells.length +
        orphanOptionCloses.filter(a => a.severity === 'error').length +
        nearDuplicates.length;

    const warningCount = exactDuplicates.length +
        zeroCostTransfers.length +
        orphanOptionCloses.filter(a => a.severity === 'warning').length +
        staleExpiredOptions.length;

    const totalIssues = exactDuplicates.length +
        nearDuplicates.length +
        oversells.length +
        orphanOptionCloses.length +
        zeroCostTransfers.length +
        staleExpiredOptions.length;

    const penalty = errorCount * 15 + warningCount * 5;
    const healthScore = Math.max(0, Math.min(100, 100 - penalty));

    return {
        healthScore,
        totalIssues,
        exactDuplicates,
        nearDuplicates,
        oversells,
        orphanOptionCloses,
        zeroCostTransfers,
        staleExpiredOptions
    };
}

export function getTransactionIssueBadges(
    report: DataHealthReport
): Record<string, { severity: 'error' | 'warning'; label: string; detail: string }> {
    const map: Record<string, { severity: 'error' | 'warning'; label: string; detail: string }> = {};

    const setBadge = (id: string | number, severity: 'error' | 'warning', label: string, detail: string) => {
        const key = String(id);
        const existing = map[key];
        // Keep highest severity
        if (!existing || (existing.severity === 'warning' && severity === 'error')) {
            map[key] = { severity, label, detail };
        }
    };

    report.exactDuplicates.forEach(group => {
        group.transactions.forEach(tx => {
            setBadge(tx.id, 'warning', 'Duplicate', group.reason);
        });
    });

    report.nearDuplicates.forEach(group => {
        group.transactions.forEach(tx => {
            setBadge(tx.id, 'error', 'Near-Dup', group.reason);
        });
    });

    report.zeroCostTransfers.forEach(a => {
        setBadge(a.transactionId, 'warning', '$0 Basis', a.message);
    });

    report.oversells.forEach(a => {
        setBadge(a.transactionId, 'error', 'Oversell', a.message);
    });

    report.orphanOptionCloses.forEach(a => {
        setBadge(a.transactionId, a.severity, a.type === 'WRONG_OPTION_SIDE' ? 'Side Mismatch' : 'Orphan Close', a.message);
    });

    return map;
}
