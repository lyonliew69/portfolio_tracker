<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { callGeminiResearchAPI, type GeminiSource } from '../../services/geminiAi';
import { showNotification } from '../../services/notification';
import {
  buildDailyPortfolioPrompt,
  buildFollowUpSystemPrompt,
  buildSingleTickerPrompt,
  RESEARCH_PRESETS,
  type PortfolioPromptContextInput,
  type ResearchPreset
} from '../../services/researchPrompts';
import { useMarketStore } from '../../stores/market';
import { usePortfolioStore } from '../../stores/portfolio';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-settings'): void;
}>();

const portfolioStore = usePortfolioStore();
const marketStore = useMarketStore();

const deepResearchTab = ref<'portfolio' | 'ticker'>('portfolio');
const enableSearchGrounding = ref<boolean>(true);
const researchPreset = ref<ResearchPreset>('balanced');
const customInvestorNotes = ref<string>('');
const showCustomNotes = ref<boolean>(false);

const deepResearchReport = ref<string>('');
const deepResearchSources = ref<GeminiSource[]>([]);
const deepResearchTimestamp = ref<string>('');
const deepResearchModelUsed = ref<string>('');
const deepResearchUsedSearch = ref<boolean>(true);
const deepResearchFallbackNote = ref<string>('');
const deepResearchError = ref<string>('');
const deepResearchProgress = ref<string>('');
const isGeneratingResearch = ref<boolean>(false);

const singleTickerQuery = ref<string>('NVDA');
const singleTickerReport = ref<string>('');
const singleTickerSources = ref<GeminiSource[]>([]);
const singleTickerModelUsed = ref<string>('');
const singleTickerUsedSearch = ref<boolean>(true);
const singleTickerFallbackNote = ref<string>('');
const singleTickerProgress = ref<string>('');
const isGeneratingTickerResearch = ref<boolean>(false);

const deepResearchChatHistory = ref<
  { role: 'user' | 'model'; text: string; timestamp: string; modelUsed?: string; sources?: GeminiSource[] }[]
>([]);
const deepResearchFollowUpInput = ref<string>('');
const isAskingFollowUp = ref<boolean>(false);
const followUpError = ref<string>('');

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.show) {
    emit('close');
  }
}

onMounted(() => {
  loadSavedState();
  window.addEventListener('keydown', handleKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown);
});

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      loadSavedState();
    }
  }
);

function loadSavedState() {
  try {
    deepResearchReport.value = localStorage.getItem('deep_research_report') || '';
    deepResearchTimestamp.value = localStorage.getItem('deep_research_timestamp') || '';
    deepResearchModelUsed.value = localStorage.getItem('deep_research_model_used') || '';
    deepResearchUsedSearch.value = localStorage.getItem('deep_research_used_search') !== 'false';
    deepResearchFallbackNote.value = localStorage.getItem('deep_research_fallback_note') || '';
    enableSearchGrounding.value = localStorage.getItem('enable_search_grounding') !== 'false';

    const savedPreset = localStorage.getItem('ai_research_preset') as ResearchPreset | null;
    if (savedPreset && RESEARCH_PRESETS.some((p) => p.id === savedPreset)) {
      researchPreset.value = savedPreset;
    }

    customInvestorNotes.value = localStorage.getItem('ai_investor_notes') || '';

    const savedSources = localStorage.getItem('deep_research_sources');
    if (savedSources) {
      try {
        deepResearchSources.value = JSON.parse(savedSources);
      } catch {
        deepResearchSources.value = [];
      }
    }

    const savedChat = localStorage.getItem('deep_research_chat_history');
    if (savedChat) {
      try {
        deepResearchChatHistory.value = JSON.parse(savedChat);
      } catch {
        deepResearchChatHistory.value = [];
      }
    }
  } catch (e) {
    console.warn('Failed to load deep research state from localStorage', e);
  }
}

function saveSearchGroundingPref() {
  localStorage.setItem('enable_search_grounding', String(enableSearchGrounding.value));
}

function selectPreset(preset: ResearchPreset) {
  researchPreset.value = preset;
  localStorage.setItem('ai_research_preset', preset);
}

function saveCustomNotes() {
  localStorage.setItem('ai_investor_notes', customInvestorNotes.value);
}

const activePresetMeta = computed(() => {
  return RESEARCH_PRESETS.find((p) => p.id === researchPreset.value) || RESEARCH_PRESETS[0];
});

const allHeldTickers = computed(() => {
  const set = new Set<string>();
  portfolioStore.stockHoldings.forEach((s) => {
    if (s.symbol) set.add(s.symbol);
  });
  portfolioStore.optionHoldings.forEach((o) => {
    if (o.symbol) set.add(o.symbol);
  });
  return Array.from(set).sort();
});

const activeModelLabel = computed(() => {
  const m = marketStore.geminiModel || 'auto-paid';
  if (m === 'auto-paid') return 'Auto (Gemini 4 Neon Primary)';
  if (m === 'auto-free') return 'Auto (Free Tier Safe)';
  return m;
});

function getPortfolioContextInput(): PortfolioPromptContextInput {
  return {
    stockHoldings: portfolioStore.stockHoldings,
    optionHoldings: portfolioStore.optionHoldings,
    realizedStockRecords: portfolioStore.realizedStockRecords,
    realizedOptionsRecords: portfolioStore.realizedOptionsRecords,
    stockPortfolioValue: portfolioStore.stockPortfolioValue,
    totalRealizedPL: portfolioStore.totalRealizedPL,
    costBasisMethod: portfolioStore.costBasisMethod,
    marketPrices: portfolioStore.marketPrices
  };
}

function renderHtmlTable(rows: string[]): string {
  if (!rows || rows.length === 0) return '';
  let html =
    '<div class="overflow-x-auto my-3"><table class="w-full text-left text-xs border border-gray-700/80 rounded-lg border-collapse min-w-[480px] bg-gray-900/60">';
  rows.forEach((row, rIdx) => {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    const isHeader = rIdx === 0;
    html += `<tr class="${isHeader ? 'bg-gray-800 text-gray-300 font-semibold border-b border-gray-700' : 'border-b border-gray-800/80 hover:bg-gray-800/40 text-gray-200'}">`;
    cells.forEach((cell) => {
      if (isHeader) {
        html += `<th class="p-2.5">${cell}</th>`;
      } else {
        html += `<td class="p-2.5">${cell}</td>`;
      }
    });
    html += '</tr>';
  });
  html += '</table></div>';
  return html;
}

function formatResearchMarkdown(md: string): string {
  if (!md) return '';
  let text = md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const lines = text.split('\n');
  const outputLines: string[] = [];
  let inTable = false;
  let tableRows: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('|') && line.endsWith('|')) {
      if (!inTable) inTable = true;
      if (/^\|(\s*:?-+:?\s*\|)+$/.test(line)) {
        continue;
      }
      tableRows.push(line);
    } else {
      if (inTable) {
        outputLines.push(renderHtmlTable(tableRows));
        tableRows = [];
        inTable = false;
      }
      outputLines.push(line);
    }
  }
  if (inTable) {
    outputLines.push(renderHtmlTable(tableRows));
  }

  let html = outputLines.join('\n');

  html = html.replace(
    /^### (.*$)/gim,
    '<h4 class="text-sm sm:text-base font-bold text-emerald-400 mt-5 mb-2 pb-1 border-b border-gray-700/70 flex items-center gap-1.5">$1</h4>'
  );
  html = html.replace(
    /^## (.*$)/gim,
    '<h3 class="text-base sm:text-lg font-bold text-white mt-6 mb-3 pb-1.5 border-b border-indigo-500/40 flex items-center gap-2">$1</h3>'
  );
  html = html.replace(
    /^# (.*$)/gim,
    '<h2 class="text-lg sm:text-xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 via-sky-300 to-indigo-400 mt-6 mb-4">$1</h2>'
  );

  html = html.replace(/\*\*(.*?)\*\*/g, '<strong class="text-white font-semibold">$1</strong>');
  html = html.replace(/\*(.*?)\*/g, '<em class="text-gray-300 italic">$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-gray-800 text-sky-300 font-mono text-[11px]">$1</code>');

  html = html.replace(
    /^\s*&gt;\s+(.*$)/gim,
    '<div class="border-l-4 border-indigo-500 bg-indigo-950/40 px-3 py-1.5 rounded-r my-2 text-xs text-indigo-200 italic">$1</div>'
  );

  html = html.replace(
    /^\s*[-*]\s+(.*$)/gim,
    '<div class="flex items-start gap-2 text-gray-300 text-xs sm:text-sm my-1 leading-relaxed pl-1"><span class="text-emerald-400 font-bold select-none">•</span><span>$1</span></div>'
  );

  html = html.replace(
    /^\s*(\d+)\.\s+(.*$)/gim,
    '<div class="flex items-start gap-2 text-gray-300 text-xs sm:text-sm my-1 leading-relaxed pl-1"><span class="text-indigo-400 font-bold select-none text-xs">$1.</span><span>$2</span></div>'
  );

  html = html.replace(/\n\n+/g, '<div class="h-2.5"></div>');

  return html;
}

function copyCurrentPrompt() {
  let promptText = '';
  if (deepResearchTab.value === 'portfolio') {
    promptText = buildDailyPortfolioPrompt({
      portfolio: getPortfolioContextInput(),
      preset: researchPreset.value,
      enableSearch: enableSearchGrounding.value,
      customNotes: customInvestorNotes.value
    }).combinedCopyPrompt;
  } else {
    const sym = (singleTickerQuery.value || '').trim().toUpperCase();
    if (!sym) {
      showNotification('Enter a ticker symbol first to copy its prompt.', 'warning');
      return;
    }
    promptText = buildSingleTickerPrompt({
      symbol: sym,
      portfolio: getPortfolioContextInput(),
      enableSearch: enableSearchGrounding.value,
      customNotes: customInvestorNotes.value
    }).combinedCopyPrompt;
  }

  navigator.clipboard
    .writeText(promptText)
    .then(() => {
      showNotification('Enriched research prompt copied to clipboard!', 'success');
    })
    .catch(() => {
      showNotification('Failed to copy prompt to clipboard.', 'error');
    });
}

function copyResearchReport() {
  const text = deepResearchTab.value === 'portfolio' ? deepResearchReport.value : singleTickerReport.value;
  if (!text) return;
  navigator.clipboard
    .writeText(text)
    .then(() => {
      showNotification('Research report copied to clipboard!', 'success');
    })
    .catch(() => {
      showNotification('Failed to copy to clipboard.', 'error');
    });
}

async function generateDailyPortfolioResearch() {
  if (!marketStore.geminiApiKey || !marketStore.geminiApiKey.trim()) {
    showNotification('Please configure your Google Gemini API Key first.', 'warning');
    emit('open-settings');
    return;
  }

  deepResearchError.value = '';
  deepResearchFallbackNote.value = '';
  isGeneratingResearch.value = true;
  deepResearchProgress.value = 'Computing portfolio weights, DTE, moneyness & breakevens...';

  const { systemPrompt, userPrompt } = buildDailyPortfolioPrompt({
    portfolio: getPortfolioContextInput(),
    preset: researchPreset.value,
    enableSearch: enableSearchGrounding.value,
    customNotes: customInvestorNotes.value
  });

  try {
    const res = await callGeminiResearchAPI(userPrompt, marketStore.geminiApiKey, {
      enableSearch: enableSearchGrounding.value,
      preferredModel: marketStore.geminiModel,
      systemInstruction: systemPrompt,
      purpose: 'research',
      onStatusUpdate: (status) => {
        deepResearchProgress.value = status;
      }
    });
    deepResearchReport.value = res.text;
    deepResearchSources.value = res.sources;
    deepResearchModelUsed.value = res.modelUsed;
    deepResearchUsedSearch.value = res.usedSearch;
    deepResearchFallbackNote.value = res.fallbackNote || '';
    deepResearchTimestamp.value = new Date().toLocaleString();

    localStorage.setItem('deep_research_report', res.text);
    localStorage.setItem('deep_research_sources', JSON.stringify(res.sources));
    localStorage.setItem('deep_research_timestamp', deepResearchTimestamp.value);
    localStorage.setItem('deep_research_model_used', res.modelUsed);
    localStorage.setItem('deep_research_used_search', String(res.usedSearch));
    localStorage.setItem('deep_research_fallback_note', res.fallbackNote || '');

    showNotification(
      res.usedSearch
        ? `Daily Research generated via ${res.modelUsed} with Live Google Search!`
        : `Daily Research generated via ${res.modelUsed} (Standard Gemini).`,
      'success'
    );
  } catch (e: any) {
    console.error('Deep Research Error:', e);
    deepResearchError.value = e.message;
    showNotification(`Analysis generation failed: ${e.message}`, 'error');
  } finally {
    isGeneratingResearch.value = false;
    deepResearchProgress.value = '';
  }
}

async function askDeepResearchFollowUp() {
  const question = (deepResearchFollowUpInput.value || '').trim();
  if (!question) return;

  if (!marketStore.geminiApiKey || !marketStore.geminiApiKey.trim()) {
    showNotification('Please configure your Google Gemini API Key first.', 'warning');
    emit('open-settings');
    return;
  }

  if (!deepResearchReport.value) {
    showNotification('Please generate the Daily Portfolio Analysis first.', 'warning');
    return;
  }

  followUpError.value = '';
  isAskingFollowUp.value = true;
  const userTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  deepResearchChatHistory.value.push({
    role: 'user',
    text: question,
    timestamp: userTimestamp
  });
  deepResearchFollowUpInput.value = '';

  const systemPrompt = buildFollowUpSystemPrompt({
    report: deepResearchReport.value,
    portfolio: getPortfolioContextInput(),
    customNotes: customInvestorNotes.value,
    enableSearch: enableSearchGrounding.value
  });

  // Bound multi-turn chat payload to the last 10 messages so token costs stay controlled
  const recentHistory = deepResearchChatHistory.value.slice(-10);
  const contents = recentHistory.map((msg) => ({
    role: msg.role === 'user' ? 'user' : 'model',
    parts: [{ text: msg.text }]
  }));

  try {
    const res = await callGeminiResearchAPI(contents, marketStore.geminiApiKey, {
      enableSearch: enableSearchGrounding.value,
      preferredModel: marketStore.geminiModel,
      systemInstruction: systemPrompt,
      purpose: 'research'
    });
    const modelTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    deepResearchChatHistory.value.push({
      role: 'model',
      text: res.text,
      timestamp: modelTimestamp,
      modelUsed: res.modelUsed,
      sources: res.sources || []
    });
    localStorage.setItem('deep_research_chat_history', JSON.stringify(deepResearchChatHistory.value));
  } catch (e: any) {
    console.error('Follow-up Q&A Error:', e);
    followUpError.value = e.message;
    showNotification(`Q&A query failed: ${e.message}`, 'error');
  } finally {
    isAskingFollowUp.value = false;
  }
}

function clearDeepResearchChat() {
  deepResearchChatHistory.value = [];
  localStorage.removeItem('deep_research_chat_history');
  followUpError.value = '';
  showNotification('Follow-up Q&A conversation cleared.', 'info');
}

function copyChatMessage(text: string) {
  if (!text) return;
  navigator.clipboard
    .writeText(text)
    .then(() => {
      showNotification('Answer copied to clipboard!', 'success');
    })
    .catch(() => {
      showNotification('Failed to copy to clipboard.', 'error');
    });
}

async function generateSingleTickerResearch(tickerOverride?: string) {
  const sym = (tickerOverride || singleTickerQuery.value || '').trim().toUpperCase();
  if (!sym) {
    showNotification('Please enter a stock ticker symbol.', 'warning');
    return;
  }
  if (!marketStore.geminiApiKey || !marketStore.geminiApiKey.trim()) {
    showNotification('Please configure your Google Gemini API Key first.', 'warning');
    emit('open-settings');
    return;
  }

  deepResearchError.value = '';
  singleTickerFallbackNote.value = '';
  singleTickerQuery.value = sym;
  isGeneratingTickerResearch.value = true;

  const { systemPrompt, userPrompt, hasPosition } = buildSingleTickerPrompt({
    symbol: sym,
    portfolio: getPortfolioContextInput(),
    enableSearch: enableSearchGrounding.value,
    customNotes: customInvestorNotes.value
  });

  singleTickerProgress.value = hasPosition
    ? `Analyzing your ${sym} position with Gemini...`
    : `Analyzing ${sym} with Gemini...`;

  try {
    const res = await callGeminiResearchAPI(userPrompt, marketStore.geminiApiKey, {
      enableSearch: enableSearchGrounding.value,
      preferredModel: marketStore.geminiModel,
      systemInstruction: systemPrompt,
      purpose: 'research',
      onStatusUpdate: (status) => {
        singleTickerProgress.value = status;
      }
    });
    singleTickerReport.value = res.text;
    singleTickerSources.value = res.sources;
    singleTickerModelUsed.value = res.modelUsed;
    singleTickerUsedSearch.value = res.usedSearch;
    singleTickerFallbackNote.value = res.fallbackNote || '';

    showNotification(
      res.usedSearch
        ? `Deep Research for ${sym} completed via ${res.modelUsed} (Live Search)!`
        : `Deep Research for ${sym} completed via ${res.modelUsed}.`,
      'success'
    );
  } catch (e: any) {
    console.error('Ticker Research Error:', e);
    deepResearchError.value = e.message;
    showNotification(`Failed to research ${sym}: ${e.message}`, 'error');
  } finally {
    isGeneratingTickerResearch.value = false;
    singleTickerProgress.value = '';
  }
}

function closeDeepResearchModal() {
  emit('close');
}
</script>

<template>
  <!-- AI Market & Portfolio Deep Research Modal -->
  <div
    v-if="show"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-4 overflow-y-auto"
  >
    <div
      class="bg-gray-900 border border-indigo-500/40 rounded-2xl p-5 sm:p-6 max-w-4xl w-full shadow-2xl space-y-4 my-auto max-h-[92vh] flex flex-col"
    >
      <!-- Modal Header -->
      <div class="flex justify-between items-start border-b border-gray-800 pb-3.5">
        <div class="flex items-center gap-3">
          <span
            class="p-2.5 bg-gradient-to-br from-indigo-950/80 to-purple-950/80 border border-indigo-700/60 rounded-xl text-indigo-400 shadow-md shadow-indigo-950/50"
          >
            <svg class="w-6 h-6 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </span>
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-xl font-bold text-white flex items-center gap-2">
                AI Market &amp; Portfolio Deep Research
              </h3>
              <button
                type="button"
                @click="emit('open-settings')"
                class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-950 hover:bg-indigo-900 border border-indigo-800 text-indigo-300 font-mono flex items-center gap-1 transition cursor-pointer"
                title="Click to change Gemini model or API settings"
              >
                <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                <span>{{ activeModelLabel }}</span>
              </button>
            </div>
            <p class="text-xs text-gray-400 mt-0.5">
              Deterministic portfolio &amp; options math paired with Gemini AI and live Google Search Grounding.
            </p>
          </div>
        </div>
        <button
          @click="closeDeepResearchModal"
          class="text-gray-400 hover:text-white text-lg font-bold p-1 rounded-lg hover:bg-gray-800 transition cursor-pointer"
          title="Close (Esc)"
        >
          ✕
        </button>
      </div>

      <!-- Missing Key Warning Banner -->
      <div
        v-if="!marketStore.geminiApiKey"
        class="p-3 bg-amber-950/40 border border-amber-800/60 rounded-xl flex items-center justify-between gap-3 text-xs text-amber-200"
      >
        <div class="flex items-center gap-2">
          <span>A Google Gemini API Key is required to run AI Deep Research.</span>
        </div>
        <button
          @click="emit('open-settings')"
          class="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white rounded font-semibold transition whitespace-nowrap cursor-pointer"
        >
          Configure Key ↗
        </button>
      </div>

      <!-- Error Notice Banner -->
      <div
        v-if="deepResearchError"
        class="p-3.5 bg-rose-950/80 border border-rose-800 rounded-xl text-xs text-rose-200 flex items-start justify-between gap-3 shadow-lg"
      >
        <div class="space-y-1.5">
          <div class="font-bold text-rose-300">AI Research Error</div>
          <div class="text-gray-200 leading-relaxed">{{ deepResearchError }}</div>
          <div class="flex items-center gap-2 flex-wrap pt-1">
            <button
              @click="
                enableSearchGrounding = false;
                saveSearchGroundingPref();
                deepResearchError = '';
                deepResearchTab === 'portfolio'
                  ? generateDailyPortfolioResearch()
                  : generateSingleTickerResearch(singleTickerQuery);
              "
              class="px-2.5 py-1 bg-rose-800 hover:bg-rose-700 text-white rounded text-[11px] font-semibold transition cursor-pointer"
            >
              ⚡ Retry with Standard AI (No Search)
            </button>
            <button
              @click="emit('open-settings')"
              class="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 rounded text-[11px] font-medium transition cursor-pointer"
            >
              ⚙ Switch Gemini Model
            </button>
          </div>
        </div>
        <button @click="deepResearchError = ''" class="text-gray-400 hover:text-white font-bold p-1 cursor-pointer">
          ✕
        </button>
      </div>

      <!-- Controls Strip: Search Grounding + Custom Investor Notes Toggle -->
      <div class="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-gray-400">
        <label class="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            v-model="enableSearchGrounding"
            @change="saveSearchGroundingPref"
            class="rounded bg-gray-800 border-gray-700 text-indigo-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
          />
          <span class="flex items-center gap-1.5 text-gray-300 font-medium">
            <span>Live Google Search Grounding</span>
            <span
              v-if="enableSearchGrounding"
              class="px-1.5 py-0.2 rounded text-[10px] bg-emerald-950 border border-emerald-800 text-emerald-300 font-mono font-bold"
            >
              ACTIVE
            </span>
            <span
              v-else
              class="px-1.5 py-0.2 rounded text-[10px] bg-gray-800 border border-gray-700 text-gray-400 font-mono font-normal"
            >
              OFF
            </span>
          </span>
        </label>

        <button
          type="button"
          @click="showCustomNotes = !showCustomNotes"
          class="text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition cursor-pointer flex items-center gap-1.5"
          :class="customInvestorNotes.trim() ? 'bg-indigo-950/60 border-indigo-700 text-indigo-300' : 'bg-gray-800/80 border-gray-700 text-gray-300 hover:text-white'"
        >
          <span>{{ showCustomNotes ? '▾ Hide Investor Preferences' : '▸ Investor Preferences' }}</span>
          <span v-if="customInvestorNotes.trim()" class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
        </button>
      </div>

      <!-- Collapsible Custom Investor Notes -->
      <div v-if="showCustomNotes" class="bg-gray-850/90 border border-indigo-800/50 rounded-xl p-3 space-y-1.5 text-xs">
        <div class="flex items-center justify-between">
          <label class="font-semibold text-indigo-300 text-[11px] uppercase tracking-wider">
            Persistent Custom Investor Preferences &amp; Constraints
          </label>
          <span class="text-[10px] text-gray-500">Injected into all Daily, Single Ticker &amp; Copilot prompts</span>
        </div>
        <textarea
          v-model="customInvestorNotes"
          @input="saveCustomNotes"
          rows="2"
          placeholder="e.g. Available cash: $5,000 for CSPs; prefer 30-45 DTE options around 20-delta; avoid biotech; focus on Wheel income + core tech growth."
          class="w-full bg-gray-900 border border-gray-700 focus:border-indigo-500 rounded-lg p-2 text-xs text-gray-200 placeholder-gray-500 focus:outline-none resize-none"
        ></textarea>
      </div>

      <!-- Navigation Tabs & Action Bar -->
      <div
        class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-gray-850/80 p-2.5 rounded-xl border border-gray-800"
      >
        <!-- Tab Buttons -->
        <div class="flex items-center gap-1.5 bg-gray-900 p-1 rounded-lg border border-gray-750">
          <button
            @click="deepResearchTab = 'portfolio'"
            :class="
              deepResearchTab === 'portfolio'
                ? 'bg-indigo-600 text-white font-bold shadow-md shadow-indigo-950/50'
                : 'text-gray-400 hover:text-white'
            "
            class="px-3 py-1 text-xs rounded-md transition flex items-center gap-1.5 cursor-pointer"
          >
            <span>Daily Portfolio Briefing</span>
          </button>
          <button
            @click="deepResearchTab = 'ticker'"
            :class="
              deepResearchTab === 'ticker'
                ? 'bg-indigo-600 text-white font-bold shadow-md shadow-indigo-950/50'
                : 'text-gray-400 hover:text-white'
            "
            class="px-3 py-1 text-xs rounded-md transition flex items-center gap-1.5 cursor-pointer"
          >
            <span>Single Ticker Deep Dive</span>
          </button>
        </div>

        <!-- Right Controls -->
        <div class="flex items-center gap-2 flex-wrap sm:flex-nowrap">
          <span v-if="deepResearchTab === 'portfolio' && deepResearchTimestamp" class="text-[11px] text-gray-400 font-mono">
            Updated: {{ deepResearchTimestamp }}
          </span>

          <button
            v-if="deepResearchTab === 'portfolio'"
            @click="generateDailyPortfolioResearch"
            :disabled="isGeneratingResearch || !marketStore.geminiApiKey"
            class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:bg-gray-800 disabled:text-gray-500 text-white rounded-lg text-xs font-semibold transition flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <svg v-if="isGeneratingResearch" class="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
            </svg>
            <span v-else>✨</span>
            <span>{{ deepResearchReport ? 'Refresh Analysis' : 'Generate Analysis' }}</span>
          </button>

          <button
            @click="copyCurrentPrompt"
            class="px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white rounded-lg text-xs font-medium border border-gray-700 transition flex items-center gap-1 shadow-sm cursor-pointer"
            title="Copy the enriched research prompt (with portfolio math & rules) to clipboard"
          >
            <span>Copy Prompt</span>
          </button>

          <button
            v-if="(deepResearchTab === 'portfolio' && deepResearchReport) || (deepResearchTab === 'ticker' && singleTickerReport)"
            @click="copyResearchReport"
            class="px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white rounded-lg text-xs font-medium border border-gray-700 transition flex items-center gap-1 cursor-pointer"
            title="Copy analysis report to clipboard"
          >
            <span>Copy Report</span>
          </button>
        </div>
      </div>

      <!-- Research Focus Preset Pills (Portfolio Tab) -->
      <div
        v-if="deepResearchTab === 'portfolio'"
        class="flex flex-wrap items-center justify-between gap-2 bg-gray-850/50 border border-gray-800 rounded-xl px-3 py-2 text-xs"
      >
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-[11px] font-semibold text-gray-400 mr-1">Focus:</span>
          <button
            v-for="preset in RESEARCH_PRESETS"
            :key="preset.id"
            type="button"
            @click="selectPreset(preset.id)"
            :class="researchPreset === preset.id ? 'bg-emerald-600 text-white font-semibold shadow-sm' : 'bg-gray-800 text-gray-300 hover:bg-gray-750 border border-gray-700'"
            class="px-2.5 py-1 rounded-lg text-[11px] transition cursor-pointer"
            :title="preset.description"
          >
            {{ preset.shortLabel }}
          </button>
        </div>
        <span class="text-[11px] text-gray-500 hidden md:inline">{{ activePresetMeta.description }}</span>
      </div>

      <!-- Scrollable Body Content -->
      <div class="overflow-y-auto pr-1 space-y-4 max-h-[60vh]">
        <!-- TAB 1: Daily Portfolio Briefing -->
        <div v-show="deepResearchTab === 'portfolio'">
          <!-- Generating Progress State -->
          <div
            v-if="isGeneratingResearch"
            class="p-8 rounded-2xl bg-gray-950/60 border border-indigo-500/30 text-center space-y-4 my-2"
          >
            <div class="relative w-16 h-16 mx-auto">
              <div class="absolute inset-0 rounded-full bg-indigo-500/20 animate-ping"></div>
              <div
                class="relative w-16 h-16 rounded-full bg-gradient-to-tr from-indigo-600 to-purple-600 flex items-center justify-center text-2xl shadow-lg shadow-indigo-950"
              >
                ✨
              </div>
            </div>
            <div>
              <h4 class="text-base font-bold text-white animate-pulse">
                {{ deepResearchProgress || 'Connecting to Google Gemini...' }}
              </h4>
              <p class="text-xs text-gray-400 mt-1 max-w-md mx-auto">
                Running {{ activePresetMeta.label }} analysis with pre-computed weights, DTE, moneyness, and breakevens.
              </p>
            </div>
            <div class="w-48 h-1.5 bg-gray-800 rounded-full mx-auto overflow-hidden">
              <div class="bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400 h-full rounded-full animate-pulse w-full"></div>
            </div>
          </div>

          <!-- Rendered Report -->
          <div v-else-if="deepResearchReport" class="space-y-4">
            <!-- Model & Grounding Execution Banner -->
            <div
              v-if="deepResearchModelUsed || deepResearchFallbackNote"
              class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl border text-[11px]"
              :class="deepResearchFallbackNote ? 'bg-amber-950/30 border-amber-800/60 text-amber-200' : 'bg-gray-850 border-gray-800 text-gray-300'"
            >
              <div class="flex items-center gap-2 font-mono">
                <span class="px-2 py-0.5 rounded bg-indigo-950 border border-indigo-800 text-indigo-300 font-semibold">
                  {{ deepResearchModelUsed || 'Gemini' }}
                </span>
                <span
                  class="px-2 py-0.5 rounded border font-sans font-semibold"
                  :class="deepResearchUsedSearch ? 'bg-emerald-950/70 border-emerald-800 text-emerald-300' : 'bg-gray-800 border-gray-700 text-gray-400'"
                >
                  {{ deepResearchUsedSearch ? 'Google Search Grounded' : 'Standard Gemini' }}
                </span>
              </div>
              <span v-if="deepResearchFallbackNote" class="text-amber-300">{{ deepResearchFallbackNote }}</span>
            </div>

            <!-- Report Document Card -->
            <div class="bg-gray-950/60 border border-gray-800 rounded-2xl p-5 sm:p-7 shadow-inner">
              <div class="text-sm leading-relaxed text-gray-200" v-html="formatResearchMarkdown(deepResearchReport)"></div>
            </div>

            <!-- Grounding Citations Section -->
            <div v-if="deepResearchSources.length > 0" class="bg-gray-850 border border-gray-800 rounded-xl p-4">
              <div class="text-xs font-semibold text-gray-400 uppercase mb-2.5 flex items-center gap-1.5">
                <span>Grounded Financial Sources &amp; Live Citations ({{ deepResearchSources.length }})</span>
              </div>
              <div class="flex flex-wrap gap-2">
                <a
                  v-for="(src, idx) in deepResearchSources"
                  :key="idx"
                  :href="src.uri"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-xs px-2.5 py-1 rounded-lg bg-gray-800 hover:bg-gray-750 text-indigo-300 hover:text-white border border-gray-700 transition flex items-center gap-1"
                >
                  <span>{{ src.title || src.uri }}</span>
                  <span>↗</span>
                </a>
              </div>
            </div>

            <!-- Interactive Follow-up Q&A Copilot -->
            <div class="bg-gray-950/80 border border-indigo-500/30 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4 mt-6">
              <div class="flex items-center justify-between border-b border-gray-800 pb-3 flex-wrap gap-2">
                <div>
                  <h4 class="text-sm sm:text-base font-bold text-white">Ask AI Copilot About This Report</h4>
                  <p class="text-[11px] text-gray-400 mt-0.5">
                    Multi-turn Q&amp;A using native system context (full report, pre-computed DTE/weights &amp; last 10 turns).
                  </p>
                </div>
                <button
                  v-if="deepResearchChatHistory.length > 0"
                  @click="clearDeepResearchChat"
                  class="px-2.5 py-1 text-[11px] text-gray-400 hover:text-rose-300 hover:bg-rose-950/40 rounded-lg border border-gray-800 hover:border-rose-900 transition cursor-pointer"
                >
                  Clear Conversation
                </button>
              </div>

              <!-- Q&A Thread -->
              <div v-if="deepResearchChatHistory.length > 0" class="space-y-3.5 max-h-[420px] overflow-y-auto pr-1">
                <div v-for="(msg, mIdx) in deepResearchChatHistory" :key="mIdx">
                  <div
                    v-if="msg.role === 'user'"
                    class="bg-indigo-950/70 border border-indigo-800/80 rounded-2xl rounded-tr-sm p-3.5 text-xs text-indigo-100 max-w-[92%] sm:max-w-[82%] ml-auto shadow-sm space-y-1"
                  >
                    <div class="flex items-center justify-between gap-2 text-[10px] text-indigo-300 font-semibold border-b border-indigo-900/60 pb-1">
                      <span>You</span>
                      <span class="font-mono text-indigo-400/80">{{ msg.timestamp }}</span>
                    </div>
                    <div class="whitespace-pre-wrap leading-relaxed pt-1 text-gray-100">{{ msg.text }}</div>
                  </div>

                  <div
                    v-else
                    class="bg-gray-900 border border-gray-800 rounded-2xl rounded-tl-sm p-4 text-xs text-gray-200 max-w-[96%] sm:max-w-[92%] shadow-md space-y-2"
                  >
                    <div class="flex items-center justify-between gap-2 text-[10px] text-emerald-400 font-semibold border-b border-gray-800 pb-1.5">
                      <span>✨ Gemini Copilot <span v-if="msg.modelUsed" class="text-gray-400 font-mono font-normal">({{ msg.modelUsed }})</span></span>
                      <div class="flex items-center gap-2">
                        <span class="text-gray-500 font-mono text-[9px]">{{ msg.timestamp }}</span>
                        <button
                          @click="copyChatMessage(msg.text)"
                          class="text-gray-400 hover:text-white px-1.5 py-0.5 hover:bg-gray-800 rounded transition cursor-pointer"
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                    <div class="leading-relaxed space-y-1 text-gray-200" v-html="formatResearchMarkdown(msg.text)"></div>
                    <div v-if="msg.sources && msg.sources.length > 0" class="pt-2 border-t border-gray-800/80 flex flex-wrap gap-1.5">
                      <a
                        v-for="(s, sIdx) in msg.sources"
                        :key="sIdx"
                        :href="s.uri"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-[10px] px-2 py-0.5 rounded bg-gray-800 hover:bg-gray-750 text-indigo-300 hover:text-white border border-gray-700 transition"
                      >
                        {{ s.title || s.uri }} ↗
                      </a>
                    </div>
                  </div>
                </div>
              </div>

              <div
                v-if="isAskingFollowUp"
                class="bg-gray-900/90 border border-indigo-500/30 rounded-2xl rounded-tl-sm p-3.5 text-xs text-indigo-300 animate-pulse"
              >
                Synthesizing response with Gemini...
              </div>

              <div
                v-if="followUpError"
                class="p-2.5 bg-rose-950/80 border border-rose-800 rounded-xl text-xs text-rose-200 flex items-center justify-between gap-2"
              >
                <span>⚠️ {{ followUpError }}</span>
                <button @click="followUpError = ''" class="text-gray-400 hover:text-white cursor-pointer">✕</button>
              </div>

              <!-- Input Area -->
              <div class="space-y-1.5 pt-1">
                <div class="relative flex items-end gap-2 bg-gray-900/90 border border-gray-750 focus-within:border-indigo-500 rounded-xl p-2 transition shadow-inner">
                  <textarea
                    v-model="deepResearchFollowUpInput"
                    @keydown.enter.exact.prevent="askDeepResearchFollowUp"
                    rows="2"
                    placeholder="Ask a follow-up question... (e.g. 'Should I roll my SOFI calls before expiry?' or 'Stress-test a 10% tech pullback')"
                    class="w-full bg-transparent text-xs text-gray-200 placeholder-gray-500 focus:outline-none resize-none leading-relaxed font-sans pr-2"
                    :disabled="isAskingFollowUp || !marketStore.geminiApiKey"
                  ></textarea>
                  <button
                    @click="askDeepResearchFollowUp"
                    :disabled="isAskingFollowUp || !deepResearchFollowUpInput.trim() || !marketStore.geminiApiKey"
                    class="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-gray-800 disabled:text-gray-500 text-white rounded-lg text-xs font-semibold transition shrink-0 cursor-pointer"
                  >
                    Send
                  </button>
                </div>
                <div class="flex items-center justify-between px-1 text-[10px] text-gray-500">
                  <span>Enter to send · Shift+Enter for newline</span>
                  <span>Native System Context Attached</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Empty State -->
          <div v-else class="p-8 rounded-2xl bg-gray-950/40 border border-dashed border-gray-800 text-center space-y-4">
            <div class="w-12 h-12 rounded-2xl bg-indigo-950/60 border border-indigo-800/80 text-indigo-400 flex items-center justify-center mx-auto text-xl shadow-lg">
              📊
            </div>
            <div class="max-w-md mx-auto">
              <h4 class="text-base font-bold text-white">Daily Market &amp; Portfolio Intelligence</h4>
              <p class="text-xs text-gray-400 mt-1.5">
                Pre-computes your exact stock weights, option DTE, moneyness, breakevens, and covered-call eligibility before calling Gemini.
              </p>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-lg mx-auto text-left pt-2">
              <div class="p-3 bg-gray-900 rounded-xl border border-gray-800">
                <div class="text-[11px] text-gray-400 uppercase font-semibold">Held Stocks</div>
                <div class="text-lg font-bold text-white mt-0.5">{{ portfolioStore.stockHoldings.length }}</div>
                <div class="text-[10px] text-gray-500">Full matrix + top deep dives</div>
              </div>
              <div class="p-3 bg-gray-900 rounded-xl border border-gray-800">
                <div class="text-[11px] text-gray-400 uppercase font-semibold">Active Options</div>
                <div class="text-lg font-bold text-white mt-0.5">{{ portfolioStore.optionHoldings.length }}</div>
                <div class="text-[10px] text-gray-500">Exact DTE, ITM/OTM &amp; BE</div>
              </div>
              <div class="p-3 bg-gray-900 rounded-xl border border-gray-800">
                <div class="text-[11px] text-gray-400 uppercase font-semibold">Active Preset</div>
                <div class="text-sm font-bold text-emerald-400 mt-1">{{ activePresetMeta.shortLabel }}</div>
                <div class="text-[10px] text-gray-500">Switchable above</div>
              </div>
            </div>

            <button
              @click="generateDailyPortfolioResearch"
              :disabled="!marketStore.geminiApiKey"
              class="mt-4 px-5 py-2.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-indigo-950/50 cursor-pointer"
            >
              🚀 Run {{ activePresetMeta.label }} Scan
            </button>
          </div>
        </div>

        <!-- TAB 2: Single Ticker Deep Dive -->
        <div v-show="deepResearchTab === 'ticker'" class="space-y-4">
          <div class="bg-gray-850/70 border border-gray-800 rounded-xl p-4 space-y-3">
            <div class="flex gap-2">
              <div class="relative flex-1">
                <input
                  type="text"
                  v-model="singleTickerQuery"
                  placeholder="Enter any stock symbol (e.g. NVDA, AAPL, SOFI)..."
                  @keyup.enter="generateSingleTickerResearch(singleTickerQuery)"
                  class="w-full bg-gray-800 border border-gray-700 focus:border-indigo-500 rounded-lg px-3.5 py-2 text-xs text-white uppercase placeholder-gray-500 focus:outline-none font-mono"
                />
                <button
                  v-if="singleTickerQuery"
                  @click="singleTickerQuery = ''"
                  class="absolute right-2.5 top-2 text-gray-400 hover:text-white text-xs cursor-pointer"
                >
                  ✕
                </button>
              </div>
              <button
                @click="generateSingleTickerResearch(singleTickerQuery)"
                :disabled="isGeneratingTickerResearch || !singleTickerQuery.trim() || !marketStore.geminiApiKey"
                class="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-gray-800 disabled:text-gray-500 text-white rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <svg v-if="isGeneratingTickerResearch" class="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                </svg>
                <span>Deep Research</span>
              </button>
            </div>

            <div
              v-if="allHeldTickers.length > 0"
              class="flex items-center gap-1.5 flex-wrap pt-1 border-t border-gray-800/80 text-xs"
            >
              <span class="text-gray-400 text-[11px]">Your Portfolio Positions (Position-Aware):</span>
              <button
                v-for="t in allHeldTickers"
                :key="t"
                @click="
                  singleTickerQuery = t;
                  generateSingleTickerResearch(t);
                "
                class="px-2 py-0.5 rounded bg-gray-800 hover:bg-indigo-900/60 hover:text-indigo-200 border border-gray-700 hover:border-indigo-600 text-[11px] font-mono font-semibold text-gray-300 transition cursor-pointer"
              >
                {{ t }}
              </button>
            </div>
          </div>

          <div
            v-if="isGeneratingTickerResearch"
            class="p-8 rounded-2xl bg-gray-950/60 border border-indigo-500/30 text-center space-y-3 my-2"
          >
            <h4 class="text-sm font-bold text-white animate-pulse">
              {{ singleTickerProgress || `Analyzing ${singleTickerQuery}...` }}
            </h4>
            <p class="text-xs text-gray-400 max-w-sm mx-auto">
              Synthesizing fundamentals, catalysts, options volatility, and personalized position management guidance.
            </p>
          </div>

          <div v-else-if="singleTickerReport" class="space-y-4">
            <div
              v-if="singleTickerModelUsed || singleTickerFallbackNote"
              class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl border text-[11px]"
              :class="singleTickerFallbackNote ? 'bg-amber-950/30 border-amber-800/60 text-amber-200' : 'bg-gray-850 border-gray-800 text-gray-300'"
            >
              <div class="flex items-center gap-2 font-mono">
                <span class="px-2 py-0.5 rounded bg-indigo-950 border border-indigo-800 text-indigo-300 font-semibold">
                  {{ singleTickerModelUsed || 'Gemini' }}
                </span>
                <span
                  class="px-2 py-0.5 rounded border font-sans font-semibold"
                  :class="singleTickerUsedSearch ? 'bg-emerald-950/70 border-emerald-800 text-emerald-300' : 'bg-gray-800 border-gray-700 text-gray-400'"
                >
                  {{ singleTickerUsedSearch ? 'Google Search Grounded' : 'Standard Gemini' }}
                </span>
              </div>
              <span v-if="singleTickerFallbackNote" class="text-amber-300">{{ singleTickerFallbackNote }}</span>
            </div>

            <div class="bg-gray-950/60 border border-gray-800 rounded-2xl p-5 sm:p-7 shadow-inner">
              <div class="text-sm leading-relaxed text-gray-200" v-html="formatResearchMarkdown(singleTickerReport)"></div>
            </div>

            <div v-if="singleTickerSources.length > 0" class="bg-gray-850 border border-gray-800 rounded-xl p-4">
              <div class="text-xs font-semibold text-gray-400 uppercase mb-2">
                Grounded Web Sources ({{ singleTickerSources.length }})
              </div>
              <div class="flex flex-wrap gap-2">
                <a
                  v-for="(src, idx) in singleTickerSources"
                  :key="idx"
                  :href="src.uri"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-xs px-2.5 py-1 rounded-lg bg-gray-800 hover:bg-gray-750 text-indigo-300 hover:text-white border border-gray-700 transition flex items-center gap-1"
                >
                  <span>{{ src.title || src.uri }}</span>
                  <span>↗</span>
                </a>
              </div>
            </div>
          </div>

          <div v-else class="p-8 rounded-2xl bg-gray-950/40 border border-dashed border-gray-800 text-center space-y-2">
            <div class="text-2xl">🔍</div>
            <h4 class="text-sm font-bold text-white">Position-Aware Single-Stock Research</h4>
            <p class="text-xs text-gray-400 max-w-sm mx-auto">
              Click any held ticker above for a personalized position-management memo, or type a new ticker to evaluate entry &amp; CSP setups.
            </p>
          </div>
        </div>
      </div>

      <!-- Modal Footer -->
      <div class="flex justify-between items-center pt-3 border-t border-gray-800 text-xs text-gray-400">
        <div class="flex items-center gap-2">
          <span
            class="w-2 h-2 rounded-full"
            :class="marketStore.geminiApiKey ? 'bg-emerald-400' : 'bg-gray-600'"
          ></span>
          <span>{{ marketStore.geminiApiKey ? `Gemini Ready · ${activeModelLabel}` : 'API Key Not Set' }}</span>
        </div>
        <button
          type="button"
          @click="closeDeepResearchModal"
          class="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-lg text-xs font-semibold transition cursor-pointer"
        >
          Close
        </button>
      </div>
    </div>
  </div>
</template>
