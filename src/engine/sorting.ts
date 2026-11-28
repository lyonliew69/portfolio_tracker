import type { Transaction, TransactionAction } from '../types/portfolio';

export function resolveTicker(ticker?: string | null): string {
    return (ticker || '').trim().toUpperCase();
}

export function getActionPriority(act: TransactionAction | string, originalAction?: string): number {
    if (originalAction === 'Stock Split' || act === 'Stock Split') {
        return 1.5;
    }
    // Inbound / Opening actions must precede Outbound / Closing actions on the same day
    if (['Buy', 'Buy to Open', 'Sell to Open', 'Security Transfer'].includes(act)) {
        return 1;
    }
    if (['Sell', 'Sell to Close', 'Buy to Close', 'Expire', 'Expired', 'Assigned', 'Exchange or Exercise'].includes(act)) {
        return 2;
    }
    return 3;
}

function compareDateStrings(aDate?: string, bDate?: string): number {
    const a = (aDate || '').trim();
    const b = (bDate || '').trim();
    if (a === b) return 0;
    // Fast, timezone-safe compare for ISO YYYY-MM-DD dates
    if (/^\d{4}-\d{2}-\d{2}$/.test(a) && /^\d{4}-\d{2}-\d{2}$/.test(b)) {
        return a < b ? -1 : 1;
    }
    return new Date(a).getTime() - new Date(b).getTime();
}

function getLegacyBatchPrefix(id: string | number): string | null {
    if (typeof id !== 'string') return null;
    const match = id.match(/^(schwab|ibkr)_/);
    return match ? match[1] : null;
}

export function compareChronologicalAscending(a: Transaction, b: Transaction): number {
    const dDiff = compareDateStrings(a.date, b.date);
    if (dDiff !== 0) return dDiff;

    if (a.time && b.time) {
        const tDiff = a.time.localeCompare(b.time);
        if (tDiff !== 0) return tDiff;
    }

    // Only compare rawIndex when both rows belong to the same import batch
    if (a.rawIndex !== undefined && b.rawIndex !== undefined) {
        if (a.importBatchId && b.importBatchId && a.importBatchId === b.importBatchId) {
            const dir = a.batchDirection || b.batchDirection || 'desc';
            const idxDiff = dir === 'asc' ? (a.rawIndex - b.rawIndex) : (b.rawIndex - a.rawIndex);
            if (idxDiff !== 0) return idxDiff;
        } else if (!a.importBatchId && !b.importBatchId) {
            // Backwards compatibility for legacy imports without importBatchId
            const prefA = getLegacyBatchPrefix(a.id);
            const prefB = getLegacyBatchPrefix(b.id);
            if (prefA && prefA === prefB) {
                const idxDiff = prefA === 'ibkr' ? (a.rawIndex - b.rawIndex) : (b.rawIndex - a.rawIndex);
                if (idxDiff !== 0) return idxDiff;
            }
        }
    }

    // Legacy ID numeric suffix tie-break ONLY when neither has importBatchId and both share the same legacy prefix
    if (!a.importBatchId && !b.importBatchId) {
        const prefA = getLegacyBatchPrefix(a.id);
        const prefB = getLegacyBatchPrefix(b.id);
        if (prefA && prefA === prefB) {
            const matchA = typeof a.id === 'string' ? a.id.match(/_(\d+)$/) : null;
            const matchB = typeof b.id === 'string' ? b.id.match(/_(\d+)$/) : null;
            if (matchA && matchB) {
                const diff = prefA === 'ibkr'
                    ? (parseInt(matchA[1], 10) - parseInt(matchB[1], 10))
                    : (parseInt(matchB[1], 10) - parseInt(matchA[1], 10));
                if (diff !== 0) return diff;
            }
        }
    }

    const pDiff = getActionPriority(a.action, a.originalAction) - getActionPriority(b.action, b.originalAction);
    if (pDiff !== 0) return pDiff;

    if (typeof a.id === 'number' && typeof b.id === 'number') {
        return a.id - b.id;
    }

    return String(a.id || '').localeCompare(String(b.id || ''));
}

export function compareChronologicalDescending(a: Transaction, b: Transaction): number {
    return compareChronologicalAscending(b, a);
}
