import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { analyzeOptionsLedger } from '../src/engine/optionsEngine';
import { analyzeStockLedger } from '../src/engine/taxLots';
import {
    buildDailyPortfolioPrompt,
    buildFollowUpSystemPrompt,
    buildSingleTickerPrompt,
    computeCoveredCallEligibility,
    computeOptionBreakeven,
    computeOptionDte,
    computeOptionMoneyness,
    type PortfolioPromptContextInput,
    type ResearchPreset
} from '../src/services/researchPrompts';
import type { Transaction } from '../src/types/portfolio';

describe('Deterministic Research Prompts Engine', () => {
    const transactions: Transaction[] = JSON.parse(
        readFileSync(resolve(__dirname, '../portfolio.json'), 'utf-8')
    );

    const stockAnalysis = analyzeStockLedger(transactions, { SOFI: 20.5, LMND: 50.0, NVDA: 200.0 }, 'FIFO');
    const optAnalysis = analyzeOptionsLedger(transactions);
    const stockPortfolioValue = stockAnalysis.holdings.reduce((s, h) => s + h.marketValue, 0);
    const totalRealizedPL =
        stockAnalysis.realizedRecords.reduce((s, r) => s + r.profit, 0) +
        optAnalysis.realizedRecords.reduce((s, r) => s + r.profit, 0);

    const portfolioCtx: PortfolioPromptContextInput = {
        stockHoldings: stockAnalysis.holdings,
        optionHoldings: optAnalysis.holdings,
        realizedStockRecords: stockAnalysis.realizedRecords,
        realizedOptionsRecords: optAnalysis.realizedRecords,
        stockPortfolioValue,
        totalRealizedPL,
        costBasisMethod: 'FIFO',
        marketPrices: { SOFI: 20.5, LMND: 50.0, NVDA: 200.0 },
        referenceDate: '2026-09-14'
    };

    it('deterministically computes Option DTE, Moneyness, Breakeven, and Covered Call eligibility', () => {
        expect(computeOptionDte('2026-09-18', '2026-09-14')).toBe(4);
        expect(computeOptionDte('2026-09-10', '2026-09-14')).toBe(-4);

        const sofiOpt = optAnalysis.holdings.find((o) => o.symbol === 'SOFI')!;
        expect(sofiOpt).toBeDefined();
        // SOFI $19 Call with spot $20.50 -> (20.5 - 19)/19 = 7.9% ITM
        expect(computeOptionMoneyness(sofiOpt, 20.5)).toBe('7.9% ITM');
        // Breakeven = 19 + ~0.85 = ~19.85
        expect(Number(computeOptionBreakeven(sofiOpt)!.toFixed(2))).toBe(19.85);

        // SOFI holds 500 shares and 2 Short Calls -> 3 uncovered 100-share lots available for CCs
        const ccEligible = computeCoveredCallEligibility(stockAnalysis.holdings, optAnalysis.holdings);
        const sofiCC = ccEligible.find((c) => c.symbol === 'SOFI');
        expect(sofiCC).toBeDefined();
        expect(sofiCC!.shares).toBe(500);
        expect(sofiCC!.shortCalls).toBe(2);
        expect(sofiCC!.uncoveredLots).toBe(3);
    });

    it('generates all 4 Daily Portfolio presets with anti-hallucination rules and custom notes', () => {
        const presets: ResearchPreset[] = ['balanced', 'options_wheel', 'earnings_risk', 'quick_brief'];

        presets.forEach((preset) => {
            const built = buildDailyPortfolioPrompt({
                portfolio: portfolioCtx,
                preset,
                enableSearch: true,
                customNotes: 'Available cash: $5,000 for CSPs; avoid biotech.'
            });

            expect(built.systemPrompt).toContain('ANTI-HALLUCINATION');
            expect(built.userPrompt).toContain('4 DTE');
            expect(built.userPrompt).toContain('7.9% ITM');
            expect(built.userPrompt).toContain('3 uncovered 100-sh lot(s)');
            expect(built.userPrompt).toContain('Available cash: $5,000');
            expect(built.combinedCopyPrompt).toContain(built.userPrompt);
        });
    });

    it('builds position-aware Single Ticker prompt for held tickers and entry prompt for unheld tickers', () => {
        const heldPrompt = buildSingleTickerPrompt({
            symbol: 'SOFI',
            portfolio: portfolioCtx,
            enableSearch: true
        });
        expect(heldPrompt.hasPosition).toBe(true);
        expect(heldPrompt.userPrompt).toContain('YOUR CURRENT POSITION & HISTORY IN SOFI');
        expect(heldPrompt.userPrompt).toContain('500 shs');
        expect(heldPrompt.userPrompt).toContain('Personalized Position Management Playbook (SOFI)');

        const unheldPrompt = buildSingleTickerPrompt({
            symbol: 'AAPL',
            portfolio: portfolioCtx,
            enableSearch: false
        });
        expect(unheldPrompt.hasPosition).toBe(false);
        expect(unheldPrompt.userPrompt).not.toContain('YOUR CURRENT POSITION & HISTORY');
        expect(unheldPrompt.userPrompt).toContain('Entry Strategy & Verdict');
        expect(unheldPrompt.systemPrompt).toContain('Unverified (Search Off)');
    });

    it('builds native systemInstruction prompt for Follow-Up Copilot', () => {
        const sys = buildFollowUpSystemPrompt({
            report: '# Daily Briefing Sample',
            portfolio: portfolioCtx,
            customNotes: 'Focus on Wheel strategy',
            enableSearch: true
        });
        expect(sys).toContain('# Daily Briefing Sample');
        expect(sys).toContain('INVESTOR PORTFOLIO SNAPSHOT');
        expect(sys).toContain('Focus on Wheel strategy');
    });
});
