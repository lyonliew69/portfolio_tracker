export type AssetType = 'Stock' | 'Option' | 'Spread';

export type TransactionAction =
    | 'Buy'
    | 'Sell'
    | 'Buy to Open'
    | 'Sell to Open'
    | 'Buy to Close'
    | 'Sell to Close'
    | 'Expire'
    | 'Expired'
    | 'Assigned'
    | 'Exchange or Exercise'
    | 'Stock Split'
    | 'Security Transfer';

export type OptionType = 'Call' | 'Put';

export type OptionStrategyType = 'Short Put' | 'Short Call' | 'Long Call' | 'Long Put' | 'Spread';

export type TransactionSource = 'Schwab' | 'IBKR' | 'Manual';

export interface Transaction {
    id: string | number;
    date: string;
    time?: string;
    rawIndex?: number;
    source?: TransactionSource;
    importBatchId?: string;
    batchDirection?: 'asc' | 'desc';
    assetType: AssetType;
    ticker: string;
    action: TransactionAction;
    originalAction?: string;
    quantity: number;
    price: number;
    fee?: number;
    optionType?: OptionType | null;
    strike?: number | string | null;
    expiration?: string | null;
    strategyName?: string | null;
    totalValue?: number;
    notes?: string;
}

export type CostBasisMethod = 'FIFO' | 'LIFO' | 'HIFO' | 'AVG';

export interface StockLot {
    quantity: number;
    unitCost: number;
    totalCost: number;
    order: number;
    date?: string;
}

export interface MatchedLotDetail {
    openDate?: string;
    quantity: number;
    unitCost: number;
    totalCost: number;
    holdingDays?: number;
}

export interface StockHolding {
    symbol: string;
    quantity: number;
    totalCost: number;
    avgCost: number;
    currentPrice: number;
    marketValue: number;
    unrealizedPL: number;
    unrealizedPercent: number;
}

export interface RealizedStockRecord {
    id: string | number;
    date: string;
    year: string;
    ticker: string;
    quantity: number;
    entryPrice: number;
    closePrice: number;
    costBasis: number;
    proceeds: number;
    fee: number;
    profit: number;
    returnPct: number;
    holdingDays?: number;
    term?: 'Short-Term' | 'Long-Term' | 'Mixed';
    matchedLots?: MatchedLotDetail[];
    unmatchedQty?: number;
}

export interface OptionHolding {
    key: string;
    symbol: string;
    assetType: AssetType;
    optionType: OptionType | null;
    strike: number | string | null;
    expiration: string | null;
    strategyName: string | null;
    quantity: number;
    totalCost: number;
    avgCost: number;
    positionType: 'Long' | 'Short';
    openDate?: string | null;
}

export interface RealizedOptionRecord {
    id: string | number;
    date: string;
    year: string;
    ticker: string;
    assetType: AssetType;
    optionType: OptionType | '';
    strike?: number | string | null;
    expiration?: string | null;
    strategyName?: string | null;
    positionType: 'Long' | 'Short';
    action: TransactionAction;
    originalAction?: string;
    closingType: 'Close' | 'Expired' | 'Assigned';
    quantity: number;
    entryPrice: number;
    closePrice: number;
    fee: number;
    profit: number;
    returnPct: number;
    openDate?: string;
    holdingDays?: number;
    strategy?: OptionStrategyType;
    isOrphanClose?: boolean;
}

export interface OpenOptionsSummary {
    count: number;
    totalContracts: number;
    shortContracts: number;
    longContracts: number;
    netPremium: number;
    shortPremium: number;
    longDebit: number;
}

export interface MonthlyHeatmapCell {
    year: number;
    month: number; // 0-11
    realizedPL: number;
    percentage?: number;
}

export type ConflictReason =
    | 'TRANSFER_PRICE_DIFF'
    | 'PRICE_OR_FEE_DIFF'
    | 'ACTION_DRIFT';

export type ConflictResolution = 'skip' | 'replace' | 'import_new';

export interface DeduplicationConflict {
    id: string;
    incoming: Transaction;
    existing: Transaction;
    reason: ConflictReason;
    summary: string;
    defaultResolution: ConflictResolution;
}

export interface TickerAliasSuggestion {
    from: string;
    to: string;
    matchedCount: number;
    sampleDates: string[];
}

export interface DeduplicationAnalysis {
    newTrades: Transaction[];
    exactDuplicates: Transaction[];
    conflicts: DeduplicationConflict[];
    aliasSuggestions: TickerAliasSuggestion[];
    merged: Transaction[];
    added: Transaction[];
    duplicates: Transaction[];
    addedCount: number;
    duplicateCount: number;
    conflictCount: number;
}

export type AccountingAnomalyType =
    | 'OVERSELL'
    | 'ZERO_COST_BUY'
    | 'ORPHAN_OPTION_CLOSE'
    | 'OVER_CLOSE_OPTION'
    | 'WRONG_OPTION_SIDE';

export interface AccountingAnomaly {
    id: string;
    type: AccountingAnomalyType;
    severity: 'error' | 'warning';
    date: string;
    ticker: string;
    transactionId: string | number;
    message: string;
    details?: Record<string, any>;
}

export interface DuplicateGroup {
    id: string;
    kind: 'exact' | 'near';
    signature: string;
    reason: string;
    transactions: Transaction[];
    recommendedKeepId: string | number;
}

export interface DataHealthReport {
    healthScore: number;
    totalIssues: number;
    exactDuplicates: DuplicateGroup[];
    nearDuplicates: DuplicateGroup[];
    oversells: AccountingAnomaly[];
    orphanOptionCloses: AccountingAnomaly[];
    zeroCostTransfers: AccountingAnomaly[];
    staleExpiredOptions: OptionHolding[];
}
