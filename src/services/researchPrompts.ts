import { computeOptionStrategyBreakdown, computeTickerAttribution } from '../engine/analytics';
import type {
    CostBasisMethod,
    OptionHolding,
    RealizedOptionRecord,
    RealizedStockRecord,
    StockHolding
} from '../types/portfolio';

export type ResearchPreset = 'balanced' | 'options_wheel' | 'earnings_risk' | 'quick_brief';

export interface ResearchPresetMeta {
    id: ResearchPreset;
    label: string;
    shortLabel: string;
    description: string;
}

export const RESEARCH_PRESETS: ResearchPresetMeta[] = [
    {
        id: 'balanced',
        label: 'Balanced Institutional',
        shortLabel: 'Balanced',
        description: 'Full macro pulse, holdings matrix, top position deep dives, options radar & ideas.'
    },
    {
        id: 'options_wheel',
        label: 'Options & Wheel Desk',
        shortLabel: 'Options & Wheel',
        description: 'DTE clock, roll/assignment math, covered call candidates on 100+ share lots & CSP ideas.'
    },
    {
        id: 'earnings_risk',
        label: 'Earnings & Catalyst Radar',
        shortLabel: 'Earnings Risk',
        description: 'Next 14–30 day earnings dates, options exposed through earnings & pre-event hedges.'
    },
    {
        id: 'quick_brief',
        label: 'Quick Morning Brief',
        shortLabel: 'Quick Brief',
        description: 'Concise 1-minute executive summary: top movers, urgent DTE alerts & top 3 actions.'
    }
];

export interface PortfolioPromptContextInput {
    stockHoldings: StockHolding[];
    optionHoldings: OptionHolding[];
    realizedStockRecords: RealizedStockRecord[];
    realizedOptionsRecords: RealizedOptionRecord[];
    stockPortfolioValue: number;
    totalRealizedPL: number;
    costBasisMethod?: CostBasisMethod;
    marketPrices?: Record<string, number>;
    referenceDate?: string; // ISO YYYY-MM-DD for deterministic testing
}

export interface EnrichedOptionMetrics {
    holding: OptionHolding;
    dte: number | null;
    spotPrice: number | null;
    moneynessLabel: string;
    breakeven: number | null;
}

export interface CoveredCallEligibility {
    symbol: string;
    shares: number;
    shortCalls: number;
    uncoveredLots: number;
    avgCost: number;
    currentPrice: number;
}

export interface BuiltPromptPair {
    systemPrompt: string;
    userPrompt: string;
    combinedCopyPrompt: string;
}

function fmtMoney(val: number | undefined | null, decimals = 2): string {
    if (val === undefined || val === null || isNaN(Number(val))) return '0.00';
    return Number(val).toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    });
}

function getIsoToday(referenceDate?: string): string {
    if (referenceDate && /^\d{4}-\d{2}-\d{2}$/.test(referenceDate)) {
        return referenceDate;
    }
    return new Date().toISOString().split('T')[0];
}

function formatReadableDate(isoDate: string): string {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    return dt.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC'
    });
}

export function computeOptionDte(expiration?: string | null, referenceDate?: string): number | null {
    if (!expiration || !/^\d{4}-\d{2}-\d{2}$/.test(expiration)) return null;
    const todayIso = getIsoToday(referenceDate);
    const [ey, em, ed] = expiration.split('-').map(Number);
    const [ty, tm, td] = todayIso.split('-').map(Number);
    const expMs = Date.UTC(ey, em - 1, ed);
    const todayMs = Date.UTC(ty, tm - 1, td);
    return Math.round((expMs - todayMs) / 86400000);
}

export function computeOptionBreakeven(opt: OptionHolding): number | null {
    const strike = opt.strike !== null && opt.strike !== undefined ? parseFloat(String(opt.strike)) : NaN;
    if (isNaN(strike)) return null;
    const avg = Math.abs(opt.avgCost || 0);
    if (opt.optionType === 'Call') return strike + avg;
    if (opt.optionType === 'Put') return Math.max(0, strike - avg);
    return null;
}

export function computeOptionMoneyness(opt: OptionHolding, spotPrice: number | null): string {
    const strike = opt.strike !== null && opt.strike !== undefined ? parseFloat(String(opt.strike)) : NaN;
    if (spotPrice === null || spotPrice <= 0 || isNaN(strike) || strike <= 0) {
        return 'Spot N/A';
    }
    if (opt.optionType === 'Call') {
        const pct = ((spotPrice - strike) / strike) * 100;
        if (pct > 0.5) return `${pct.toFixed(1)}% ITM`;
        if (pct < -0.5) return `${Math.abs(pct).toFixed(1)}% OTM`;
        return 'ATM';
    }
    if (opt.optionType === 'Put') {
        const pct = ((strike - spotPrice) / strike) * 100;
        if (pct > 0.5) return `${pct.toFixed(1)}% ITM`;
        if (pct < -0.5) return `${Math.abs(pct).toFixed(1)}% OTM`;
        return 'ATM';
    }
    return 'Spread';
}

export function enrichOptionHolding(
    opt: OptionHolding,
    stockHoldings: StockHolding[],
    marketPrices: Record<string, number> = {},
    referenceDate?: string
): EnrichedOptionMetrics {
    const stockMatch = stockHoldings.find((s) => s.symbol === opt.symbol);
    const spotCandidate = marketPrices[opt.symbol] ?? stockMatch?.currentPrice ?? null;
    const spotPrice = spotCandidate && spotCandidate > 0 ? spotCandidate : null;

    return {
        holding: opt,
        dte: computeOptionDte(opt.expiration, referenceDate),
        spotPrice,
        moneynessLabel: computeOptionMoneyness(opt, spotPrice),
        breakeven: computeOptionBreakeven(opt)
    };
}

export function computeCoveredCallEligibility(
    stockHoldings: StockHolding[],
    optionHoldings: OptionHolding[]
): CoveredCallEligibility[] {
    return stockHoldings
        .filter((s) => s.quantity >= 100)
        .map((s) => {
            const shortCalls = optionHoldings
                .filter((o) => o.symbol === s.symbol && o.positionType === 'Short' && o.optionType === 'Call')
                .reduce((sum, o) => sum + (o.quantity || 0), 0);
            const totalEligibleLots = Math.floor(s.quantity / 100);
            const uncoveredLots = Math.max(0, totalEligibleLots - shortCalls);
            return {
                symbol: s.symbol,
                shares: s.quantity,
                shortCalls,
                uncoveredLots,
                avgCost: s.avgCost,
                currentPrice: s.currentPrice
            };
        })
        .sort((a, b) => b.uncoveredLots - a.uncoveredLots || b.shares - a.shares);
}

export function buildEnrichedPortfolioSnapshot(ctx: PortfolioPromptContextInput): string {
    const totalStockVal = ctx.stockPortfolioValue || ctx.stockHoldings.reduce((s, h) => s + h.marketValue, 0);
    const sortedStocks = [...ctx.stockHoldings].sort((a, b) => b.marketValue - a.marketValue);

    const stockLines =
        sortedStocks
            .map((s) => {
                const weight = totalStockVal > 0 ? (s.marketValue / totalStockVal) * 100 : 0;
                const plSign = s.unrealizedPL >= 0 ? '+' : '';
                return `- ${s.symbol} (${weight.toFixed(1)}% wt): ${s.quantity} shs | Avg Cost $${fmtMoney(s.avgCost)} | Last $${fmtMoney(s.currentPrice)} | Value $${fmtMoney(s.marketValue)} | Unrealized ${plSign}$${fmtMoney(s.unrealizedPL)} (${plSign}${s.unrealizedPercent.toFixed(1)}%)`;
            })
            .join('\n') || 'No open stock holdings.';

    const enrichedOptions = ctx.optionHoldings.map((o) =>
        enrichOptionHolding(o, ctx.stockHoldings, ctx.marketPrices || {}, ctx.referenceDate)
    );

    const optionLines =
        enrichedOptions
            .map((e) => {
                const o = e.holding;
                const dteStr = e.dte !== null ? (e.dte < 0 ? `EXPIRED (${e.dte}d)` : `${e.dte} DTE`) : 'DTE N/A';
                const beStr = e.breakeven !== null ? `Breakeven $${fmtMoney(e.breakeven)}` : '';
                const spotStr = e.spotPrice !== null ? `Spot $${fmtMoney(e.spotPrice)}` : '';
                return `- ${o.symbol}: ${o.quantity}x ${o.positionType} ${o.optionType || o.strategyName || 'Option'} $${o.strike ?? 'N/A'} Exp ${o.expiration || 'N/A'} [${dteStr} | ${e.moneynessLabel}] | Avg Prem $${fmtMoney(o.avgCost)} (Net $${fmtMoney(o.totalCost)}) | ${[spotStr, beStr].filter(Boolean).join(' | ')}`;
            })
            .join('\n') || 'No active options or spread positions.';

    const ccEligible = computeCoveredCallEligibility(ctx.stockHoldings, ctx.optionHoldings);
    const ccLines =
        ccEligible.length > 0
            ? ccEligible
                .map(
                    (c) =>
                        `- ${c.symbol}: ${c.shares} shs (${c.shortCalls} Short Call(s) active -> ${c.uncoveredLots} uncovered 100-sh lot(s) available for CCs; Avg Cost $${fmtMoney(c.avgCost)}, Last $${fmtMoney(c.currentPrice)})`
                )
                .join('\n')
            : 'No 100+ share stock lots currently held.';

    // Compact realized performance & style profile
    const stratBreakdown = computeOptionStrategyBreakdown(ctx.realizedOptionsRecords);
    const topStrats = stratBreakdown
        .sort((a, b) => b.trades - a.trades)
        .slice(0, 3)
        .map((s) => `${s.strategy}: ${s.trades} trades (${s.winRate.toFixed(0)}% win, ${s.totalPL >= 0 ? '+' : ''}$${fmtMoney(s.totalPL)})`)
        .join('; ');

    const attribution = computeTickerAttribution(ctx.realizedStockRecords, ctx.realizedOptionsRecords, ctx.stockHoldings, 'ALL');
    const topWinners = attribution
        .filter((a) => a.totalRealizedPL > 0)
        .sort((a, b) => b.totalRealizedPL - a.totalRealizedPL)
        .slice(0, 3)
        .map((a) => `${a.ticker} (+$${fmtMoney(a.totalRealizedPL)})`)
        .join(', ');
    const topDrags = attribution
        .filter((a) => a.totalRealizedPL < 0)
        .sort((a, b) => a.totalRealizedPL - b.totalRealizedPL)
        .slice(0, 2)
        .map((a) => `${a.ticker} ($${fmtMoney(a.totalRealizedPL)})`)
        .join(', ');

    const totalUnrealized = ctx.stockHoldings.reduce((sum, s) => sum + s.unrealizedPL, 0);

    return `=== INVESTOR PORTFOLIO SNAPSHOT ===
ACCOUNTING METHOD: ${ctx.costBasisMethod || 'FIFO'} (Stock P/L and Option P/L tracked separately 1:1 with broker statements)
TOTAL STOCK MARKET VALUE: $${fmtMoney(totalStockVal)} | UNREALIZED STOCK P/L: ${totalUnrealized >= 0 ? '+' : ''}$${fmtMoney(totalUnrealized)}
REALIZED NET P/L TO DATE: ${ctx.totalRealizedPL >= 0 ? '+' : ''}$${fmtMoney(ctx.totalRealizedPL)} (Stock + Option combined)
${topStrats ? `REALIZED OPTIONS PROFILE: ${topStrats}` : ''}
${topWinners ? `TOP REALIZED CONTRIBUTORS: ${topWinners}` : ''}${topDrags ? ` | BIGGEST REALIZED DRAGS: ${topDrags}` : ''}

STOCKS HELD (Sorted by Weight):
${stockLines}

ACTIVE OPTIONS & SPREADS (Pre-Computed DTE, Moneyness & Breakeven):
${optionLines}

COVERED CALL ELIGIBILITY (100+ Share Lots):
${ccLines}
=== END PORTFOLIO SNAPSHOT ===`;
}

const VERIFICATION_CONTRACT = `DATA INTEGRITY & ANTI-HALLUCINATION RULES (STRICT):
1. Use the exact portfolio quantities, weights, cost basis, DTE, moneyness, and breakevens provided in the snapshot—do not recalculate them incorrectly.
2. When Google Search Grounding is active, verify today's live prices, index/VIX levels, upcoming earnings dates, and recent corporate catalysts.
3. NEVER fabricate exact numbers, earnings dates, analyst price targets, or IV rank. If a live market figure cannot be verified from the snapshot or web search, explicitly label it "Unverified" rather than guessing.
4. Keep Stock P/L and Option P/L analysis clearly distinguished, and only recommend liquid mid-to-large-cap securities (market cap > $5B) when suggesting new ideas.`;

export function buildDailyPortfolioPrompt(params: {
    portfolio: PortfolioPromptContextInput;
    preset: ResearchPreset;
    enableSearch: boolean;
    customNotes?: string;
}): BuiltPromptPair {
    const todayIso = getIsoToday(params.portfolio.referenceDate);
    const todayDate = formatReadableDate(todayIso);
    const snapshot = buildEnrichedPortfolioSnapshot(params.portfolio);
    const notesBlock = params.customNotes?.trim()
        ? `\n=== INVESTOR CUSTOM PREFERENCES & CONSTRAINTS ===\n${params.customNotes.trim()}\n=== END PREFERENCES ===\n`
        : '';

    const searchDirective = params.enableSearch
        ? 'GOOGLE SEARCH GROUNDING IS ACTIVE: Retrieve live market indices (S&P 500, Nasdaq, 10Y Treasury Yield, VIX), breaking news, and verified upcoming earnings dates.'
        : 'STANDARD AI MODE (NO LIVE WEB SEARCH): Base your analysis strictly on the provided portfolio snapshot and known fundamentals. Explicitly mark live intraday prices, today\'s news, and unverified upcoming earnings dates as "Unverified (Search Off)".';

    const systemPrompt = `You are a senior institutional portfolio manager, equity research director, and options risk specialist.
${VERIFICATION_CONTRACT}
${searchDirective}
Write crisp, high-conviction, decision-oriented Markdown (use tables where requested, avoid filler prose).`;

    let sectionInstructions = '';
    if (params.preset === 'options_wheel') {
        sectionInstructions = `Generate an **Options & Wheel Risk Desk Briefing** for ${todayDate} with these exact Markdown sections:
## 1. ⚡ Active Options Expiration, Assignment & Roll Desk
- Provide a Markdown table for every active option: \`Contract | DTE | Moneyness | Breakeven | Earnings Trap? | Action (Hold / Close / Roll)\`.
- Flag any contract with <= 21 DTE, ITM assignment risk, or earnings scheduled *before* expiration.
- For any contract needing action, specify concrete roll mechanics (target strike, expiry window, and debit/credit goal).

## 2. 🎡 Covered Call Playbook (100+ Share Lots)
- Review every uncovered 100+ share lot listed in the snapshot.
- Suggest specific delta/strike zones (respecting the investor's avg cost so shares aren't called away below cost unless intentional) and warn against writing calls across imminent earnings.

## 3. 🎯 Cash-Secured Put (Wheel) & Income Candidates
- Propose 2–3 liquid (> $5B cap) Wheel / CSP candidates aligned with the investor's realized style & custom notes.
- For each: Ticker, Core Thesis, Target Strike & 30–45 DTE Window, Key Support, and Invalidation Level.

## 4. 🌐 Macro Volatility & Prioritized Actions Today
- VIX / rates context for option sellers and **3 prioritized options actions** to take today.`;
    } else if (params.preset === 'earnings_risk') {
        sectionInstructions = `Generate an **Earnings & Catalyst Risk Radar** for ${todayDate} with these exact Markdown sections:
## 1. 📅 Upcoming Earnings & Catalyst Calendar (All Holdings)
- Provide a Markdown table across all held stocks: \`Ticker | Weight % | Next Earnings Date | Days Away | Active Options Exposed? | Risk Level\`.
- Highlight any ticker reporting within the next 21 days (mark as "Unverified" if date cannot be confirmed).

## 2. ⚠️ High-Impact Event Deep Dives
- Deep dive into the 3–4 nearest or highest-weight upcoming catalysts: what the market is watching (revenue/margin/guidance drivers) and historical post-earnings volatility considerations.

## 3. 🛡️ Pre-Earnings Options & Hedge Playbook
- Identify any short calls/puts expiring *after* an upcoming earnings release (earnings trap!).
- Recommend concrete risk-management steps: close early, roll past/before earnings, trim oversized weights, or hold through.`;
    } else if (params.preset === 'quick_brief') {
        sectionInstructions = `Generate a concise **1-Minute Morning Executive Brief** for ${todayDate} (keep total length tight and scannable):
## 1. 🌐 Market Pulse (3 Bullets)
- S&P 500, Nasdaq, VIX, 10Y Yield, and today's #1 macro driver.

## 2. 📊 Top Movers & Urgent Risks
- Only highlight the 3–4 most impactful held tickers today (biggest moves, breaking news, or earnings within 14 days) and any urgent option alerts (<14 DTE or ITM).

## 3. ✅ Top 3 Prioritized Actions Today
- 3 concrete, numbered actions ranked by urgency (specify ticker, exact position context, and trigger price).`;
    } else {
        sectionInstructions = `Generate a comprehensive **Daily Institutional Portfolio Briefing** for ${todayDate} with these exact Markdown sections:
## 1. 🌐 Daily Macro Pulse & Portfolio Impact
- Live status of S&P 500, Nasdaq, 10-Year Treasury Yield, and CBOE VIX, plus today's primary macro drivers and how they affect this portfolio's dominant sectors.

## 2. 📋 Held Stocks: Complete Risk & Catalyst Matrix
- First, provide a compact Markdown table covering **every held stock** so zero holdings are skipped:
  \`Ticker | Weight % | Unrealized P/L | Next Earnings | Key Support / Resistance | Status\`
- Then provide focused **Deep Dives on the Top 4–5 Priority Holdings** (prioritize largest portfolio weights, imminent catalysts/earnings, or big movers): price action, key catalyst, valuation/consensus, and technical levels.

## 3. ⚡ Active Options & Expiration Risk Radar
- Review every open contract using the pre-computed DTE, moneyness, and breakeven: flag <= 21 DTE, ITM assignment risk, and **Earnings-Before-Expiration traps**.
- Give clear Hold / Close / Roll guidance for each position.

## 4. 🎯 Portfolio Health, Covered Calls & Top 3 Tactical Actions
- Concentration & sector risk check (using exact Weight %).
- Covered call writing opportunities on uncovered 100+ share lots (noting cost basis).
- **3 prioritized tactical action items** for today with specific price/strike triggers.

## 5. 🚀 High-Conviction Synergistic & Wheel Opportunities
- 2–3 liquid (> $5B market cap) ideas aligned with the investor's portfolio profile (value-chain synergy, pullback near support, or CSP/Wheel setup): Ticker, Thesis, Entry Zone / Strike, Catalyst, and Invalidation Level.`;
    }

    const userPrompt = `Date: ${todayDate}

${snapshot}
${notesBlock}
${sectionInstructions}`;

    return {
        systemPrompt,
        userPrompt,
        combinedCopyPrompt: `${systemPrompt}\n\n${userPrompt}`
    };
}

export function buildSingleTickerPrompt(params: {
    symbol: string;
    portfolio: PortfolioPromptContextInput;
    enableSearch: boolean;
    customNotes?: string;
}): BuiltPromptPair & { hasPosition: boolean } {
    const sym = params.symbol.trim().toUpperCase();
    const todayIso = getIsoToday(params.portfolio.referenceDate);
    const todayDate = formatReadableDate(todayIso);

    const stockHolding = params.portfolio.stockHoldings.find((s) => s.symbol === sym);
    const openOptions = params.portfolio.optionHoldings
        .filter((o) => o.symbol === sym)
        .map((o) => enrichOptionHolding(o, params.portfolio.stockHoldings, params.portfolio.marketPrices || {}, params.portfolio.referenceDate));

    const realizedStocks = params.portfolio.realizedStockRecords.filter((r) => r.ticker === sym);
    const realizedOpts = params.portfolio.realizedOptionsRecords.filter((r) => r.ticker === sym);
    const realizedStockPL = realizedStocks.reduce((sum, r) => sum + r.profit, 0);
    const realizedOptPL = realizedOpts.reduce((sum, r) => sum + r.profit, 0);

    const hasPosition = Boolean(stockHolding || openOptions.length > 0 || realizedStocks.length > 0 || realizedOpts.length > 0);

    let positionContext = '';
    if (hasPosition) {
        const totalVal = params.portfolio.stockPortfolioValue || 0;
        const weight = stockHolding && totalVal > 0 ? (stockHolding.marketValue / totalVal) * 100 : 0;
        const stockStr = stockHolding
            ? `Open Stock: ${stockHolding.quantity} shs | Avg Cost $${fmtMoney(stockHolding.avgCost)} | Last $${fmtMoney(stockHolding.currentPrice)} | Value $${fmtMoney(stockHolding.marketValue)} (${weight.toFixed(1)}% of stock portfolio) | Unrealized ${stockHolding.unrealizedPL >= 0 ? '+' : ''}$${fmtMoney(stockHolding.unrealizedPL)} (${stockHolding.unrealizedPercent.toFixed(1)}%)`
            : 'Open Stock: None currently held.';

        const optStr =
            openOptions.length > 0
                ? openOptions
                    .map((e) => {
                        const o = e.holding;
                        const dteStr = e.dte !== null ? `${e.dte} DTE` : 'DTE N/A';
                        const beStr = e.breakeven !== null ? `BE $${fmtMoney(e.breakeven)}` : '';
                        return `  - ${o.quantity}x ${o.positionType} ${o.optionType || o.strategyName} $${o.strike ?? 'N/A'} Exp ${o.expiration || 'N/A'} [${dteStr} | ${e.moneynessLabel} | Avg Prem $${fmtMoney(o.avgCost)} | ${beStr}]`;
                    })
                    .join('\n')
                : '  - None';

        const histStr = `Historical Realized P/L on ${sym}: Stock ${realizedStockPL >= 0 ? '+' : ''}$${fmtMoney(realizedStockPL)} (${realizedStocks.length} sells) | Options ${realizedOptPL >= 0 ? '+' : ''}$${fmtMoney(realizedOptPL)} (${realizedOpts.length} closed contracts)`;

        positionContext = `\n=== YOUR CURRENT POSITION & HISTORY IN ${sym} ===
${stockStr}
Active Options on ${sym}:
${optStr}
${histStr}
=== END POSITION CONTEXT ===\n`;
    }

    const notesBlock = params.customNotes?.trim()
        ? `\n=== INVESTOR CUSTOM PREFERENCES ===\n${params.customNotes.trim()}\n=== END PREFERENCES ===\n`
        : '';

    const searchDirective = params.enableSearch
        ? `GOOGLE SEARCH GROUNDING IS ACTIVE: Verify live quote, recent earnings report, upcoming earnings date, analyst targets, and breaking news for ${sym}.`
        : `STANDARD AI MODE (NO LIVE WEB SEARCH): Mark live price, intraday % change, and unverified upcoming earnings dates as "Unverified (Search Off)".`;

    const systemPrompt = `You are a senior equity research analyst and options strategist.
${VERIFICATION_CONTRACT}
${searchDirective}
Output clean, institutional Markdown.`;

    const positionPlaybookSection = hasPosition
        ? `## 5. 🎯 Personalized Position Management Playbook (${sym})
- Address the investor's **exact existing position** above (cost basis, portfolio weight, and active options).
- Provide explicit scenario guidance: Hold vs Trim vs Add levels, roll/assignment guidance for any open options, and Covered Call strike suggestions if holding 100+ shares.`
        : `## 5. 💡 Entry Strategy & Verdict
- Bottom-line investment verdict (Strong Buy / Buy / Hold / Avoid) with recommended accumulation zone, Cash-Secured Put strike/DTE idea (if suitable), and clear thesis invalidation level.`;

    const userPrompt = `Conduct an institutional deep-dive research memo on **${sym}** for ${todayDate}.
${positionContext}${notesBlock}
Structure your report with these exact Markdown sections:

## 1. 📊 Executive Summary & Market Snapshot
- Current price, intraday % change, 52-week range, market cap, and core revenue/growth drivers (mark any unverified live figure clearly).

## 2. 🐂 Bull Case vs 🐻 Bear Case
- Top 3 Bullish catalysts / competitive moats.
- Top 3 Bearish risks / valuation or execution threats.

## 3. 🎯 Valuation, Fundamentals & Earnings Calendar
- Key metrics (P/E, Forward P/E, YoY Revenue Growth, Free Cash Flow margin), next scheduled earnings date, and Wall Street consensus target range.

## 4. ⚡ Technical Levels & Options Volatility Playbook
- Key support/resistance zones, 50/200 DMA trend context, implied volatility regime, and whether earnings fall inside standard 30–45 DTE option cycles.

${positionPlaybookSection}`;

    return {
        systemPrompt,
        userPrompt,
        combinedCopyPrompt: `${systemPrompt}\n\n${userPrompt}`,
        hasPosition
    };
}

export function buildFollowUpSystemPrompt(params: {
    report: string;
    portfolio: PortfolioPromptContextInput;
    customNotes?: string;
    enableSearch: boolean;
}): string {
    const todayIso = getIsoToday(params.portfolio.referenceDate);
    const todayDate = formatReadableDate(todayIso);
    const snapshot = buildEnrichedPortfolioSnapshot(params.portfolio);
    const notesBlock = params.customNotes?.trim()
        ? `\nINVESTOR PREFERENCES: ${params.customNotes.trim()}\n`
        : '';

    return `You are a senior institutional portfolio manager and options risk specialist answering follow-up questions on ${todayDate}.
${VERIFICATION_CONTRACT}
${params.enableSearch ? 'Google Search Grounding is active—use it to verify any new tickers or live data asked about.' : 'Standard AI mode (no live web search)—label unverified live quotes/dates clearly.'}
${notesBlock}
=== DAILY RESEARCH REPORT ALREADY GENERATED ===
${params.report}
=== END REPORT ===

${snapshot}

Answer the investor's follow-up questions directly, concisely, and accurately in clean Markdown, referencing their exact holdings, strikes, DTEs, breakevens, and report findings.`;
}
