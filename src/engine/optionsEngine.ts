import type {
    AccountingAnomaly,
    AssetType,
    OpenOptionsSummary,
    OptionHolding,
    OptionStrategyType,
    OptionType,
    RealizedOptionRecord,
    Transaction
} from '../types/portfolio';
import { compareChronologicalAscending, resolveTicker } from './sorting';

export interface OptionsLedgerAnalysis {
    holdings: OptionHolding[];
    realizedRecords: RealizedOptionRecord[];
    anomalies: AccountingAnomaly[];
}

function diffDays(fromDate?: string | null, toDate?: string | null): number | undefined {
    if (!fromDate || !toDate) return undefined;
    const t1 = Date.parse(fromDate);
    const t2 = Date.parse(toDate);
    if (isNaN(t1) || isNaN(t2)) return undefined;
    return Math.max(0, Math.round((t2 - t1) / 86400000));
}

export function classifyOptionStrategy(
    assetType: AssetType,
    optionType: OptionType | '' | null | undefined,
    positionType: 'Long' | 'Short'
): OptionStrategyType {
    if (assetType === 'Spread') return 'Spread';
    if (positionType === 'Short') {
        return optionType === 'Put' ? 'Short Put' : 'Short Call';
    }
    return optionType === 'Put' ? 'Long Put' : 'Long Call';
}

export function getTrackingKey(
    tx: Transaction,
    resolveTickerFn: (t: string) => string = resolveTicker
): string {
    const ticker = resolveTickerFn(tx.ticker);
    if (tx.assetType === 'Stock') return ticker;
    if (tx.assetType === 'Option') {
        const strike = tx.strike !== null && tx.strike !== undefined && !isNaN(Number(tx.strike))
            ? parseFloat(String(tx.strike))
            : '';
        return `${ticker}_OPT_${(tx.optionType || '').toUpperCase()}_${strike}_${tx.expiration}`;
    }
    return `${ticker}_SPREAD_${(tx.strategyName || '').toUpperCase().trim()}`;
}

const SETTLE_ACTIONS = new Set(['Expire', 'Expired', 'Assigned', 'Exchange or Exercise']);

export function analyzeOptionsLedger(
    transactions: Transaction[],
    resolveTickerFn: (t: string) => string = resolveTicker
): OptionsLedgerAnalysis {
    const openMap: Record<string, OptionHolding> = {};
    const realizedRecords: RealizedOptionRecord[] = [];
    const anomalies: AccountingAnomaly[] = [];

    const chronTransactions = [...transactions]
        .filter(tx => tx.assetType === 'Option' || tx.assetType === 'Spread')
        .sort(compareChronologicalAscending);

    chronTransactions.forEach(tx => {
        const key = getTrackingKey(tx, resolveTickerFn);
        const symbol = resolveTickerFn(tx.ticker);
        const existing = openMap[key];

        if (tx.action === 'Buy to Open') {
            if (existing && existing.positionType === 'Short' && existing.quantity > 0.0001) {
                anomalies.push({
                    id: `anom_opt_side_${tx.id}`,
                    type: 'WRONG_OPTION_SIDE',
                    severity: 'warning',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `Buy to Open on ${symbol} (${tx.optionType} $${tx.strike} ${tx.expiration}) while ${existing.quantity} Short contract(s) were still open`
                });
            }

            if (!existing) {
                const totalCost = (tx.quantity * tx.price * 100) + (tx.fee || 0);
                openMap[key] = {
                    key,
                    symbol,
                    assetType: tx.assetType,
                    optionType: tx.optionType || null,
                    strike: tx.strike ?? null,
                    expiration: tx.expiration ?? null,
                    strategyName: tx.strategyName ?? null,
                    quantity: tx.quantity,
                    totalCost,
                    avgCost: tx.quantity > 0 ? totalCost / (tx.quantity * 100) : 0,
                    positionType: 'Long',
                    openDate: tx.date
                };
            } else {
                existing.positionType = 'Long';
                existing.quantity += tx.quantity;
                existing.totalCost += (tx.quantity * tx.price * 100) + (tx.fee || 0);
                existing.avgCost = existing.quantity > 0 ? (existing.totalCost / (existing.quantity * 100)) : 0;
            }
        } else if (tx.action === 'Sell to Open') {
            if (existing && existing.positionType === 'Long' && existing.quantity > 0.0001) {
                anomalies.push({
                    id: `anom_opt_side_${tx.id}`,
                    type: 'WRONG_OPTION_SIDE',
                    severity: 'warning',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `Sell to Open on ${symbol} (${tx.optionType} $${tx.strike} ${tx.expiration}) while ${existing.quantity} Long contract(s) were still open`
                });
            }

            if (!existing) {
                const totalCost = (tx.quantity * tx.price * 100) - (tx.fee || 0);
                openMap[key] = {
                    key,
                    symbol,
                    assetType: tx.assetType,
                    optionType: tx.optionType || null,
                    strike: tx.strike ?? null,
                    expiration: tx.expiration ?? null,
                    strategyName: tx.strategyName ?? null,
                    quantity: tx.quantity,
                    totalCost,
                    avgCost: tx.quantity > 0 ? totalCost / (tx.quantity * 100) : 0,
                    positionType: 'Short',
                    openDate: tx.date
                };
            } else {
                existing.positionType = 'Short';
                existing.quantity += tx.quantity;
                existing.totalCost += (tx.quantity * tx.price * 100) - (tx.fee || 0);
                existing.avgCost = existing.quantity > 0 ? (existing.totalCost / (existing.quantity * 100)) : 0;
            }
        } else if (tx.action === 'Sell to Close') {
            const isOrphan = !existing || existing.quantity <= 0.0001;
            const entryCost = existing ? existing.avgCost : 0;
            const openDate = existing?.openDate || undefined;

            if (isOrphan) {
                anomalies.push({
                    id: `anom_opt_orphan_${tx.id}`,
                    type: 'ORPHAN_OPTION_CLOSE',
                    severity: 'error',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `Sell to Close ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} (${tx.expiration || ''}) on ${tx.date} has no matching open contract`
                });
            } else {
                if (existing.positionType === 'Short') {
                    anomalies.push({
                        id: `anom_opt_wrong_close_${tx.id}`,
                        type: 'WRONG_OPTION_SIDE',
                        severity: 'warning',
                        date: tx.date,
                        ticker: symbol,
                        transactionId: tx.id,
                        message: `Sell to Close on ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} matched a Short position instead of Long`
                    });
                }
                if (tx.quantity > existing.quantity + 0.0001) {
                    anomalies.push({
                        id: `anom_opt_overclose_${tx.id}`,
                        type: 'OVER_CLOSE_OPTION',
                        severity: 'error',
                        date: tx.date,
                        ticker: symbol,
                        transactionId: tx.id,
                        message: `Closed ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} on ${tx.date} but only ${existing.quantity}x open`
                    });
                }
            }

            const profit = (tx.price - entryCost) * tx.quantity * 100 - (tx.fee || 0);
            const entryCapital = entryCost * tx.quantity * 100;
            const returnPct = entryCapital > 0 ? (profit / entryCapital) * 100 : 0;

            realizedRecords.push({
                id: tx.id || `rec_${realizedRecords.length}`,
                date: tx.date,
                year: tx.date ? tx.date.substring(0, 4) : '',
                ticker: symbol,
                assetType: tx.assetType,
                optionType: (tx.optionType as any) || '',
                strike: tx.strike,
                expiration: tx.expiration,
                strategyName: tx.strategyName || '',
                positionType: 'Long',
                action: tx.action,
                originalAction: tx.originalAction || tx.action,
                closingType: 'Close',
                quantity: tx.quantity,
                entryPrice: entryCost,
                closePrice: tx.price,
                fee: tx.fee || 0,
                profit,
                returnPct,
                openDate,
                holdingDays: diffDays(openDate, tx.date),
                strategy: classifyOptionStrategy(tx.assetType, tx.optionType, 'Long'),
                isOrphanClose: isOrphan
            });

            if (existing) {
                existing.quantity -= tx.quantity;
                existing.totalCost -= (tx.quantity * existing.avgCost * 100);
                if (existing.quantity <= 0.0001) {
                    delete openMap[key];
                }
            }
        } else if (tx.action === 'Buy to Close') {
            const isOrphan = !existing || existing.quantity <= 0.0001;
            const entryCost = existing ? existing.avgCost : 0;
            const openDate = existing?.openDate || undefined;

            if (isOrphan) {
                anomalies.push({
                    id: `anom_opt_orphan_${tx.id}`,
                    type: 'ORPHAN_OPTION_CLOSE',
                    severity: 'error',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `Buy to Close ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} (${tx.expiration || ''}) on ${tx.date} has no matching open contract`
                });
            } else {
                if (existing.positionType === 'Long') {
                    anomalies.push({
                        id: `anom_opt_wrong_close_${tx.id}`,
                        type: 'WRONG_OPTION_SIDE',
                        severity: 'warning',
                        date: tx.date,
                        ticker: symbol,
                        transactionId: tx.id,
                        message: `Buy to Close on ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} matched a Long position instead of Short`
                    });
                }
                if (tx.quantity > existing.quantity + 0.0001) {
                    anomalies.push({
                        id: `anom_opt_overclose_${tx.id}`,
                        type: 'OVER_CLOSE_OPTION',
                        severity: 'error',
                        date: tx.date,
                        ticker: symbol,
                        transactionId: tx.id,
                        message: `Closed ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} on ${tx.date} but only ${existing.quantity}x open`
                    });
                }
            }

            const profit = (entryCost - tx.price) * tx.quantity * 100 - (tx.fee || 0);
            const entryCapital = entryCost * tx.quantity * 100;
            const returnPct = entryCapital > 0 ? (profit / entryCapital) * 100 : 0;

            realizedRecords.push({
                id: tx.id || `rec_${realizedRecords.length}`,
                date: tx.date,
                year: tx.date ? tx.date.substring(0, 4) : '',
                ticker: symbol,
                assetType: tx.assetType,
                optionType: (tx.optionType as any) || '',
                strike: tx.strike,
                expiration: tx.expiration,
                strategyName: tx.strategyName || '',
                positionType: 'Short',
                action: tx.action,
                originalAction: tx.originalAction || tx.action,
                closingType: 'Close',
                quantity: tx.quantity,
                entryPrice: entryCost,
                closePrice: tx.price,
                fee: tx.fee || 0,
                profit,
                returnPct,
                openDate,
                holdingDays: diffDays(openDate, tx.date),
                strategy: classifyOptionStrategy(tx.assetType, tx.optionType, 'Short'),
                isOrphanClose: isOrphan
            });

            if (existing) {
                existing.quantity -= tx.quantity;
                existing.totalCost -= (tx.quantity * existing.avgCost * 100);
                if (existing.quantity <= 0.0001) {
                    delete openMap[key];
                }
            }
        } else if (SETTLE_ACTIONS.has(tx.action)) {
            const isOrphan = !existing || existing.quantity <= 0.0001;
            const entryCost = existing ? existing.avgCost : 0;
            const positionType: 'Long' | 'Short' = existing?.positionType || 'Short';
            const openDate = existing?.openDate || undefined;

            if (isOrphan) {
                anomalies.push({
                    id: `anom_opt_orphan_${tx.id}`,
                    type: 'ORPHAN_OPTION_CLOSE',
                    severity: 'error',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `${tx.originalAction || tx.action} ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} (${tx.expiration || ''}) on ${tx.date} has no matching open contract`
                });
            } else if (tx.quantity > existing.quantity + 0.0001) {
                anomalies.push({
                    id: `anom_opt_overclose_${tx.id}`,
                    type: 'OVER_CLOSE_OPTION',
                    severity: 'error',
                    date: tx.date,
                    ticker: symbol,
                    transactionId: tx.id,
                    message: `${tx.originalAction || tx.action} ${tx.quantity}x ${symbol} ${tx.optionType || ''} $${tx.strike ?? ''} on ${tx.date} exceeds open qty (${existing.quantity}x)`
                });
            }

            let profit = 0;
            const closePrice = tx.price || 0;
            let retPct = 0;
            const entryCapital = entryCost * tx.quantity * 100;

            if (existing?.positionType === 'Long') {
                profit = (closePrice - entryCost) * tx.quantity * 100 - (tx.fee || 0);
                retPct = entryCapital > 0 ? (profit / entryCapital) * 100 : -100;
            } else if (existing?.positionType === 'Short') {
                profit = (entryCost - closePrice) * tx.quantity * 100 - (tx.fee || 0);
                retPct = entryCapital > 0 ? (profit / entryCapital) * 100 : 100;
            }

            const orig = (tx.originalAction || tx.action || '').toLowerCase();
            let cType: 'Close' | 'Expired' | 'Assigned' = 'Expired';
            if (orig.includes('assign') || orig.includes('exercise')) {
                cType = 'Assigned';
            }

            realizedRecords.push({
                id: tx.id || `rec_${realizedRecords.length}`,
                date: tx.date,
                year: tx.date ? tx.date.substring(0, 4) : '',
                ticker: symbol,
                assetType: tx.assetType,
                optionType: (tx.optionType as any) || '',
                strike: tx.strike,
                expiration: tx.expiration,
                strategyName: tx.strategyName || '',
                positionType,
                action: tx.action,
                originalAction: tx.originalAction || tx.action,
                closingType: cType,
                quantity: tx.quantity,
                entryPrice: entryCost,
                closePrice,
                fee: tx.fee || 0,
                profit,
                returnPct: retPct,
                openDate,
                holdingDays: diffDays(openDate, tx.date),
                strategy: classifyOptionStrategy(tx.assetType, tx.optionType, positionType),
                isOrphanClose: isOrphan
            });

            if (existing) {
                existing.quantity -= tx.quantity;
                existing.totalCost -= (tx.quantity * existing.avgCost * 100);
                if (existing.quantity <= 0.0001) {
                    delete openMap[key];
                }
            }
        }
    });

    return {
        holdings: Object.values(openMap),
        realizedRecords,
        anomalies
    };
}

export function computeOptionHoldings(
    transactions: Transaction[],
    resolveTickerFn: (t: string) => string = resolveTicker
): OptionHolding[] {
    return analyzeOptionsLedger(transactions, resolveTickerFn).holdings;
}

export function computeOpenOptionsSummary(holdings: OptionHolding[]): OpenOptionsSummary {
    let netPremium = 0;       // Net credit (+) or debit (-) pending at expiration
    let shortPremium = 0;     // Total short option premium collected
    let longDebit = 0;        // Total long option debit paid
    let totalContracts = 0;   // Sum of all active contracts
    let shortContracts = 0;
    let longContracts = 0;

    holdings.forEach(opt => {
        const qty = opt.quantity || 0;
        totalContracts += qty;
        if (opt.positionType === 'Short') {
            shortContracts += qty;
            shortPremium += (opt.totalCost || 0);
            netPremium += (opt.totalCost || 0);
        } else {
            longContracts += qty;
            longDebit += (opt.totalCost || 0);
            netPremium -= (opt.totalCost || 0);
        }
    });

    return {
        count: holdings.length,
        totalContracts,
        shortContracts,
        longContracts,
        netPremium,
        shortPremium,
        longDebit
    };
}

export function computeRealizedOptionsRecords(
    transactions: Transaction[],
    resolveTickerFn: (t: string) => string = resolveTicker
): RealizedOptionRecord[] {
    return analyzeOptionsLedger(transactions, resolveTickerFn).realizedRecords;
}
