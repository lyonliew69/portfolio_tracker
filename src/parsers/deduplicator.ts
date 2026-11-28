import { resolveTicker } from '../engine/sorting';
import type {
    ConflictReason,
    ConflictResolution,
    DeduplicationAnalysis,
    DeduplicationConflict,
    DuplicateGroup,
    TickerAliasSuggestion,
    Transaction
} from '../types/portfolio';

const PRICE_EPSILON = 0.005; // Half-cent tolerance for broker rounding (e.g. 61.299 vs 61.30)
const QTY_EPSILON = 0.0001;

const OPTION_SETTLE_ACTIONS = new Set([
    'Expire',
    'Expired',
    'Assigned',
    'Exchange or Exercise'
]);

export function normalizeStrikeForDedup(strike?: number | string | null): string {
    if (strike === null || strike === undefined || strike === '') return '';
    const num = parseFloat(String(strike));
    return isNaN(num) ? String(strike).trim().toUpperCase() : num.toFixed(4);
}

export function normalizeOptionTypeForDedup(optType?: string | null): string {
    const raw = (optType || '').trim().toUpperCase();
    if (raw === 'C' || raw === 'CALL') return 'CALL';
    if (raw === 'P' || raw === 'PUT') return 'PUT';
    return raw;
}

export function normalizeActionForDedup(action: string, assetType: string): string {
    const act = (action || '').trim();
    if (assetType === 'Option' || assetType === 'Spread') {
        if (OPTION_SETTLE_ACTIONS.has(act)) return 'OPTION_SETTLE';
    }
    return act;
}

export function normalizeActionSide(action: string, assetType: string): string {
    const act = (action || '').trim();
    if (assetType === 'Stock') {
        if (act === 'Buy' || act === 'Security Transfer' || act === 'Stock Split') return 'STOCK_IN';
        if (act === 'Sell') return 'STOCK_OUT';
        return act.toUpperCase();
    }
    if (act === 'Buy to Open' || act === 'Security Transfer') return 'OPT_LONG_OPEN';
    if (act === 'Sell to Open') return 'OPT_SHORT_OPEN';
    if (act === 'Buy to Close' || act === 'Sell to Close' || OPTION_SETTLE_ACTIONS.has(act)) {
        return 'OPT_CLOSE';
    }
    return act.toUpperCase();
}

function isSecurityTransfer(t: Transaction): boolean {
    return t.originalAction === 'Security Transfer' || t.action === 'Security Transfer';
}

function isStockSplit(t: Transaction): boolean {
    return t.originalAction === 'Stock Split' || t.action === 'Stock Split';
}

export function getTransactionSignature(
    t: Transaction,
    resolveTickerFn: (ticker?: string | null) => string = resolveTicker
): string {
    const qty = Number(t.quantity || 0).toFixed(4);
    const prc = Number(t.price || 0).toFixed(4);
    const ticker = resolveTickerFn(t.ticker);
    const normAct = normalizeActionForDedup(t.action, t.assetType);

    if (t.assetType === 'Stock') {
        return `STOCK_${t.date}_${ticker}_${normAct}_${qty}_${prc}`;
    } else if (t.assetType === 'Option') {
        const optType = normalizeOptionTypeForDedup(t.optionType);
        const strike = normalizeStrikeForDedup(t.strike);
        return `OPTION_${t.date}_${ticker}_${normAct}_${optType}_${strike}_${t.expiration || ''}_${qty}_${prc}`;
    } else {
        return `SPREAD_${t.date}_${ticker}_${normAct}_${(t.strategyName || '').trim().toUpperCase()}_${qty}_${prc}`;
    }
}

export function getLooseTransactionKey(
    t: Transaction,
    resolveTickerFn: (ticker?: string | null) => string = resolveTicker
): string {
    const qty = Number(t.quantity || 0).toFixed(4);
    const ticker = resolveTickerFn(t.ticker);
    const side = normalizeActionSide(t.action, t.assetType);

    if (t.assetType === 'Stock') {
        return `STOCK_${t.date}_${ticker}_${side}_${qty}`;
    } else if (t.assetType === 'Option') {
        const optType = normalizeOptionTypeForDedup(t.optionType);
        const strike = normalizeStrikeForDedup(t.strike);
        return `OPTION_${t.date}_${ticker}_${optType}_${strike}_${t.expiration || ''}_${side}_${qty}`;
    } else {
        return `SPREAD_${t.date}_${ticker}_${(t.strategyName || '').trim().toUpperCase()}_${side}_${qty}`;
    }
}

function getTickerAgnosticKey(t: Transaction): string {
    const qty = Number(t.quantity || 0).toFixed(4);
    const prc = Number(t.price || 0).toFixed(2);
    const normAct = normalizeActionForDedup(t.action, t.assetType);
    if (t.assetType === 'Stock') {
        return `STOCK_${t.date}_${normAct}_${qty}_${prc}`;
    } else if (t.assetType === 'Option') {
        const optType = normalizeOptionTypeForDedup(t.optionType);
        const strike = normalizeStrikeForDedup(t.strike);
        return `OPTION_${t.date}_${normAct}_${optType}_${strike}_${t.expiration || ''}_${qty}_${prc}`;
    }
    return `SPREAD_${t.date}_${normAct}_${(t.strategyName || '').trim().toUpperCase()}_${qty}_${prc}`;
}

function detectTickerAliasSuggestions(
    existing: Transaction[],
    unmatchedIncoming: Transaction[],
    resolveTickerFn: (ticker?: string | null) => string
): TickerAliasSuggestion[] {
    const existingTickers = new Set(existing.map(t => resolveTickerFn(t.ticker)));
    const existingByAgnostic = new Map<string, Transaction[]>();

    existing.forEach(t => {
        if ((t.price || 0) <= 0 && t.assetType === 'Stock') return; // Avoid noisy $0 matches
        const k = getTickerAgnosticKey(t);
        const arr = existingByAgnostic.get(k) || [];
        arr.push(t);
        existingByAgnostic.set(k, arr);
    });

    // Count candidate mappings (incomingTicker -> existingTicker)
    const pairMatches = new Map<string, { from: string; to: string; dates: Set<string>; count: number }>();

    unmatchedIncoming.forEach(inc => {
        const inTicker = resolveTickerFn(inc.ticker);
        // Only suggest rename if incoming ticker does not already exist in ledger
        if (!inTicker || existingTickers.has(inTicker)) return;
        if ((inc.price || 0) <= 0 && inc.assetType === 'Stock') return;

        const k = getTickerAgnosticKey(inc);
        const candidates = existingByAgnostic.get(k);
        if (!candidates || candidates.length === 0) return;

        // Deduplicate candidate tickers on this incoming row
        const matchedTickers = new Set(candidates.map(c => resolveTickerFn(c.ticker)));
        matchedTickers.forEach(exTicker => {
            if (exTicker === inTicker) return;
            const pairKey = `${inTicker}->${exTicker}`;
            if (!pairMatches.has(pairKey)) {
                pairMatches.set(pairKey, { from: inTicker, to: exTicker, dates: new Set(), count: 0 });
            }
            const entry = pairMatches.get(pairKey)!;
            entry.count += 1;
            if (inc.date) entry.dates.add(inc.date);
        });
    });

    const suggestions: TickerAliasSuggestion[] = [];
    pairMatches.forEach(entry => {
        // Require at least 2 matching trades across dates/orders, or 1 option contract with exact strike+expiry+price
        if (entry.count >= 2) {
            suggestions.push({
                from: entry.from,
                to: entry.to,
                matchedCount: entry.count,
                sampleDates: Array.from(entry.dates).sort().slice(0, 3)
            });
        }
    });

    return suggestions.sort((a, b) => b.matchedCount - a.matchedCount);
}

export function analyzeDeduplication(
    existing: Transaction[],
    incoming: Transaction[],
    options: {
        resolveTickerFn?: (ticker?: string | null) => string;
    } = {}
): DeduplicationAnalysis {
    const resolveTickerFn = options.resolveTickerFn || resolveTicker;

    // Build multiset pool of existing transactions indexed by loose key
    const existingPool = existing.map((tx, idx) => ({
        tx,
        idx,
        looseKey: getLooseTransactionKey(tx, resolveTickerFn),
        normAction: normalizeActionForDedup(tx.action, tx.assetType),
        consumed: false
    }));

    const poolByLooseKey = new Map<string, typeof existingPool>();
    existingPool.forEach(entry => {
        const list = poolByLooseKey.get(entry.looseKey) || [];
        list.push(entry);
        poolByLooseKey.set(entry.looseKey, list);
    });

    const exactDuplicates: Transaction[] = [];
    const remainingAfterExact: Transaction[] = [];

    // Pass 1: Exact normalized match (within half-cent price tolerance)
    incoming.forEach(tx => {
        const looseKey = getLooseTransactionKey(tx, resolveTickerFn);
        const normAction = normalizeActionForDedup(tx.action, tx.assetType);
        const candidates = poolByLooseKey.get(looseKey);

        let matched = false;
        if (candidates) {
            for (const cand of candidates) {
                if (cand.consumed) continue;
                const sameNormAction = cand.normAction === normAction;
                const samePrice = Math.abs(Number(cand.tx.price || 0) - Number(tx.price || 0)) <= PRICE_EPSILON;
                const sameSplitStatus = isStockSplit(cand.tx) === isStockSplit(tx);

                if (sameNormAction && samePrice && sameSplitStatus) {
                    cand.consumed = true;
                    exactDuplicates.push(tx);
                    matched = true;
                    break;
                }
            }
        }

        if (!matched) {
            remainingAfterExact.push(tx);
        }
    });

    // Pass 2: Near-duplicate / conflict detection on same looseKey (same date, resolved ticker/contract, side, qty)
    const conflicts: DeduplicationConflict[] = [];
    const newTrades: Transaction[] = [];

    remainingAfterExact.forEach((tx, idx) => {
        const looseKey = getLooseTransactionKey(tx, resolveTickerFn);
        const normAction = normalizeActionForDedup(tx.action, tx.assetType);
        const candidates = poolByLooseKey.get(looseKey);

        let conflictMatch: (typeof existingPool)[number] | null = null;
        if (candidates) {
            const available = candidates.filter(c => !c.consumed && isStockSplit(c.tx) === isStockSplit(tx));
            if (available.length > 0) {
                if (isSecurityTransfer(tx)) {
                    conflictMatch = available.find(c => isSecurityTransfer(c.tx)) || available[0];
                } else {
                    const eligible = available.filter(c => {
                        if (isSecurityTransfer(c.tx)) return true;
                        if (c.normAction !== normAction || c.tx.action !== tx.action) return true;
                        const pDiff = Math.abs((c.tx.price || 0) - (tx.price || 0));
                        const refPrice = Math.max(Math.abs(c.tx.price || 0), Math.abs(tx.price || 0));
                        // Flag close price edits (within $0.50 or 2%) as conflicts; widely different prices on same day are separate fills
                        return pDiff <= Math.max(0.5, refPrice * 0.02);
                    });
                    if (eligible.length > 0) {
                        eligible.sort(
                            (a, b) =>
                                Math.abs((a.tx.price || 0) - (tx.price || 0)) -
                                Math.abs((b.tx.price || 0) - (tx.price || 0))
                        );
                        conflictMatch = eligible[0];
                    }
                }
            }
        }

        if (conflictMatch) {
            conflictMatch.consumed = true;
            const ex = conflictMatch.tx;
            let reason: ConflictReason = 'PRICE_OR_FEE_DIFF';
            let summary = '';

            if (isSecurityTransfer(tx) || isSecurityTransfer(ex)) {
                reason = 'TRANSFER_PRICE_DIFF';
                summary = `Transfer already exists at $${Number(ex.price || 0).toFixed(2)} (incoming: $${Number(tx.price || 0).toFixed(2)})`;
            } else if (conflictMatch.normAction !== normAction || ex.action !== tx.action) {
                reason = 'ACTION_DRIFT';
                summary = `Existing "${ex.action}" ($${Number(ex.price || 0).toFixed(2)}) vs incoming "${tx.action}" ($${Number(tx.price || 0).toFixed(2)})`;
            } else {
                reason = 'PRICE_OR_FEE_DIFF';
                summary = `Same date, ticker & qty exists at $${Number(ex.price || 0).toFixed(2)} vs incoming $${Number(tx.price || 0).toFixed(2)}`;
            }

            conflicts.push({
                id: `conflict_${idx}_${tx.id}`,
                incoming: tx,
                existing: ex,
                reason,
                summary,
                defaultResolution: 'skip'
            });
        } else {
            newTrades.push(tx);
        }
    });

    const aliasSuggestions = detectTickerAliasSuggestions(existing, newTrades, resolveTickerFn);

    return {
        newTrades,
        exactDuplicates,
        conflicts,
        aliasSuggestions,
        merged: [...existing, ...newTrades],
        added: newTrades,
        duplicates: [...exactDuplicates, ...conflicts.map(c => c.incoming)],
        addedCount: newTrades.length,
        duplicateCount: exactDuplicates.length + conflicts.length,
        conflictCount: conflicts.length
    };
}

export function applyDeduplicationDecisions(
    existing: Transaction[],
    analysis: DeduplicationAnalysis,
    decisions: Record<string, ConflictResolution> = {}
): {
    merged: Transaction[];
    addedCount: number;
    replacedCount: number;
    skippedCount: number;
} {
    const nextExisting = [...existing];
    const extraAdditions: Transaction[] = [];
    let replacedCount = 0;
    let skippedCount = analysis.exactDuplicates.length;

    analysis.conflicts.forEach(conflict => {
        const res = decisions[conflict.id] || conflict.defaultResolution || 'skip';
        if (res === 'replace') {
            const idx = nextExisting.findIndex(t => t.id === conflict.existing.id);
            if (idx !== -1) {
                nextExisting[idx] = {
                    ...conflict.incoming,
                    id: conflict.existing.id
                };
                replacedCount++;
            } else {
                extraAdditions.push(conflict.incoming);
            }
        } else if (res === 'import_new') {
            extraAdditions.push(conflict.incoming);
        } else {
            skippedCount++;
        }
    });

    const allAdditions = [...analysis.newTrades, ...extraAdditions];
    return {
        merged: [...nextExisting, ...allAdditions],
        addedCount: allAdditions.length,
        replacedCount,
        skippedCount
    };
}

export function mergeWithMultisetDeduplication(
    existing: Transaction[],
    incoming: Transaction[],
    options: {
        resolveTickerFn?: (ticker?: string | null) => string;
    } = {}
): DeduplicationAnalysis {
    return analyzeDeduplication(existing, incoming, options);
}

function scoreTransactionCompleteness(t: Transaction): number {
    let score = 0;
    if ((t.price || 0) > 0) score += 10;
    if ((t.fee || 0) > 0) score += 2;
    if (t.originalAction) score += 2;
    if (t.time) score += 1;
    if (t.notes) score += 1;
    return score;
}

export function findLedgerDuplicates(
    transactions: Transaction[],
    resolveTickerFn: (ticker?: string | null) => string = resolveTicker
): {
    exactDuplicates: DuplicateGroup[];
    nearDuplicates: DuplicateGroup[];
} {
    const byLooseKey = new Map<string, Transaction[]>();

    transactions.forEach(tx => {
        const k = getLooseTransactionKey(tx, resolveTickerFn);
        const arr = byLooseKey.get(k) || [];
        arr.push(tx);
        byLooseKey.set(k, arr);
    });

    const exactDuplicates: DuplicateGroup[] = [];
    const nearDuplicates: DuplicateGroup[] = [];

    byLooseKey.forEach((group, looseKey) => {
        if (group.length < 2) return;

        // Separate stock splits from normal buys on the same day if they somehow collided
        const splitSubgroups = new Map<string, Transaction[]>();
        group.forEach(tx => {
            const subKey = `${looseKey}_${isStockSplit(tx) ? 'SPLIT' : 'REG'}`;
            const arr = splitSubgroups.get(subKey) || [];
            arr.push(tx);
            splitSubgroups.set(subKey, arr);
        });

        splitSubgroups.forEach((subGroup, subKey) => {
            if (subGroup.length < 2) return;

            // Check if all rows in subgroup have matching canonical action & price within tolerance
            const first = subGroup[0];
            const firstNormAct = normalizeActionForDedup(first.action, first.assetType);
            const allExact = subGroup.every(
                t =>
                    normalizeActionForDedup(t.action, t.assetType) === firstNormAct &&
                    Math.abs((t.price || 0) - (first.price || 0)) <= PRICE_EPSILON &&
                    Math.abs((t.quantity || 0) - (first.quantity || 0)) <= QTY_EPSILON
            );

            // Pick recommended record to keep (highest completeness score: non-zero price, fee, metadata)
            const sortedByQuality = [...subGroup].sort(
                (a, b) => scoreTransactionCompleteness(b) - scoreTransactionCompleteness(a)
            );
            const recommendedKeepId = sortedByQuality[0].id;

            if (allExact) {
                exactDuplicates.push({
                    id: `dup_exact_${subKey}`,
                    kind: 'exact',
                    signature: subKey,
                    reason: `${subGroup.length} identical ${first.assetType.toLowerCase()} records on ${first.date} (${resolveTickerFn(first.ticker)}, qty ${first.quantity} @ $${Number(first.price || 0).toFixed(2)})`,
                    transactions: subGroup,
                    recommendedKeepId
                });
            } else {
                // Only flag as a near-duplicate in an existing ledger if there is strong duplicate evidence:
                // (1) a $0 transfer/buy alongside a priced entry, (2) a Security Transfer duplication, or
                // (3) differing actions on the same side/contract/date (e.g. Expire + Assigned).
                // Legitimate same-day DCA / partial fills at different prices are NOT flagged as duplicates.
                const hasTransfer = subGroup.some(t => isSecurityTransfer(t));
                const hasZeroNonSplit = subGroup.some(t => !isStockSplit(t) && (t.price || 0) === 0);
                const distinctActions = new Set(subGroup.map(t => t.action));
                const hasActionDrift = distinctActions.size > 1;

                if (hasTransfer || hasZeroNonSplit || hasActionDrift) {
                    const hasZeroTransfer = subGroup.some(t => isSecurityTransfer(t) && (t.price || 0) === 0);
                    const prices = subGroup.map(t => `$${Number(t.price || 0).toFixed(2)}`).join(' vs ');
                    nearDuplicates.push({
                        id: `dup_near_${subKey}`,
                        kind: 'near',
                        signature: subKey,
                        reason: hasZeroTransfer
                            ? `Duplicate Security Transfer detected (${prices}) — likely from re-importing Schwab/IBKR file`
                            : hasActionDrift
                                ? `Conflicting actions (${Array.from(distinctActions).join(' vs ')}) on ${first.date} for ${resolveTickerFn(first.ticker)} qty ${first.quantity}`
                                : `Same date, ticker & qty (${first.quantity}) with $0 cost basis conflict (${prices})`,
                        transactions: subGroup,
                        recommendedKeepId
                    });
                }
            }
        });
    });

    return { exactDuplicates, nearDuplicates };
}
