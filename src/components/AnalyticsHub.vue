<script setup lang="ts">
import { Chart, type ChartConfiguration, registerables } from 'chart.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  computeAdvancedPerformanceMetrics,
  computeHeatmapMatrix,
  computeMonthlyPerformance,
  computeTickerAttribution,
  type TickerAttributionRow
} from '../engine/analytics';
import { useCurrencyStore } from '../stores/currency';
import { usePortfolioStore } from '../stores/portfolio';

Chart.register(...registerables);

const store = usePortfolioStore();
const currencyStore = useCurrencyStore();

const showAnalyticsHub = ref(true);
const activeTab = ref<'chart' | 'matrix' | 'attribution'>('chart');
const chartMode = ref<'cumulative' | 'monthly'>('cumulative');
const assetFilter = ref<'all' | 'stock' | 'option'>('all');
const currentYear = new Date().getFullYear().toString();
const yearFilter = ref(currentYear);

// Ticker Attribution filters & sort
const attrYearFilter = ref<string>('ALL');
const attrSearch = ref('');
const attrSortKey = ref<keyof TickerAttributionRow>('combinedNetPL');
const attrSortAsc = ref(false);

// Heatmap drill-down state ("YYYY-MM" or null)
const selectedHeatmapMonth = ref<{ key: string; label: string } | null>(null);

const availableYears = computed(() => {
  const yearSet = new Set<string>();
  yearSet.add(currentYear);
  store.realizedStockRecords.forEach(r => { if (r.year) yearSet.add(r.year); });
  store.realizedOptionsRecords.forEach(r => { if (r.year) yearSet.add(r.year); });
  return Array.from(yearSet).sort().reverse();
});

const perfData = computed(() => {
  return computeMonthlyPerformance(
    store.realizedStockRecords,
    store.realizedOptionsRecords,
    assetFilter.value,
    yearFilter.value
  );
});

const advMetrics = computed(() => {
  return computeAdvancedPerformanceMetrics(
    store.realizedStockRecords,
    store.realizedOptionsRecords,
    assetFilter.value,
    yearFilter.value
  );
});

const heatmapMatrix = computed(() => {
  return computeHeatmapMatrix(
    store.realizedStockRecords,
    store.realizedOptionsRecords,
    availableYears.value,
    assetFilter.value
  );
});

const heatmapMonthRecords = computed(() => {
  if (!selectedHeatmapMonth.value) return [];
  const key = selectedHeatmapMonth.value.key;
  const rows: Array<{
    id: string;
    date: string;
    ticker: string;
    assetType: string;
    detail: string;
    quantity: number;
    profit: number;
    returnPct: number;
  }> = [];

  if (assetFilter.value === 'all' || assetFilter.value === 'stock') {
    store.realizedStockRecords
      .filter(r => r.date && r.date.startsWith(key))
      .forEach(r => {
        rows.push({
          id: `stk_${r.id}`,
          date: r.date,
          ticker: r.ticker,
          assetType: 'Stock',
          detail: `Sell ${r.quantity} shs (${r.term || 'Realized'})`,
          quantity: r.quantity,
          profit: r.profit,
          returnPct: r.returnPct
        });
      });
  }
  if (assetFilter.value === 'all' || assetFilter.value === 'option') {
    store.realizedOptionsRecords
      .filter(r => r.date && r.date.startsWith(key))
      .forEach(r => {
        rows.push({
          id: `opt_${r.id}`,
          date: r.date,
          ticker: r.ticker,
          assetType: 'Option',
          detail: `${r.strategy || r.optionType} $${r.strike ?? ''} (${r.closingType})`,
          quantity: r.quantity,
          profit: r.profit,
          returnPct: r.returnPct
        });
      });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
});

function toggleHeatmapMonth(year: string, monthIndex: number, monthName: string, hasActivity: boolean) {
  if (!hasActivity) return;
  const key = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  if (selectedHeatmapMonth.value?.key === key) {
    selectedHeatmapMonth.value = null;
  } else {
    selectedHeatmapMonth.value = { key, label: `${monthName} ${year}` };
  }
}

const rawAttribution = computed(() => {
  return computeTickerAttribution(
    store.realizedStockRecords,
    store.realizedOptionsRecords,
    store.stockHoldings,
    attrYearFilter.value
  );
});

const filteredAttribution = computed(() => {
  let list = [...rawAttribution.value];
  if (attrSearch.value.trim()) {
    const q = attrSearch.value.trim().toLowerCase();
    list = list.filter(r => r.ticker.toLowerCase().includes(q));
  }
  list.sort((a, b) => {
    const valA = a[attrSortKey.value];
    const valB = b[attrSortKey.value];
    if (typeof valA === 'string' && typeof valB === 'string') {
      return attrSortAsc.value ? valA.localeCompare(valB) : valB.localeCompare(valA);
    }
    const nA = Number(valA) || 0;
    const nB = Number(valB) || 0;
    return attrSortAsc.value ? nA - nB : nB - nA;
  });
  return list;
});

const maxAbsAttrPL = computed(() => {
  const max = filteredAttribution.value.reduce((m, r) => Math.max(m, Math.abs(r.combinedNetPL)), 0);
  return max > 0 ? max : 1;
});

const attrTotals = computed(() => {
  return filteredAttribution.value.reduce(
    (acc, r) => {
      acc.stockRealizedPL += r.stockRealizedPL;
      acc.optionRealizedPL += r.optionRealizedPL;
      acc.totalRealizedPL += r.totalRealizedPL;
      acc.unrealizedStockPL += r.unrealizedStockPL;
      acc.combinedNetPL += r.combinedNetPL;
      acc.totalTrades += r.totalTrades;
      acc.totalFees += r.totalFees;
      return acc;
    },
    {
      stockRealizedPL: 0,
      optionRealizedPL: 0,
      totalRealizedPL: 0,
      unrealizedStockPL: 0,
      combinedNetPL: 0,
      totalTrades: 0,
      totalFees: 0
    }
  );
});

function toggleAttrSort(key: keyof TickerAttributionRow) {
  if (attrSortKey.value === key) {
    attrSortAsc.value = !attrSortAsc.value;
  } else {
    attrSortKey.value = key;
    attrSortAsc.value = false;
  }
}

function formatRatio(val: number | null): string {
  if (val === null) return '—';
  if (!isFinite(val)) return '∞';
  return `${val.toFixed(2)}x`;
}

let perfChartInstance: Chart | null = null;

function renderPerformanceChart() {
  nextTick(() => {
    const canvas = document.getElementById('performanceChartCanvas') as HTMLCanvasElement | null;
    if (!canvas) return;

    const months = perfData.value.months;
    const isMonthly = chartMode.value === 'monthly';
    const labels = months.map(m => (yearFilter.value === 'ALL' ? m.label : m.shortMonth) || m.label);
    const values = months.map(m => isMonthly ? m.profit : m.cumulative);
    const barColors = months.map(m => m.profit >= 0 ? '#10b981' : '#f43f5e');

    if (perfChartInstance) {
      perfChartInstance.destroy();
      perfChartInstance = null;
    }

    const ctx = canvas.getContext('2d');
    let gradient: any = 'rgba(16, 185, 129, 0.15)';
    if (ctx) {
      gradient = ctx.createLinearGradient(0, 0, 0, 320);
      gradient.addColorStop(0, 'rgba(16, 185, 129, 0.35)');
      gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
    }

    const config: ChartConfiguration = {
      type: isMonthly ? 'bar' : 'line',
      data: {
        labels,
        datasets: [
          {
            label: isMonthly ? 'Monthly Net P/L' : 'Cumulative Net P/L',
            data: values,
            borderColor: isMonthly ? undefined : '#10b981',
            backgroundColor: isMonthly ? barColors : gradient,
            fill: !isMonthly,
            tension: 0.35,
            borderWidth: 2,
            pointRadius: months.length > 24 ? 2 : 4,
            pointHoverRadius: 6,
            pointBackgroundColor: '#10b981'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          intersect: false,
          mode: 'index'
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#1f2937',
            borderColor: '#374151',
            borderWidth: 1,
            titleColor: '#f9fafb',
            bodyColor: '#e5e7eb',
            padding: 10,
            callbacks: {
              label: (context) => {
                const val = Number(context.raw) || 0;
                const monthItem = months[context.dataIndex];
                const lines = [
                  `${isMonthly ? 'Monthly P/L' : 'Cumulative P/L'}: ${currencyStore.formatMoney(val, { sign: true })}`
                ];
                if (!isMonthly && monthItem) {
                  lines.push(`Month Net: ${currencyStore.formatMoney(monthItem.profit, { sign: true })} (${monthItem.trades} trades)`);
                }
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(55, 65, 81, 0.3)' },
            ticks: { color: '#9ca3af', font: { size: 10 }, maxRotation: 45 }
          },
          y: {
            grid: { color: 'rgba(55, 65, 81, 0.4)' },
            ticks: {
              color: '#9ca3af',
              font: { size: 10 },
              callback: (value) => currencyStore.formatMoney(Number(value))
            }
          }
        }
      }
    };
    perfChartInstance = new Chart(canvas, config);
  });
}

watch([showAnalyticsHub, activeTab, chartMode, assetFilter, yearFilter, perfData], () => {
  if (showAnalyticsHub.value && activeTab.value === 'chart') {
    renderPerformanceChart();
  }
});

onMounted(() => {
  if (activeTab.value === 'chart') {
    renderPerformanceChart();
  }
});

onBeforeUnmount(() => {
  if (perfChartInstance) {
    perfChartInstance.destroy();
    perfChartInstance = null;
  }
});
</script>

<template>
  <div class="bg-gray-800 rounded-xl border border-gray-700 mb-8 shadow-sm overflow-hidden transition-all">
    <!-- Card Header & Top Controls -->
    <div class="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-gray-750 bg-gray-850">
      <div
        class="flex items-center justify-between cursor-pointer select-none flex-1"
        @click="showAnalyticsHub = !showAnalyticsHub"
      >
        <div class="flex items-center gap-3">
          <span class="p-2 bg-emerald-950/70 border border-emerald-800/70 rounded-lg text-emerald-400">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
            </svg>
          </span>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="text-base sm:text-lg font-bold text-white">Performance Analytics</h2>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-950 border border-emerald-800 text-emerald-300 font-mono">
                {{ perfData.stats.activeMonths }} Active Months
              </span>
            </div>
            <p class="text-xs text-gray-400 mt-0.5">Equity growth, risk ratios, monthly heatmap &amp; per-ticker attribution</p>
          </div>
        </div>
      </div>

      <!-- Right Controls: Tabs, Asset Filter & Chevron -->
      <div class="flex items-center justify-between lg:justify-end gap-3">
        <div v-show="showAnalyticsHub" class="flex flex-wrap items-center gap-2.5">
          <!-- Tab Switcher: Chart vs Matrix vs Attribution -->
          <div class="flex bg-gray-900/80 p-1 rounded-lg border border-gray-700 text-xs">
            <button
              type="button"
              @click="activeTab = 'chart'"
              :class="activeTab === 'chart' ? 'bg-emerald-600 text-white font-semibold shadow' : 'text-gray-400 hover:text-white'"
              class="px-2.5 py-1 rounded transition flex items-center gap-1.5 cursor-pointer"
            >
              <span>Chart View</span>
            </button>
            <button
              type="button"
              @click="activeTab = 'matrix'"
              :class="activeTab === 'matrix' ? 'bg-emerald-600 text-white font-semibold shadow' : 'text-gray-400 hover:text-white'"
              class="px-2.5 py-1 rounded transition flex items-center gap-1.5 cursor-pointer"
            >
              <span>Monthly Heatmap</span>
            </button>
            <button
              type="button"
              @click="activeTab = 'attribution'"
              :class="activeTab === 'attribution' ? 'bg-emerald-600 text-white font-semibold shadow' : 'text-gray-400 hover:text-white'"
              class="px-2.5 py-1 rounded transition flex items-center gap-1.5 cursor-pointer"
            >
              <span>Ticker Attribution</span>
            </button>
          </div>

          <!-- Asset Filter (Chart & Heatmap tabs) -->
          <div v-if="activeTab !== 'attribution'" class="flex bg-gray-900/80 p-1 rounded-lg border border-gray-700 text-xs">
            <button
              type="button"
              @click="assetFilter = 'all'"
              :class="assetFilter === 'all' ? 'bg-gray-700 text-emerald-400 font-semibold' : 'text-gray-400 hover:text-gray-200'"
              class="px-2.5 py-1 rounded transition cursor-pointer"
            >
              All
            </button>
            <button
              type="button"
              @click="assetFilter = 'stock'"
              :class="assetFilter === 'stock' ? 'bg-gray-700 text-emerald-400 font-semibold' : 'text-gray-400 hover:text-gray-200'"
              class="px-2.5 py-1 rounded transition cursor-pointer"
            >
              Stocks
            </button>
            <button
              type="button"
              @click="assetFilter = 'option'"
              :class="assetFilter === 'option' ? 'bg-gray-700 text-emerald-400 font-semibold' : 'text-gray-400 hover:text-gray-200'"
              class="px-2.5 py-1 rounded transition cursor-pointer"
            >
              Options
            </button>
          </div>
        </div>

        <!-- Chevron Toggle -->
        <button
          type="button"
          @click="showAnalyticsHub = !showAnalyticsHub"
          class="text-emerald-400 hover:text-emerald-300 p-1 transition cursor-pointer"
          title="Toggle Performance Analytics"
        >
          <svg :class="{ 'rotate-180': showAnalyticsHub }" class="w-5 h-5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Card Body -->
    <div v-show="showAnalyticsHub" class="p-4 sm:p-6 space-y-4">
      <!-- ==================== TAB 1: CHART VIEW ==================== -->
      <template v-if="activeTab === 'chart'">
        <!-- Sub-toolbar (View Mode & Year Filter) -->
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-700/60">
          <div class="flex items-center gap-1.5">
            <span class="text-xs text-gray-400 mr-1">Display:</span>
            <button
              type="button"
              @click="chartMode = 'cumulative'"
              :class="chartMode === 'cumulative' ? 'bg-emerald-950 border-emerald-700 text-emerald-300 font-semibold' : 'bg-gray-800 border-gray-700 text-gray-400 hover:text-white'"
              class="px-3 py-1 rounded-lg border text-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
              <span>Cumulative P/L Curve</span>
            </button>
            <button
              type="button"
              @click="chartMode = 'monthly'"
              :class="chartMode === 'monthly' ? 'bg-emerald-950 border-emerald-700 text-emerald-300 font-semibold' : 'bg-gray-800 border-gray-700 text-gray-400 hover:text-white'"
              class="px-3 py-1 rounded-lg border text-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-indigo-400"></span>
              <span>Monthly P/L Bars</span>
            </button>
          </div>

          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-xs text-gray-400 mr-1">Period:</span>
            <button
              type="button"
              @click="yearFilter = 'ALL'"
              :class="yearFilter === 'ALL' ? 'bg-emerald-600 text-white font-semibold shadow' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 border border-gray-700'"
              class="px-2.5 py-1 text-xs rounded-lg transition cursor-pointer"
            >
              All Time
            </button>
            <button
              v-for="y in availableYears"
              :key="y"
              type="button"
              @click="yearFilter = y"
              :class="yearFilter === y ? 'bg-emerald-600 text-white font-semibold shadow' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 border border-gray-700'"
              class="px-2.5 py-1 text-xs rounded-lg transition cursor-pointer"
            >
              {{ y }}
            </button>
          </div>
        </div>

        <!-- KPI Row 1: Core Summary -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="bg-gray-900/60 p-3 rounded-lg border border-gray-750">
            <div class="text-[10px] uppercase font-semibold text-gray-400">Period Realized P/L</div>
            <div
              class="text-lg font-bold font-mono mt-0.5"
              :class="perfData.stats.totalPL >= 0 ? 'text-emerald-400' : 'text-rose-400'"
            >
              {{ currencyStore.formatMoney(perfData.stats.totalPL, { sign: true }) }}
            </div>
            <div class="text-[10px] text-gray-500 mt-0.5 font-mono">{{ advMetrics.totalTrades }} closed trades</div>
          </div>

          <div class="bg-gray-900/60 p-3 rounded-lg border border-gray-750">
            <div class="text-[10px] uppercase font-semibold text-gray-400">Profitable Months</div>
            <div class="text-lg font-bold font-mono mt-0.5 text-white">
              {{ perfData.stats.winMonths }}
              <span class="text-xs text-gray-400 font-normal">/ {{ perfData.stats.activeMonths }} ({{ perfData.stats.winRate.toFixed(1) }}%)</span>
            </div>
            <div class="text-[10px] text-gray-500 mt-0.5 font-mono">
              Trade Win Rate: {{ advMetrics.tradeWinRate.toFixed(1) }}%
            </div>
          </div>

          <div class="bg-gray-900/60 p-3 rounded-lg border border-gray-750">
            <div class="text-[10px] uppercase font-semibold text-gray-400">Best Month</div>
            <div class="text-lg font-bold font-mono mt-0.5 text-emerald-400">
              <span v-if="perfData.stats.bestMonth">{{ currencyStore.formatMoney(perfData.stats.bestMonth.profit, { sign: true }) }}</span>
              <span v-else class="text-gray-500">—</span>
              <span v-if="perfData.stats.bestMonth" class="text-[11px] text-gray-400 font-normal block">
                {{ perfData.stats.bestMonth.label }}
              </span>
            </div>
          </div>

          <div class="bg-gray-900/60 p-3 rounded-lg border border-gray-750">
            <div class="text-[10px] uppercase font-semibold text-gray-400">Worst Month</div>
            <div class="text-lg font-bold font-mono mt-0.5 text-rose-400">
              <span v-if="perfData.stats.worstMonth">{{ currencyStore.formatMoney(perfData.stats.worstMonth.profit, { sign: true }) }}</span>
              <span v-else class="text-gray-500">—</span>
              <span v-if="perfData.stats.worstMonth" class="text-[11px] text-gray-400 font-normal block">
                {{ perfData.stats.worstMonth.label }}
              </span>
            </div>
          </div>
        </div>

        <!-- KPI Row 2: Advanced Performance & Risk Ratios -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="bg-gray-900/40 p-2.5 px-3 rounded-lg border border-gray-800">
            <div class="flex items-center justify-between">
              <span class="text-[10px] uppercase font-semibold text-gray-400">Profit Factor</span>
              <span
                class="text-sm font-bold font-mono"
                :class="(advMetrics.profitFactor ?? 0) >= 1.5 ? 'text-emerald-400' : ((advMetrics.profitFactor ?? 0) >= 1 ? 'text-amber-300' : 'text-rose-400')"
              >
                {{ formatRatio(advMetrics.profitFactor) }}
              </span>
            </div>
            <div class="text-[10px] text-gray-500 font-mono mt-1 flex justify-between">
              <span class="text-emerald-400/80">+{{ currencyStore.formatMoney(advMetrics.grossProfit) }}</span>
              <span class="text-rose-400/80">-{{ currencyStore.formatMoney(advMetrics.grossLoss) }}</span>
            </div>
          </div>

          <div class="bg-gray-900/40 p-2.5 px-3 rounded-lg border border-gray-800">
            <div class="flex items-center justify-between">
              <span class="text-[10px] uppercase font-semibold text-gray-400">Expectancy / Trade</span>
              <span
                class="text-sm font-bold font-mono"
                :class="advMetrics.expectancy >= 0 ? 'text-emerald-400' : 'text-rose-400'"
              >
                {{ currencyStore.formatMoney(advMetrics.expectancy, { sign: true }) }}
              </span>
            </div>
            <div class="text-[10px] text-gray-500 font-mono mt-1">
              {{ advMetrics.wins }}W / {{ advMetrics.losses }}L
              <span v-if="advMetrics.avgHoldingDays !== null"> · Avg {{ advMetrics.avgHoldingDays }}d hold</span>
            </div>
          </div>

          <div class="bg-gray-900/40 p-2.5 px-3 rounded-lg border border-gray-800">
            <div class="flex items-center justify-between">
              <span class="text-[10px] uppercase font-semibold text-gray-400">Avg Win / Avg Loss</span>
              <span class="text-[11px] font-mono text-gray-300 font-semibold">
                R:R {{ formatRatio(advMetrics.winLossRatio) }}
              </span>
            </div>
            <div class="text-[11px] font-mono mt-1 flex justify-between">
              <span class="text-emerald-400">+{{ currencyStore.formatMoney(advMetrics.avgWin) }}</span>
              <span class="text-rose-400">-{{ currencyStore.formatMoney(advMetrics.avgLoss) }}</span>
            </div>
          </div>

          <div class="bg-gray-900/40 p-2.5 px-3 rounded-lg border border-gray-800">
            <div class="flex items-center justify-between">
              <span class="text-[10px] uppercase font-semibold text-gray-400">Max Realized DD</span>
              <span class="text-sm font-bold font-mono text-rose-400">
                -{{ currencyStore.formatMoney(advMetrics.maxDrawdown) }}
              </span>
            </div>
            <div class="text-[10px] text-gray-500 font-mono mt-1 flex justify-between">
              <span>Fees: {{ currencyStore.formatMoney(advMetrics.totalFees) }}</span>
              <span v-if="advMetrics.feeDragPct > 0">({{ advMetrics.feeDragPct.toFixed(1) }}% drag)</span>
            </div>
          </div>
        </div>

        <!-- Chart Canvas Container -->
        <div class="relative w-full h-72 sm:h-80 bg-gray-900/40 p-2 sm:p-4 rounded-xl border border-gray-750">
          <canvas id="performanceChartCanvas"></canvas>
          <div
            v-if="perfData.months.length === 0"
            class="absolute inset-0 flex items-center justify-center text-gray-500 text-xs"
          >
            No realized performance data found for the selected period.
          </div>
        </div>
      </template>

      <!-- ==================== TAB 2: MONTHLY HEATMAP ==================== -->
      <div v-show="activeTab === 'matrix'" class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
          <span>Net realized return per calendar month. Click any active month cell to inspect closed trades.</span>
          <div class="flex items-center gap-2">
            <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded bg-emerald-500/80"></span> Profit</span>
            <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded bg-rose-500/80"></span> Loss</span>
          </div>
        </div>

        <div class="overflow-x-auto border border-gray-700/80 rounded-xl bg-gray-900/60">
          <table class="w-full text-center text-xs whitespace-nowrap border-collapse min-w-[780px] font-mono">
            <thead class="bg-gray-850 text-gray-400 border-b border-gray-750 font-semibold uppercase text-[10px]">
              <tr>
                <th class="p-2.5 text-left pl-3.5">Year</th>
                <th v-for="m in ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']" :key="m" class="p-2">
                  {{ m }}
                </th>
                <th class="p-2.5 text-right font-bold text-white pr-3">YTD Total</th>
                <th class="p-2.5 text-right font-semibold text-gray-300 pr-3.5">Win Rate</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-800 text-xs font-mono">
              <tr v-for="row in heatmapMatrix" :key="row.year" class="hover:bg-gray-800/40 transition">
                <td class="p-2.5 text-left font-bold text-white pl-3.5">{{ row.year }}</td>
                <td
                  v-for="cell in row.months"
                  :key="cell.monthIndex"
                  class="p-1.5"
                >
                  <button
                    v-if="cell.hasActivity"
                    type="button"
                    @click="toggleHeatmapMonth(row.year, cell.monthIndex, cell.monthName, cell.hasActivity)"
                    class="w-full py-1 px-1.5 rounded text-[11px] font-semibold transition cursor-pointer"
                    :class="[
                      cell.profit > 0
                        ? (cell.profit >= 1000 ? 'bg-emerald-900/70 text-emerald-300 border border-emerald-700/60 font-bold' : 'bg-emerald-950/60 text-emerald-400 border border-emerald-800/50')
                        : (cell.profit < 0 ? 'bg-rose-950/70 text-rose-300 border border-rose-800/50' : 'bg-gray-800 text-gray-400 border border-gray-700'),
                      selectedHeatmapMonth?.key === `${row.year}-${String(cell.monthIndex + 1).padStart(2, '0')}` ? 'ring-2 ring-sky-400' : 'hover:brightness-125'
                    ]"
                    :title="`${cell.monthName} ${row.year}: ${currencyStore.formatMoney(cell.profit, { sign: true, decimals: 2 })} (${cell.trades} trades) — Click to inspect`"
                  >
                    {{ currencyStore.formatMoney(cell.profit, { sign: true, decimals: 2 }) }}
                  </button>
                  <div v-else class="text-gray-600 text-[11px] py-1">—</div>
                </td>
                <td class="p-2.5 text-right font-bold pr-3" :class="row.totalPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                  {{ currencyStore.formatMoney(row.totalPL, { sign: true, decimals: 2 }) }}
                </td>
                <td class="p-2.5 text-right text-gray-300 font-semibold pr-3.5">
                  {{ row.winRate.toFixed(0) }}%
                </td>
              </tr>
              <tr v-if="heatmapMatrix.length === 0">
                <td colspan="15" class="py-6 text-center text-gray-500 text-xs">
                  No historical closed trades found to generate heatmap.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Clickable Month Drill-Down Drawer -->
        <div
          v-if="selectedHeatmapMonth"
          class="bg-gray-900/80 border border-sky-700/60 rounded-xl p-3.5 space-y-2.5 text-xs"
        >
          <div class="flex items-center justify-between border-b border-gray-800 pb-2">
            <div class="flex items-center gap-2">
              <span class="font-bold text-white">{{ selectedHeatmapMonth.label }} Closed Trades</span>
              <span class="px-2 py-0.5 rounded-full bg-sky-950 border border-sky-800 text-sky-300 font-mono text-[10px]">
                {{ heatmapMonthRecords.length }} trades
              </span>
            </div>
            <button
              type="button"
              @click="selectedHeatmapMonth = null"
              class="text-gray-400 hover:text-white px-2 py-0.5 rounded hover:bg-gray-800 cursor-pointer"
            >
              ✕ Close
            </button>
          </div>
          <div class="overflow-x-auto max-h-56">
            <table class="w-full text-left border-collapse font-mono text-[11px] whitespace-nowrap">
              <thead class="text-gray-400 uppercase text-[10px] border-b border-gray-800">
                <tr>
                  <th class="py-1.5 px-2">Date</th>
                  <th class="py-1.5 px-2">Ticker</th>
                  <th class="py-1.5 px-2">Type</th>
                  <th class="py-1.5 px-2">Details</th>
                  <th class="py-1.5 px-2 text-right">Realized P/L</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-800/70">
                <tr v-for="rec in heatmapMonthRecords" :key="rec.id" class="hover:bg-gray-800/40">
                  <td class="py-1.5 px-2 text-gray-400">{{ rec.date }}</td>
                  <td class="py-1.5 px-2 font-bold text-white">{{ rec.ticker }}</td>
                  <td class="py-1.5 px-2">
                    <span :class="rec.assetType === 'Stock' ? 'text-blue-400' : 'text-purple-400'">{{ rec.assetType }}</span>
                  </td>
                  <td class="py-1.5 px-2 font-sans text-gray-300">{{ rec.detail }}</td>
                  <td class="py-1.5 px-2 text-right font-bold" :class="rec.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                    {{ currencyStore.formatMoney(rec.profit, { sign: true }) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- ==================== TAB 3: TICKER ATTRIBUTION ==================== -->
      <div v-if="activeTab === 'attribution'" class="space-y-3">
        <!-- Toolbar -->
        <div class="flex flex-wrap items-center justify-between gap-2.5 pb-2 border-b border-gray-700/60">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-xs text-gray-400 mr-1">Period:</span>
            <button
              type="button"
              @click="attrYearFilter = 'ALL'"
              :class="attrYearFilter === 'ALL' ? 'bg-emerald-600 text-white font-semibold shadow' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 border border-gray-700'"
              class="px-2.5 py-1 text-xs rounded-lg transition cursor-pointer"
            >
              All Time
            </button>
            <button
              v-for="y in availableYears"
              :key="y"
              type="button"
              @click="attrYearFilter = y"
              :class="attrYearFilter === y ? 'bg-emerald-600 text-white font-semibold shadow' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 border border-gray-700'"
              class="px-2.5 py-1 text-xs rounded-lg transition cursor-pointer"
            >
              {{ y }}
            </button>
          </div>

          <div class="flex items-center gap-2">
            <input
              v-model="attrSearch"
              type="text"
              placeholder="Filter ticker..."
              class="bg-gray-900 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-gray-200 placeholder-gray-500 uppercase focus:outline-none focus:border-emerald-500 w-36"
            />
          </div>
        </div>

        <p class="text-[11px] text-gray-400">
          Stock Realized P/L and Option Realized P/L remain reconciled 1:1 with broker statements while showing total combined performance per underlying symbol.
          <span v-if="attrYearFilter === 'ALL'" class="text-gray-300">Combined Net includes open unrealized stock P/L.</span>
          <span v-else class="text-gray-300">Yearly view shows realized P/L for {{ attrYearFilter }}.</span>
        </p>

        <!-- Attribution Table -->
        <div class="overflow-x-auto border border-gray-700/80 rounded-xl bg-gray-900/60 max-h-[420px]">
          <table class="w-full text-left text-xs whitespace-nowrap border-collapse font-mono min-w-[780px]">
            <thead class="bg-gray-850 text-gray-400 border-b border-gray-750 uppercase text-[10px] sticky top-0 z-10 select-none">
              <tr>
                <th @click="toggleAttrSort('ticker')" class="p-2.5 pl-3.5 cursor-pointer hover:text-white">
                  Ticker {{ attrSortKey === 'ticker' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('stockRealizedPL')" class="p-2.5 text-right cursor-pointer hover:text-white">
                  Stock Realized {{ attrSortKey === 'stockRealizedPL' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('optionRealizedPL')" class="p-2.5 text-right cursor-pointer hover:text-white">
                  Option Realized {{ attrSortKey === 'optionRealizedPL' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('totalRealizedPL')" class="p-2.5 text-right cursor-pointer hover:text-white">
                  Total Realized {{ attrSortKey === 'totalRealizedPL' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th v-if="attrYearFilter === 'ALL'" @click="toggleAttrSort('unrealizedStockPL')" class="p-2.5 text-right cursor-pointer hover:text-white">
                  Unrealized Stock {{ attrSortKey === 'unrealizedStockPL' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('combinedNetPL')" class="p-2.5 text-right cursor-pointer hover:text-white w-48">
                  {{ attrYearFilter === 'ALL' ? 'Combined Net P/L' : 'Year Net P/L' }} {{ attrSortKey === 'combinedNetPL' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('totalTrades')" class="p-2.5 text-center cursor-pointer hover:text-white">
                  Trades {{ attrSortKey === 'totalTrades' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('winRate')" class="p-2.5 text-right cursor-pointer hover:text-white">
                  Win % {{ attrSortKey === 'winRate' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
                <th @click="toggleAttrSort('totalFees')" class="p-2.5 text-right pr-3.5 cursor-pointer hover:text-white">
                  Fees {{ attrSortKey === 'totalFees' ? (attrSortAsc ? '↑' : '↓') : '' }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-800 text-gray-200">
              <tr v-if="filteredAttribution.length === 0">
                <td :colspan="attrYearFilter === 'ALL' ? 9 : 8" class="py-8 text-center text-gray-500 font-sans">
                  No ticker attribution records match your filter.
                </td>
              </tr>
              <tr v-for="row in filteredAttribution" :key="row.ticker" class="hover:bg-gray-800/50 transition">
                <td class="p-2.5 pl-3.5">
                  <div class="font-bold text-white">{{ row.ticker }}</div>
                  <div v-if="row.openShares > 0" class="text-[10px] text-gray-400 font-sans">
                    {{ row.openShares }} shs open
                  </div>
                </td>
                <td class="p-2.5 text-right" :class="row.stockRealizedPL > 0 ? 'text-emerald-400' : (row.stockRealizedPL < 0 ? 'text-rose-400' : 'text-gray-500')">
                  {{ row.stockTrades > 0 ? currencyStore.formatMoney(row.stockRealizedPL, { sign: true }) : '—' }}
                </td>
                <td class="p-2.5 text-right" :class="row.optionRealizedPL > 0 ? 'text-emerald-400' : (row.optionRealizedPL < 0 ? 'text-rose-400' : 'text-gray-500')">
                  {{ row.optionTrades > 0 ? currencyStore.formatMoney(row.optionRealizedPL, { sign: true }) : '—' }}
                </td>
                <td class="p-2.5 text-right font-semibold" :class="row.totalRealizedPL >= 0 ? 'text-emerald-300' : 'text-rose-300'">
                  {{ row.totalTrades > 0 ? currencyStore.formatMoney(row.totalRealizedPL, { sign: true }) : '—' }}
                </td>
                <td v-if="attrYearFilter === 'ALL'" class="p-2.5 text-right" :class="row.unrealizedStockPL > 0 ? 'text-emerald-400' : (row.unrealizedStockPL < 0 ? 'text-rose-400' : 'text-gray-500')">
                  {{ row.openShares > 0 ? currencyStore.formatMoney(row.unrealizedStockPL, { sign: true }) : '—' }}
                </td>
                <td class="p-2.5 text-right">
                  <div class="font-bold" :class="row.combinedNetPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                    {{ currencyStore.formatMoney(row.combinedNetPL, { sign: true }) }}
                  </div>
                  <div class="w-full bg-gray-800 h-1 rounded-full overflow-hidden mt-1">
                    <div
                      class="h-full rounded-full"
                      :class="row.combinedNetPL >= 0 ? 'bg-emerald-500' : 'bg-rose-500'"
                      :style="{ width: Math.max(3, Math.min(100, (Math.abs(row.combinedNetPL) / maxAbsAttrPL) * 100)) + '%' }"
                    ></div>
                  </div>
                </td>
                <td class="p-2.5 text-center text-gray-300">
                  {{ row.totalTrades }}
                  <span class="text-[10px] text-gray-500 block font-sans">{{ row.stockTrades }}S / {{ row.optionTrades }}O</span>
                </td>
                <td class="p-2.5 text-right text-gray-300">
                  {{ row.totalTrades > 0 ? row.winRate.toFixed(0) + '%' : '—' }}
                </td>
                <td class="p-2.5 text-right text-amber-400/90 pr-3.5">
                  {{ currencyStore.formatMoney(row.totalFees) }}
                </td>
              </tr>
            </tbody>
            <tfoot v-if="filteredAttribution.length > 0" class="bg-gray-900 border-t-2 border-gray-700 font-bold text-xs">
              <tr>
                <td class="p-2.5 pl-3.5 text-white">Total ({{ filteredAttribution.length }})</td>
                <td class="p-2.5 text-right" :class="attrTotals.stockRealizedPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                  {{ currencyStore.formatMoney(attrTotals.stockRealizedPL, { sign: true }) }}
                </td>
                <td class="p-2.5 text-right" :class="attrTotals.optionRealizedPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                  {{ currencyStore.formatMoney(attrTotals.optionRealizedPL, { sign: true }) }}
                </td>
                <td class="p-2.5 text-right" :class="attrTotals.totalRealizedPL >= 0 ? 'text-emerald-300' : 'text-rose-300'">
                  {{ currencyStore.formatMoney(attrTotals.totalRealizedPL, { sign: true }) }}
                </td>
                <td v-if="attrYearFilter === 'ALL'" class="p-2.5 text-right" :class="attrTotals.unrealizedStockPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                  {{ currencyStore.formatMoney(attrTotals.unrealizedStockPL, { sign: true }) }}
                </td>
                <td class="p-2.5 text-right" :class="attrTotals.combinedNetPL >= 0 ? 'text-emerald-400' : 'text-rose-400'">
                  {{ currencyStore.formatMoney(attrTotals.combinedNetPL, { sign: true }) }}
                </td>
                <td class="p-2.5 text-center text-white">{{ attrTotals.totalTrades }}</td>
                <td class="p-2.5 text-right text-gray-500">—</td>
                <td class="p-2.5 text-right text-amber-400 pr-3.5">{{ currencyStore.formatMoney(attrTotals.totalFees) }}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>
