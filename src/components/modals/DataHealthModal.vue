<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useCurrencyStore } from '../../stores/currency';
import { usePortfolioStore } from '../../stores/portfolio';
import type { DuplicateGroup, OptionHolding, Transaction } from '../../types/portfolio';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'edit-transaction', tx: Transaction): void;
}>();

const store = usePortfolioStore();
const currencyStore = useCurrencyStore();

const activeTab = ref<'duplicates' | 'anomalies' | 'transfers' | 'expired'>('duplicates');

const report = computed(() => store.dataHealthReport);

const allDuplicateGroups = computed<DuplicateGroup[]>(() => [
  ...report.value.nearDuplicates,
  ...report.value.exactDuplicates
]);

const allAccountingAnomalies = computed(() => [
  ...report.value.oversells,
  ...report.value.orphanOptionCloses
]);

const recommendedRemoveIds = computed(() => {
  const ids: Array<string | number> = [];
  allDuplicateGroups.value.forEach(group => {
    group.transactions.forEach(tx => {
      if (tx.id !== group.recommendedKeepId) {
        ids.push(tx.id);
      }
    });
  });
  return ids;
});

function findTxById(id: string | number): Transaction | undefined {
  return store.transactions.find(t => String(t.id) === String(id));
}

function handleEditById(id: string | number) {
  const tx = findTxById(id);
  if (tx) {
    emit('edit-transaction', tx);
  }
}

async function cleanDuplicateGroup(group: DuplicateGroup) {
  const removeIds = group.transactions
    .filter(tx => tx.id !== group.recommendedKeepId)
    .map(tx => tx.id);
  if (removeIds.length === 0) return;
  await store.deleteTransactionsBulk(removeIds, `Clean duplicate group (${group.transactions[0]?.ticker || 'trade'})`);
}

async function cleanAllRecommendedDuplicates() {
  if (recommendedRemoveIds.value.length === 0) return;
  if (!confirm(`Remove ${recommendedRemoveIds.value.length} duplicate transaction(s) while keeping the best/priced record in each group? (You can Undo afterwards)`)) {
    return;
  }
  await store.deleteTransactionsBulk(recommendedRemoveIds.value, 'Clean all detected duplicates');
}

async function handleDeleteSingle(tx: Transaction) {
  await store.deleteTransactionsBulk([tx.id], `Remove duplicate ${tx.ticker} on ${tx.date}`);
}

async function handleQuickExpire(holding: OptionHolding) {
  await store.recordQuickExpiration(holding);
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.show) {
    emit('close');
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown));
</script>

<template>
  <div
    v-if="show"
    class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
    @click="emit('close')"
  >
    <div
      @click.stop
      class="bg-gray-900 border border-gray-700/90 rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl my-auto"
    >
      <!-- Header -->
      <div class="flex-shrink-0 p-4 sm:p-5 border-b border-gray-800 flex items-center justify-between bg-gray-850">
        <div class="flex items-center gap-3">
          <span
            class="p-2 rounded-xl border"
            :class="report.totalIssues === 0 ? 'bg-emerald-950/70 border-emerald-800 text-emerald-400' : 'bg-amber-950/70 border-amber-800 text-amber-400'"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
            </svg>
          </span>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="text-lg sm:text-xl font-bold text-white">Ledger Data Health & Audit</h2>
              <span
                class="text-xs px-2 py-0.5 rounded-full font-mono font-bold border"
                :class="report.healthScore >= 90 ? 'bg-emerald-950 border-emerald-700 text-emerald-300' : (report.healthScore >= 60 ? 'bg-amber-950 border-amber-700 text-amber-300' : 'bg-rose-950 border-rose-700 text-rose-300')"
              >
                Score: {{ report.healthScore }}/100
              </span>
            </div>
            <p class="text-xs text-gray-400 mt-0.5">
              Detects duplicate imports, oversold stock lots, orphan option closes, $0 transfers, and past-expiry contracts.
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button
            v-if="store.canUndo"
            @click="store.undoLastChange()"
            class="px-3 py-1.5 rounded-lg bg-amber-950/70 hover:bg-amber-900 border border-amber-700 text-amber-200 text-xs font-semibold transition cursor-pointer"
            :title="`Undo: ${store.lastSnapshot?.label}`"
          >
            ↩ Undo Last Change
          </button>
          <button
            @click="emit('close')"
            class="text-gray-400 hover:text-white text-xl px-2 py-1 rounded-lg hover:bg-gray-800 transition cursor-pointer"
          >
            ✕
          </button>
        </div>
      </div>

      <!-- Body -->
      <div class="overflow-y-auto flex-1 p-4 sm:p-5 space-y-4">
        <!-- Summary Cards -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <button
            type="button"
            @click="activeTab = 'duplicates'"
            class="p-3 rounded-xl border text-left transition cursor-pointer"
            :class="activeTab === 'duplicates' ? 'bg-indigo-950/40 border-indigo-500/70' : 'bg-gray-850 border-gray-800 hover:border-gray-700'"
          >
            <div class="text-[10px] uppercase font-semibold text-gray-400">Duplicates & Conflicts</div>
            <div class="text-xl font-bold font-mono mt-1" :class="allDuplicateGroups.length > 0 ? 'text-rose-400' : 'text-emerald-400'">
              {{ allDuplicateGroups.length }}
            </div>
            <div class="text-[11px] text-gray-400 mt-0.5">
              {{ report.nearDuplicates.length }} near / {{ report.exactDuplicates.length }} exact
            </div>
          </button>

          <button
            type="button"
            @click="activeTab = 'anomalies'"
            class="p-3 rounded-xl border text-left transition cursor-pointer"
            :class="activeTab === 'anomalies' ? 'bg-indigo-950/40 border-indigo-500/70' : 'bg-gray-850 border-gray-800 hover:border-gray-700'"
          >
            <div class="text-[10px] uppercase font-semibold text-gray-400">Accounting Anomalies</div>
            <div class="text-xl font-bold font-mono mt-1" :class="allAccountingAnomalies.length > 0 ? 'text-rose-400' : 'text-emerald-400'">
              {{ allAccountingAnomalies.length }}
            </div>
            <div class="text-[11px] text-gray-400 mt-0.5">
              {{ report.oversells.length }} oversells / {{ report.orphanOptionCloses.length }} option
            </div>
          </button>

          <button
            type="button"
            @click="activeTab = 'transfers'"
            class="p-3 rounded-xl border text-left transition cursor-pointer"
            :class="activeTab === 'transfers' ? 'bg-indigo-950/40 border-indigo-500/70' : 'bg-gray-850 border-gray-800 hover:border-gray-700'"
          >
            <div class="text-[10px] uppercase font-semibold text-gray-400">$0 Basis / Transfers</div>
            <div class="text-xl font-bold font-mono mt-1" :class="report.zeroCostTransfers.length > 0 ? 'text-amber-400' : 'text-emerald-400'">
              {{ report.zeroCostTransfers.length }}
            </div>
            <div class="text-[11px] text-gray-400 mt-0.5">Non-split buys at $0.00</div>
          </button>

          <button
            type="button"
            @click="activeTab = 'expired'"
            class="p-3 rounded-xl border text-left transition cursor-pointer"
            :class="activeTab === 'expired' ? 'bg-indigo-950/40 border-indigo-500/70' : 'bg-gray-850 border-gray-800 hover:border-gray-700'"
          >
            <div class="text-[10px] uppercase font-semibold text-gray-400">Past-Expiry Open Options</div>
            <div class="text-xl font-bold font-mono mt-1" :class="report.staleExpiredOptions.length > 0 ? 'text-amber-400' : 'text-emerald-400'">
              {{ report.staleExpiredOptions.length }}
            </div>
            <div class="text-[11px] text-gray-400 mt-0.5">Missing expire/assign row</div>
          </button>
        </div>

        <!-- TAB 1: Duplicates -->
        <div v-if="activeTab === 'duplicates'" class="space-y-3">
          <div v-if="allDuplicateGroups.length === 0" class="bg-emerald-950/20 border border-emerald-800/50 rounded-xl p-6 text-center">
            <div class="text-emerald-400 font-bold text-sm">No duplicate or near-duplicate transactions detected!</div>
            <p class="text-xs text-gray-400 mt-1">All {{ store.transactions.length }} transactions in your ledger are clean.</p>
          </div>
          <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-2 bg-rose-950/20 border border-rose-800/50 rounded-xl p-3 text-xs">
              <div class="text-rose-200">
                Found <strong>{{ allDuplicateGroups.length }} duplicate group(s)</strong>. Removing redundant rows keeps the best/priced entry in each group.
              </div>
              <button
                type="button"
                @click="cleanAllRecommendedDuplicates"
                class="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white font-semibold rounded-lg transition cursor-pointer"
              >
                Clean All Recommended ({{ recommendedRemoveIds.length }} rows)
              </button>
            </div>

            <div
              v-for="group in allDuplicateGroups"
              :key="group.id"
              class="bg-gray-850 border rounded-xl overflow-hidden text-xs"
              :class="group.kind === 'near' ? 'border-rose-800/70' : 'border-amber-800/60'"
            >
              <div class="p-3 bg-gray-900/70 border-b border-gray-800 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span
                    class="px-2 py-0.5 rounded text-[10px] font-bold uppercase border"
                    :class="group.kind === 'near' ? 'bg-rose-950 border-rose-700 text-rose-300' : 'bg-amber-950 border-amber-700 text-amber-300'"
                  >
                    {{ group.kind === 'near' ? 'Near Duplicate' : 'Exact Duplicate' }}
                  </span>
                  <span class="text-gray-200 font-medium">{{ group.reason }}</span>
                </div>
                <button
                  type="button"
                  @click="cleanDuplicateGroup(group)"
                  class="px-2.5 py-1 rounded bg-emerald-950 hover:bg-emerald-900 border border-emerald-700 text-emerald-300 text-[11px] font-semibold transition cursor-pointer"
                >
                  Keep Recommended & Clean
                </button>
              </div>
              <div class="divide-y divide-gray-800/80">
                <div
                  v-for="tx in group.transactions"
                  :key="tx.id"
                  class="p-2.5 px-3 flex flex-wrap items-center justify-between gap-2 font-mono"
                  :class="tx.id === group.recommendedKeepId ? 'bg-emerald-950/15' : 'bg-rose-950/10'"
                >
                  <div class="flex flex-wrap items-center gap-2.5">
                    <span
                      class="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold"
                      :class="tx.id === group.recommendedKeepId ? 'bg-emerald-900/60 text-emerald-300' : 'bg-rose-900/60 text-rose-300'"
                    >
                      {{ tx.id === group.recommendedKeepId ? 'KEEP' : 'DUPLICATE' }}
                    </span>
                    <span class="text-gray-400">{{ tx.date }}</span>
                    <span class="font-bold text-white">{{ tx.ticker }}</span>
                    <span class="text-gray-300">{{ tx.action }}</span>
                    <span v-if="tx.originalAction && tx.originalAction !== tx.action" class="text-[10px] text-amber-400 font-sans">
                      ({{ tx.originalAction }})
                    </span>
                    <span class="text-gray-200">Qty: {{ tx.quantity }}</span>
                    <span class="font-semibold" :class="(tx.price || 0) > 0 ? 'text-emerald-300' : 'text-rose-400'">
                      @ {{ currencyStore.formatMoney(tx.price) }}
                    </span>
                    <span v-if="tx.fee" class="text-gray-400">Fee: {{ currencyStore.formatMoney(tx.fee) }}</span>
                  </div>
                  <div class="flex items-center gap-2 font-sans">
                    <button
                      type="button"
                      @click="emit('edit-transaction', tx)"
                      class="text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      @click="handleDeleteSingle(tx)"
                      class="text-rose-400 hover:text-rose-300 font-semibold cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </div>

        <!-- TAB 2: Accounting Anomalies -->
        <div v-if="activeTab === 'anomalies'" class="space-y-2.5">
          <div v-if="allAccountingAnomalies.length === 0" class="bg-emerald-950/20 border border-emerald-800/50 rounded-xl p-6 text-center">
            <div class="text-emerald-400 font-bold text-sm">No oversells or orphan option closes detected!</div>
            <p class="text-xs text-gray-400 mt-1">Every stock sell and option close matched an open lot cleanly.</p>
          </div>
          <div
            v-for="anom in allAccountingAnomalies"
            :key="anom.id"
            class="bg-gray-850 border rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
            :class="anom.severity === 'error' ? 'border-rose-800/70' : 'border-amber-800/60'"
          >
            <div class="flex items-center gap-2.5">
              <span
                class="px-2 py-0.5 rounded text-[10px] font-bold uppercase border"
                :class="anom.severity === 'error' ? 'bg-rose-950 border-rose-700 text-rose-300' : 'bg-amber-950 border-amber-700 text-amber-300'"
              >
                {{ anom.type.replace(/_/g, ' ') }}
              </span>
              <span class="font-mono text-gray-400">{{ anom.date }}</span>
              <span class="text-gray-200">{{ anom.message }}</span>
            </div>
            <button
              type="button"
              @click="handleEditById(anom.transactionId)"
              class="px-2.5 py-1 rounded bg-indigo-950 hover:bg-indigo-900 border border-indigo-700 text-indigo-300 text-[11px] font-semibold cursor-pointer"
            >
              Inspect / Edit
            </button>
          </div>
        </div>

        <!-- TAB 3: $0 Transfers / Buys -->
        <div v-if="activeTab === 'transfers'" class="space-y-2.5">
          <div v-if="report.zeroCostTransfers.length === 0" class="bg-emerald-950/20 border border-emerald-800/50 rounded-xl p-6 text-center">
            <div class="text-emerald-400 font-bold text-sm">All stock purchases and transfers have valid cost basis!</div>
          </div>
          <div
            v-for="item in report.zeroCostTransfers"
            :key="item.id"
            class="bg-gray-850 border border-amber-800/60 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div class="flex items-center gap-2.5">
              <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-950 border border-amber-700 text-amber-300">
                $0 BASIS
              </span>
              <span class="font-mono text-gray-400">{{ item.date }}</span>
              <span class="text-gray-200">{{ item.message }}</span>
            </div>
            <button
              type="button"
              @click="handleEditById(item.transactionId)"
              class="px-2.5 py-1 rounded bg-indigo-950 hover:bg-indigo-900 border border-indigo-700 text-indigo-300 text-[11px] font-semibold cursor-pointer"
            >
              Set Cost Basis
            </button>
          </div>
        </div>

        <!-- TAB 4: Stale Expired Options -->
        <div v-if="activeTab === 'expired'" class="space-y-2.5">
          <div v-if="report.staleExpiredOptions.length === 0" class="bg-emerald-950/20 border border-emerald-800/50 rounded-xl p-6 text-center">
            <div class="text-emerald-400 font-bold text-sm">No past-expiration open option contracts!</div>
          </div>
          <div
            v-for="opt in report.staleExpiredOptions"
            :key="opt.key"
            class="bg-gray-850 border border-amber-800/60 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
          >
            <div class="flex flex-wrap items-center gap-2.5">
              <span class="px-2 py-0.5 rounded text-[10px] font-sans font-bold uppercase bg-amber-950 border border-amber-700 text-amber-300">
                PAST EXPIRY
              </span>
              <span class="font-bold text-white">{{ opt.symbol }}</span>
              <span class="text-gray-300">{{ opt.positionType }} {{ opt.quantity }}x {{ opt.optionType }} ${{ opt.strike }}</span>
              <span class="text-rose-400">Exp: {{ opt.expiration }}</span>
              <span class="text-gray-400">Avg Entry: {{ currencyStore.formatMoney(opt.avgCost) }}</span>
            </div>
            <button
              type="button"
              @click="handleQuickExpire(opt)"
              class="px-2.5 py-1 rounded font-sans bg-emerald-950 hover:bg-emerald-900 border border-emerald-700 text-emerald-300 text-[11px] font-semibold cursor-pointer"
            >
              Record Expiration ($0)
            </button>
          </div>
        </div>
      </div>

      <!-- Footer -->
      <div class="flex-shrink-0 p-4 border-t border-gray-800 flex justify-between items-center bg-gray-850 text-xs text-gray-400">
        <span>All cleanup operations create an automatic Undo snapshot before modifying your ledger.</span>
        <button
          type="button"
          @click="emit('close')"
          class="px-4 py-1.5 bg-gray-800 hover:bg-gray-700 text-white rounded-lg font-semibold transition border border-gray-700 cursor-pointer"
        >
          Close
        </button>
      </div>
    </div>
  </div>
</template>
