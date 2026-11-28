import type {
    OptionStrategyType,
    RealizedOptionRecord,
    RealizedStockRecord,
    StockHolding
} from '../types/portfolio';

export interface PerformanceMonth {
    key: string; // "YYYY-MM"
    year: string;
    monthIndex: number; // 0-11
    label: string;
    shortMonth: string;
    profit: number;
    trades: number;
    cumulative: number;
}

export interface HeatmapMatrixRow {
    year: string;
    months: {
        monthIndex: number;
        monthName: string;
        profit: number;
        trades: number;
        hasActivity: boolean;
    }[];
    totalPL: number;
    trades: number;
    winRate: number;
}

export interface AnalyticsStats {
    totalPL: number;
    bestMonth: PerformanceMonth | null;
    worstMonth: PerformanceMonth | null;
    winMonths: number;
    activeMonths: number;
    winRate: number;
}

export interface AdvancedPerformanceMetrics {
    totalTrades: number;
    wins: number;
    losses: number;
    breakeven: number;
    tradeWinRate: number;
    grossProfit: number;
    grossLoss: number; // stored as positive magnitude
    netProfit: number;
    profitFactor: number | null; // null if no losses and no wins; Infinity if grossProfit > 0 and grossLoss === 0
    expectancy: number;
    avgWin: number;
    avgLoss: number; // positive magnitude
    winLossRatio: number | null;
    largestWin: number;
    largestLoss: number; // negative or 0
    maxDrawdown: number; // positive magnitude ($)
    maxDrawdownPeakDate: string | null;
    maxDrawdownTroughDate: string | null;
    totalFees: number;
    feeDragPct: number;
    avgHoldingDays: number | null;
}

export interface TickerAttributionRow {
    ticker: string;
    stockRealizedPL: number;
    optionRealizedPL: number;
    totalRealizedPL: number;
    unrealizedStockPL: number;
    combinedNetPL: number;
    stockTrades: number;
    optionTrades: number;
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    totalFees: number;
    openShares: number;
    marketValue: number;
}

export interface OptionStrategyBreakdownRow {
    strategy: OptionStrategyType;
    trades: number;
    wins: number;
    losses: number;
    winRate: number;
    totalPL: number;
    avgPL: number;
    totalFees: number;
    expiredCount: number;
    assignedCount: number;
    closedCount: number;
    avgHoldingDays: number | null;
}

export interface TaxTermBucket {
    trades: number;
    gains: number;
    losses: number; // negative or 0
    netPL: number;
}

export interface TaxTermSummary {
    shortTerm: TaxTermBucket;
    longTerm: TaxTermBucket;
    mixed: TaxTermBucket;
    unknown: TaxTermBucket;
    totalNetPL: number;
}

function collectFilteredRecords(
    stockRecords: RealizedStockRecord[],
    optionRecords: RealizedOptionRecord[],
    assetFilter: 'all' | 'stock' | 'option' = 'all',
    yearFilter: string = 'ALL'
): Array<{
    date: string;
    year: string;
    ticker: string;
    profit: number;
    fee: number;
    holdingDays?: number;
}> {
    let records: Array<{
        date: string;
        year: string;
        ticker: string;
        profit: number;
        fee: number;
        holdingDays?: number;
    }> = [];

    if (assetFilter === 'all' || assetFilter === 'stock') {
        records = records.concat(
            stockRecords.map(r => ({
                date: r.date,
                year: r.year,
                ticker: r.ticker,
                profit: r.profit,
                fee: r.fee || 0,
                holdingDays: r.holdingDays
            }))
        );
    }
    if (assetFilter === 'all' || assetFilter === 'option') {
        records = records.concat(
            optionRecords.map(r => ({
                date: r.date,
                year: r.year,
                ticker: r.ticker,
                profit: r.profit,
                fee: r.fee || 0,
                holdingDays: r.holdingDays
            }))
        );
    }

    if (yearFilter !== 'ALL') {
        records = records.filter(r => r.year === yearFilter);
    }

    return records;
}

export function computeMonthlyPerformance(
    stockRecords: RealizedStockRecord[],
    optionRecords: RealizedOptionRecord[],
    assetFilter: 'all' | 'stock' | 'option' = 'all',
    yearFilter: string = 'ALL'
): { months: PerformanceMonth[]; stats: AnalyticsStats } {
    let records: { date: string; year: string; profit: number }[] = [];
    if (assetFilter === 'all' || assetFilter === 'stock') {
        records = records.concat(stockRecords);
    }
    if (assetFilter === 'all' || assetFilter === 'option') {
        records = records.concat(optionRecords);
    }

    if (records.length === 0) {
        return {
            months: [],
            stats: { totalPL: 0, bestMonth: null, worstMonth: null, winMonths: 0, activeMonths: 0, winRate: 0 }
        };
    }

    const filteredRecords = yearFilter === 'ALL'
        ? records
        : records.filter(r => r.year === yearFilter);

    const monthMap: Record<string, PerformanceMonth> = {};
    const years = Array.from(new Set(records.map(r => r.year).filter(Boolean))).sort();

    let startYear = years.length > 0 ? parseInt(years[0], 10) : new Date().getFullYear();
    let endYear = years.length > 0 ? parseInt(years[years.length - 1], 10) : new Date().getFullYear();

    if (yearFilter !== 'ALL') {
        startYear = parseInt(yearFilter, 10);
        endYear = parseInt(yearFilter, 10);
    }

    const now = new Date();
    const currentYearNum = now.getFullYear();
    const currentMonthNum = now.getMonth() + 1;

    // Determine latest recorded month per year so future/late-year records are never clipped
    const latestMonthByYear: Record<number, number> = {};
    filteredRecords.forEach(r => {
        if (!r.date || r.date.length < 7) return;
        const y = parseInt(r.date.substring(0, 4), 10);
        const m = parseInt(r.date.substring(5, 7), 10);
        if (!isNaN(y) && !isNaN(m)) {
            latestMonthByYear[y] = Math.max(latestMonthByYear[y] || 0, m);
        }
    });

    for (let y = startYear; y <= endYear; y++) {
        const defaultMaxM = (y === currentYearNum) ? currentMonthNum : 12;
        const maxM = Math.min(12, Math.max(defaultMaxM, latestMonthByYear[y] || 0));
        for (let m = 1; m <= maxM; m++) {
            const key = `${y}-${String(m).padStart(2, '0')}`;
            const dateObj = new Date(y, m - 1, 1);
            monthMap[key] = {
                key,
                year: String(y),
                monthIndex: m - 1,
                label: dateObj.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
                shortMonth: dateObj.toLocaleDateString(undefined, { month: 'short' }),
                profit: 0,
                trades: 0,
                cumulative: 0
            };
        }
    }

    filteredRecords.forEach(r => {
        if (!r.date) return;
        const key = r.date.substring(0, 7);
        if (!monthMap[key]) {
            const [yStr, mStr] = key.split('-');
            const y = parseInt(yStr, 10);
            const m = parseInt(mStr, 10);
            const dateObj = new Date(y, m - 1, 1);
            monthMap[key] = {
                key,
                year: yStr,
                monthIndex: m - 1,
                label: dateObj.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
                shortMonth: dateObj.toLocaleDateString(undefined, { month: 'short' }),
                profit: 0,
                trades: 0,
                cumulative: 0
            };
        }
        monthMap[key].profit += r.profit;
        monthMap[key].trades += 1;
    });

    const monthList = Object.values(monthMap).sort((a, b) => a.key.localeCompare(b.key));

    let runningTotal = 0;
    let bestMonth: PerformanceMonth | null = null;
    let worstMonth: PerformanceMonth | null = null;
    let winMonths = 0;
    let activeMonths = 0;

    monthList.forEach(m => {
        runningTotal += m.profit;
        m.cumulative = runningTotal;

        if (m.trades > 0) {
            activeMonths++;
            if (m.profit > 0) winMonths++;
            if (!bestMonth || m.profit > bestMonth.profit) bestMonth = m;
            if (!worstMonth || m.profit < worstMonth.profit) worstMonth = m;
        }
    });

    return {
        months: monthList,
        stats: {
            totalPL: runningTotal,
            bestMonth,
            worstMonth,
            winMonths,
            activeMonths,
            winRate: activeMonths > 0 ? (winMonths / activeMonths) * 100 : 0
        }
    };
}

export function computeHeatmapMatrix(
    stockRecords: RealizedStockRecord[],
    optionRecords: RealizedOptionRecord[],
    availableYears: string[],
    assetFilter: 'all' | 'stock' | 'option' = 'all'
): HeatmapMatrixRow[] {
    let records: (RealizedStockRecord | RealizedOptionRecord)[] = [];
    if (assetFilter === 'all' || assetFilter === 'stock') {
        records = records.concat(stockRecords);
    }
    if (assetFilter === 'all' || assetFilter === 'option') {
        records = records.concat(optionRecords);
    }
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const matrix: HeatmapMatrixRow[] = [];

    availableYears.forEach(y => {
        const yearRecords = records.filter(r => r.year === y);
        const months = [];
        let yearTotal = 0;
        let yearWins = 0;
        let activeMonthsCount = 0;
        let yearTrades = 0;

        for (let m = 0; m < 12; m++) {
            const mKey = `${y}-${String(m + 1).padStart(2, '0')}`;
            const mRecords = yearRecords.filter(r => r.date && r.date.startsWith(mKey));
            const mProfit = mRecords.reduce((sum, r) => sum + r.profit, 0);
            const mTrades = mRecords.length;

            if (mTrades > 0) {
                yearTrades += mTrades;
                activeMonthsCount++;
                if (mProfit > 0) yearWins++;
            }
            yearTotal += mProfit;

            months.push({
                monthIndex: m,
                monthName: monthNames[m],
                profit: mProfit,
                trades: mTrades,
                hasActivity: mTrades > 0
            });
        }

        matrix.push({
            year: y,
            months,
            totalPL: yearTotal,
            trades: yearTrades,
            winRate: activeMonthsCount > 0 ? (yearWins / activeMonthsCount) * 100 : 0
        });
    });

    return matrix;
}

export function computeAdvancedPerformanceMetrics(
    stockRecords: RealizedStockRecord[],
    optionRecords: RealizedOptionRecord[],
    assetFilter: 'all' | 'stock' | 'option' = 'all',
    yearFilter: string = 'ALL'
): AdvancedPerformanceMetrics {
    const records = collectFilteredRecords(stockRecords, optionRecords, assetFilter, yearFilter)
        .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    let wins = 0;
    let losses = 0;
    let breakeven = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let largestWin = 0;
    let largestLoss = 0;
    let totalFees = 0;
    let holdingDaysSum = 0;
    let holdingDaysCount = 0;

    // Trade-level realized equity curve for peak-to-trough max drawdown
    let equity = 0;
    let peak = 0;
    let peakDate: string | null = null;
    let maxDrawdown = 0;
    let maxDrawdownPeakDate: string | null = null;
    let maxDrawdownTroughDate: string | null = null;

    records.forEach(r => {
        totalFees += r.fee || 0;
        if (r.holdingDays !== undefined && !isNaN(r.holdingDays)) {
            holdingDaysSum += r.holdingDays;
            holdingDaysCount++;
        }

        if (r.profit > 0.001) {
            wins++;
            grossProfit += r.profit;
            if (r.profit > largestWin) largestWin = r.profit;
        } else if (r.profit < -0.001) {
            losses++;
            grossLoss += Math.abs(r.profit);
            if (r.profit < largestLoss) largestLoss = r.profit;
        } else {
            breakeven++;
        }

        equity += r.profit;
        if (equity > peak) {
            peak = equity;
            peakDate = r.date || null;
        }
        const dd = peak - equity;
        if (dd > maxDrawdown) {
            maxDrawdown = dd;
            maxDrawdownPeakDate = peakDate;
            maxDrawdownTroughDate = r.date || null;
        }
    });

    const totalTrades = records.length;
    const netProfit = grossProfit - grossLoss;
    const decidedTrades = wins + losses;
    const tradeWinRate = decidedTrades > 0 ? (wins / decidedTrades) * 100 : 0;
    const avgWin = wins > 0 ? grossProfit / wins : 0;
    const avgLoss = losses > 0 ? grossLoss / losses : 0;
    const winLossRatio = avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? Infinity : null);
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : null);
    const expectancy = totalTrades > 0 ? netProfit / totalTrades : 0;
    const feeDragPct = grossProfit > 0 ? (totalFees / grossProfit) * 100 : 0;
    const avgHoldingDays = holdingDaysCount > 0 ? Math.round(holdingDaysSum / holdingDaysCount) : null;

    return {
        totalTrades,
        wins,
        losses,
        breakeven,
        tradeWinRate,
        grossProfit,
        grossLoss,
        netProfit,
        profitFactor,
        expectancy,
        avgWin,
        avgLoss,
        winLossRatio,
        largestWin,
        largestLoss,
        maxDrawdown,
        maxDrawdownPeakDate,
        maxDrawdownTroughDate,
        totalFees,
        feeDragPct,
        avgHoldingDays
    };
}

export function computeTickerAttribution(
    stockRecords: RealizedStockRecord[],
    optionRecords: RealizedOptionRecord[],
    stockHoldings: StockHolding[] = [],
    yearFilter: string = 'ALL'
): TickerAttributionRow[] {
    const map: Record<string, TickerAttributionRow> = {};

    const ensure = (ticker: string): TickerAttributionRow => {
        const key = (ticker || 'UNKNOWN').toUpperCase();
        if (!map[key]) {
            map[key] = {
                ticker: key,
                stockRealizedPL: 0,
                optionRealizedPL: 0,
                totalRealizedPL: 0,
                unrealizedStockPL: 0,
                combinedNetPL: 0,
                stockTrades: 0,
                optionTrades: 0,
                totalTrades: 0,
                wins: 0,
                losses: 0,
                winRate: 0,
                totalFees: 0,
                openShares: 0,
                marketValue: 0
            };
        }
        return map[key];
    };

    const filteredStocks = yearFilter === 'ALL'
        ? stockRecords
        : stockRecords.filter(r => r.year === yearFilter);

    const filteredOptions = yearFilter === 'ALL'
        ? optionRecords
        : optionRecords.filter(r => r.year === yearFilter);

    filteredStocks.forEach(r => {
        const row = ensure(r.ticker);
        row.stockRealizedPL += r.profit;
        row.stockTrades += 1;
        row.totalTrades += 1;
        row.totalFees += r.fee || 0;
        if (r.profit > 0.001) row.wins++;
        else if (r.profit < -0.001) row.losses++;
    });

    filteredOptions.forEach(r => {
        const row = ensure(r.ticker);
        row.optionRealizedPL += r.profit;
        row.optionTrades += 1;
        row.totalTrades += 1;
        row.totalFees += r.fee || 0;
        if (r.profit > 0.001) row.wins++;
        else if (r.profit < -0.001) row.losses++;
    });

    // Include open stock unrealized P/L when viewing ALL time (for year-specific views, keep unrealized separate so yearly realized stays exact)
    if (yearFilter === 'ALL') {
        stockHoldings.forEach(h => {
            const row = ensure(h.symbol);
            row.unrealizedStockPL += h.unrealizedPL;
            row.openShares += h.quantity;
            row.marketValue += h.marketValue;
        });
    } else {
        // Still attach open share count for tickers that traded in the selected year
        stockHoldings.forEach(h => {
            const key = h.symbol.toUpperCase();
            if (map[key]) {
                map[key].openShares = h.quantity;
                map[key].marketValue = h.marketValue;
                map[key].unrealizedStockPL = h.unrealizedPL;
            }
        });
    }

    return Object.values(map)
        .map(row => {
            row.totalRealizedPL = row.stockRealizedPL + row.optionRealizedPL;
            row.combinedNetPL = yearFilter === 'ALL'
                ? row.totalRealizedPL + row.unrealizedStockPL
                : row.totalRealizedPL;
            const decided = row.wins + row.losses;
            row.winRate = decided > 0 ? (row.wins / decided) * 100 : 0;
            return row;
        })
        .sort((a, b) => b.combinedNetPL - a.combinedNetPL);
}

export function computeOptionStrategyBreakdown(
    optionRecords: RealizedOptionRecord[]
): OptionStrategyBreakdownRow[] {
    const order: OptionStrategyType[] = ['Short Put', 'Short Call', 'Long Call', 'Long Put', 'Spread'];
    const map: Record<string, {
        strategy: OptionStrategyType;
        trades: number;
        wins: number;
        losses: number;
        totalPL: number;
        totalFees: number;
        expiredCount: number;
        assignedCount: number;
        closedCount: number;
        daysSum: number;
        daysCount: number;
    }> = {};

    optionRecords.forEach(r => {
        const strat: OptionStrategyType = r.strategy || (
            r.assetType === 'Spread'
                ? 'Spread'
                : r.positionType === 'Short'
                    ? (r.optionType === 'Put' ? 'Short Put' : 'Short Call')
                    : (r.optionType === 'Put' ? 'Long Put' : 'Long Call')
        );

        if (!map[strat]) {
            map[strat] = {
                strategy: strat,
                trades: 0,
                wins: 0,
                losses: 0,
                totalPL: 0,
                totalFees: 0,
                expiredCount: 0,
                assignedCount: 0,
                closedCount: 0,
                daysSum: 0,
                daysCount: 0
            };
        }
        const b = map[strat];
        b.trades += 1;
        b.totalPL += r.profit;
        b.totalFees += r.fee || 0;
        if (r.profit > 0.001) b.wins++;
        else if (r.profit < -0.001) b.losses++;

        if (r.closingType === 'Expired') b.expiredCount++;
        else if (r.closingType === 'Assigned') b.assignedCount++;
        else b.closedCount++;

        if (r.holdingDays !== undefined && !isNaN(r.holdingDays)) {
            b.daysSum += r.holdingDays;
            b.daysCount++;
        }
    });

    return Object.values(map)
        .map(b => {
            const decided = b.wins + b.losses;
            return {
                strategy: b.strategy,
                trades: b.trades,
                wins: b.wins,
                losses: b.losses,
                winRate: decided > 0 ? (b.wins / decided) * 100 : 0,
                totalPL: b.totalPL,
                avgPL: b.trades > 0 ? b.totalPL / b.trades : 0,
                totalFees: b.totalFees,
                expiredCount: b.expiredCount,
                assignedCount: b.assignedCount,
                closedCount: b.closedCount,
                avgHoldingDays: b.daysCount > 0 ? Math.round(b.daysSum / b.daysCount) : null
            };
        })
        .sort((a, b) => order.indexOf(a.strategy) - order.indexOf(b.strategy));
}

export function computeTaxTermSummary(
    stockRecords: RealizedStockRecord[]
): TaxTermSummary {
    const emptyBucket = (): TaxTermBucket => ({ trades: 0, gains: 0, losses: 0, netPL: 0 });
    const shortTerm = emptyBucket();
    const longTerm = emptyBucket();
    const mixed = emptyBucket();
    const unknown = emptyBucket();

    stockRecords.forEach(r => {
        const target = r.term === 'Short-Term'
            ? shortTerm
            : r.term === 'Long-Term'
                ? longTerm
                : r.term === 'Mixed'
                    ? mixed
                    : unknown;
        target.trades += 1;
        target.netPL += r.profit;
        if (r.profit > 0.001) target.gains += r.profit;
        else if (r.profit < -0.001) target.losses += r.profit;
    });

    return {
        shortTerm,
        longTerm,
        mixed,
        unknown,
        totalNetPL: shortTerm.netPL + longTerm.netPL + mixed.netPL + unknown.netPL
    };
}
