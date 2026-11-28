import type {
    AccountingAnomaly,
    CostBasisMethod,
    MatchedLotDetail,
    RealizedStockRecord,
    StockHolding,
    StockLot,
    Transaction
} from '../types/portfolio';
import { compareChronologicalAscending, resolveTicker } from './sorting';

export interface StockLedgerAnalysis {
    holdings: StockHolding[];
    realizedRecords: RealizedStockRecord[];
    openLotsByTicker: Record<string, StockLot[]>;
    anomalies: AccountingAnomaly[];
}

function diffDays(fromDate?: string, toDate?: string): number | undefined {
    if (!fromDate || !toDate) return undefined;
    const t1 = Date.parse(fromDate);
    const t2 = Date.parse(toDate);
    if (isNaN(t1) || isNaN(t2)) return undefined;
    return Math.max(0, Math.round((t2 - t1) / 86400000));
}

function isStockSplitTx(tx: Transaction): boolean {
    return tx.originalAction === 'Stock Split' || tx.action === 'Stock Split';
}

export function analyzeStockLedger(
    transactions: Transaction[],
    marketPrices: Record<string, number> = {},
    method: CostBasisMethod = 'FIFO',
    resolveTickerFn: (ticker: string) => string = resolveTicker
): StockLedgerAnalysis {
    const chronTransactions = [...transactions]
        .filter(tx => tx.assetType === 'Stock')
        .sort(compareChronologicalAscending);

    const realizedRecords: RealizedStockRecord[] = [];
    const anomalies: AccountingAnomaly[] = [];
    const openLotsByTicker: Record<string, StockLot[]> = {};

    if (method === 'AVG') {
        const stockMap: Record<string, {
            symbol: string;
            quantity: number;
            totalCost: number;
            avgCost: number;
            firstOpenDate?: string;
        }> = {};

        chronTransactions.forEach(tx => {
            const ticker = resolveTickerFn(tx.ticker);
            if (!stockMap[ticker]) {
                stockMap[ticker] = { symbol: ticker, quantity: 0, totalCost: 0, avgCost: 0 };
            }
            const stock = stockMap[ticker];
            const split = isStockSplitTx(tx);

            if (tx.action === 'Buy' || split) {
                if (split) {
                    if (stock.quantity > 0.0001) {
                        stock.quantity += tx.quantity;
                        stock.avgCost = stock.quantity > 0 ? (stock.totalCost / stock.quantity) : 0;
                    } else {
                        stock.quantity += tx.quantity;
                    }
                    return;
                }

                if ((tx.price || 0) <= 0 && tx.quantity > 0) {
                    anomalies.push({
                        id: `anom_zero_${tx.id}`,
                        type: 'ZERO_COST_BUY',
                        severity: 'warning',
                        date: tx.date,
                        ticker,
                        transactionId: tx.id,
                        message: `${ticker} ${tx.originalAction || tx.action} of ${tx.quantity} shs has $0.00 cost basis on ${tx.date}`
                    });
                }

                if (stock.quantity <= 0.0001) {
                    stock.firstOpenDate = tx.date;
                }
                stock.quantity += tx.quantity;
                stock.totalCost += (tx.quantity * tx.price) + (tx.fee || 0);
                stock.avgCost = stock.quantity > 0 ? (stock.totalCost / stock.quantity) : 0;
            } else if (tx.action === 'Sell') {
                const available = Math.max(0, stock.quantity);
                const matchedQty = Math.min(tx.quantity, available);
                const unmatchedQty = Math.max(0, tx.quantity - available);

                if (unmatchedQty > 0.0001) {
                    anomalies.push({
                        id: `anom_oversell_${tx.id}`,
                        type: 'OVERSELL',
                        severity: 'error',
                        date: tx.date,
                        ticker,
                        transactionId: tx.id,
                        message: `Sold ${tx.quantity} shs of ${ticker} on ${tx.date} with only ${Number(available.toFixed(4))} shs open (shortfall: ${Number(unmatchedQty.toFixed(4))})`,
                        details: { sold: tx.quantity, available, unmatchedQty }
                    });
                }

                const costBasisSold = matchedQty * stock.avgCost;
                const proceeds = (tx.quantity * tx.price) - (tx.fee || 0);
                const profit = proceeds - costBasisSold;
                const entryCostPerShare = tx.quantity > 0 ? (costBasisSold / tx.quantity) : 0;
                const holdingDays = diffDays(stock.firstOpenDate, tx.date);
                const term = holdingDays !== undefined
                    ? (holdingDays > 365 ? 'Long-Term' : 'Short-Term')
                    : undefined;

                realizedRecords.push({
                    id: tx.id || `stock_rec_${realizedRecords.length}`,
                    date: tx.date,
                    year: tx.date ? tx.date.substring(0, 4) : '',
                    ticker,
                    quantity: tx.quantity,
                    entryPrice: entryCostPerShare,
                    closePrice: tx.price,
                    costBasis: costBasisSold,
                    proceeds,
                    fee: tx.fee || 0,
                    profit,
                    returnPct: costBasisSold > 0 ? (profit / costBasisSold) * 100 : 0,
                    holdingDays,
                    term,
                    matchedLots: matchedQty > 0 ? [{
                        openDate: stock.firstOpenDate,
                        quantity: matchedQty,
                        unitCost: stock.avgCost,
                        totalCost: costBasisSold,
                        holdingDays
                    }] : [],
                    unmatchedQty: unmatchedQty > 0.0001 ? unmatchedQty : 0
                });

                stock.quantity -= matchedQty;
                stock.totalCost -= costBasisSold;
                if (stock.quantity <= 0.0001) {
                    stock.quantity = 0;
                    stock.totalCost = 0;
                    stock.avgCost = 0;
                    stock.firstOpenDate = undefined;
                } else {
                    stock.avgCost = stock.totalCost / stock.quantity;
                }
            }
        });

        const holdings: StockHolding[] = Object.values(stockMap)
            .filter(s => s.quantity > 0.0001)
            .map(s => {
                openLotsByTicker[s.symbol] = [{
                    quantity: s.quantity,
                    unitCost: s.avgCost,
                    totalCost: s.totalCost,
                    order: 0,
                    date: s.firstOpenDate
                }];
                const currentPrice = marketPrices[s.symbol] ?? s.avgCost;
                const marketValue = s.quantity * currentPrice;
                const unrealizedPL = marketValue - s.totalCost;
                const unrealizedPercent = s.totalCost > 0 ? (unrealizedPL / s.totalCost) * 100 : 0;
                return {
                    symbol: s.symbol,
                    quantity: s.quantity,
                    totalCost: s.totalCost,
                    avgCost: s.avgCost,
                    currentPrice,
                    marketValue,
                    unrealizedPL,
                    unrealizedPercent
                };
            });

        return { holdings, realizedRecords, openLotsByTicker, anomalies };
    }

    // FIFO, LIFO, or HIFO Tax Lot Accounting
    const lotsMap: Record<string, StockLot[]> = {};

    chronTransactions.forEach(tx => {
        const ticker = resolveTickerFn(tx.ticker);
        if (!lotsMap[ticker]) lotsMap[ticker] = [];
        const lots = lotsMap[ticker];
        const split = isStockSplitTx(tx);

        if (tx.action === 'Buy' || split) {
            if (split) {
                const currentOpenShares = lots.reduce((sum, l) => sum + l.quantity, 0);
                if (currentOpenShares > 0.0001) {
                    const splitRatio = (currentOpenShares + tx.quantity) / currentOpenShares;
                    lots.forEach(lot => {
                        lot.quantity *= splitRatio;
                        lot.unitCost /= splitRatio;
                        lot.totalCost = lot.quantity * lot.unitCost;
                    });
                    return;
                }
            }

            if (!split && (tx.price || 0) <= 0 && tx.quantity > 0) {
                anomalies.push({
                    id: `anom_zero_${tx.id}`,
                    type: 'ZERO_COST_BUY',
                    severity: 'warning',
                    date: tx.date,
                    ticker,
                    transactionId: tx.id,
                    message: `${ticker} ${tx.originalAction || tx.action} of ${tx.quantity} shs has $0.00 cost basis on ${tx.date}`
                });
            }

            const unitCost = tx.quantity > 0 ? (tx.price + ((tx.fee || 0) / tx.quantity)) : tx.price;
            lots.push({
                quantity: tx.quantity,
                unitCost,
                totalCost: (tx.quantity * tx.price) + (tx.fee || 0),
                order: lots.length,
                date: tx.date
            });
        } else if (tx.action === 'Sell') {
            let needed = tx.quantity;
            let costBasisSold = 0;
            const matchedLots: MatchedLotDetail[] = [];

            if (method === 'HIFO') {
                lots.sort((a, b) => (b.unitCost - a.unitCost) || (a.order - b.order));
            }

            while (needed > 0.000001 && lots.length > 0) {
                const targetLot = (method === 'FIFO' || method === 'HIFO') ? lots[0] : lots[lots.length - 1];
                if (targetLot.quantity <= needed + 0.000001) {
                    const chunkQty = targetLot.quantity;
                    const chunkCost = targetLot.totalCost;
                    needed -= chunkQty;
                    costBasisSold += chunkCost;
                    matchedLots.push({
                        openDate: targetLot.date,
                        quantity: chunkQty,
                        unitCost: targetLot.unitCost,
                        totalCost: chunkCost,
                        holdingDays: diffDays(targetLot.date, tx.date)
                    });
                    if (method === 'FIFO' || method === 'HIFO') lots.shift();
                    else lots.pop();
                } else {
                    const chunkQty = needed;
                    const costChunk = chunkQty * targetLot.unitCost;
                    costBasisSold += costChunk;
                    matchedLots.push({
                        openDate: targetLot.date,
                        quantity: chunkQty,
                        unitCost: targetLot.unitCost,
                        totalCost: costChunk,
                        holdingDays: diffDays(targetLot.date, tx.date)
                    });
                    targetLot.quantity -= chunkQty;
                    targetLot.totalCost -= costChunk;
                    needed = 0;
                }
            }

            const unmatchedQty = needed > 0.0001 ? needed : 0;
            if (unmatchedQty > 0) {
                const matchedQty = tx.quantity - unmatchedQty;
                anomalies.push({
                    id: `anom_oversell_${tx.id}`,
                    type: 'OVERSELL',
                    severity: 'error',
                    date: tx.date,
                    ticker,
                    transactionId: tx.id,
                    message: `Sold ${tx.quantity} shs of ${ticker} on ${tx.date} with only ${Number(matchedQty.toFixed(4))} shs open (shortfall: ${Number(unmatchedQty.toFixed(4))})`,
                    details: { sold: tx.quantity, available: matchedQty, unmatchedQty }
                });
            }

            // Weighted holding days & Short-Term / Long-Term classification
            let weightedDaysSum = 0;
            let weightedQtySum = 0;
            let hasST = false;
            let hasLT = false;
            matchedLots.forEach(lot => {
                if (lot.holdingDays !== undefined) {
                    weightedDaysSum += lot.holdingDays * lot.quantity;
                    weightedQtySum += lot.quantity;
                    if (lot.holdingDays > 365) hasLT = true;
                    else hasST = true;
                }
            });
            const holdingDays = weightedQtySum > 0 ? Math.round(weightedDaysSum / weightedQtySum) : undefined;
            const term = hasST && hasLT ? 'Mixed' : (hasLT ? 'Long-Term' : (hasST ? 'Short-Term' : undefined));

            const proceeds = (tx.quantity * tx.price) - (tx.fee || 0);
            const profit = proceeds - costBasisSold;
            const entryCostPerShare = tx.quantity > 0 ? (costBasisSold / tx.quantity) : 0;

            realizedRecords.push({
                id: tx.id || `stock_rec_${realizedRecords.length}`,
                date: tx.date,
                year: tx.date ? tx.date.substring(0, 4) : '',
                ticker,
                quantity: tx.quantity,
                entryPrice: entryCostPerShare,
                closePrice: tx.price,
                costBasis: costBasisSold,
                proceeds,
                fee: tx.fee || 0,
                profit,
                returnPct: costBasisSold > 0 ? (profit / costBasisSold) * 100 : 0,
                holdingDays,
                term,
                matchedLots,
                unmatchedQty
            });
        }
    });

    const holdings: StockHolding[] = [];
    Object.keys(lotsMap).forEach(ticker => {
        const lots = lotsMap[ticker];
        const quantity = lots.reduce((sum, l) => sum + l.quantity, 0);
        if (quantity > 0.0001) {
            openLotsByTicker[ticker] = lots.map(l => ({ ...l }));
            const totalCost = lots.reduce((sum, l) => sum + l.totalCost, 0);
            const avgCost = quantity > 0 ? (totalCost / quantity) : 0;
            const currentPrice = marketPrices[ticker] ?? avgCost;
            const marketValue = quantity * currentPrice;
            const unrealizedPL = marketValue - totalCost;
            const unrealizedPercent = totalCost > 0 ? (unrealizedPL / totalCost) * 100 : 0;
            holdings.push({
                symbol: ticker,
                quantity,
                totalCost,
                avgCost,
                currentPrice,
                marketValue,
                unrealizedPL,
                unrealizedPercent
            });
        }
    });

    return { holdings, realizedRecords, openLotsByTicker, anomalies };
}

export function computeStockHoldings(
    transactions: Transaction[],
    marketPrices: Record<string, number> = {},
    method: CostBasisMethod = 'FIFO',
    resolveTickerFn: (ticker: string) => string = resolveTicker
): StockHolding[] {
    return analyzeStockLedger(transactions, marketPrices, method, resolveTickerFn).holdings;
}

export function computeRealizedStockRecords(
    transactions: Transaction[],
    method: CostBasisMethod = 'FIFO',
    resolveTickerFn: (ticker: string) => string = resolveTicker
): RealizedStockRecord[] {
    return analyzeStockLedger(transactions, {}, method, resolveTickerFn).realizedRecords;
}
