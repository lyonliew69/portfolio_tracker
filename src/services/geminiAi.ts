export interface GeminiSource {
    title: string;
    uri: string;
}

export interface GeminiModelOption {
    id: string;
    label: string;
    description: string;
    tier?: 'paid' | 'free' | 'auto' | 'discovered';
}

export interface GeminiCallOptions {
    enableSearch?: boolean;
    preferredModel?: string;
    systemInstruction?: string;
    purpose?: 'research' | 'utility';
    onStatusUpdate?: (status: string) => void;
}

export interface GeminiResearchResponse {
    text: string;
    sources: GeminiSource[];
    searchQueries: string[];
    usedSearch: boolean;
    modelUsed: string;
    fallbackNote?: string;
}

export const DEFAULT_GEMINI_MODEL = 'auto-paid';

export const GEMINI_MODEL_PRESETS: GeminiModelOption[] = [
    {
        id: 'auto-paid',
        label: 'Auto — Paid Flagship (Gemini 4 Neon Primary)',
        description: 'Starts with gemini-4-neon, cascading to 4-hydrogen, 4-argon, and Flash if needed.',
        tier: 'auto'
    },
    {
        id: 'auto-free',
        label: 'Auto — Free Tier Safe (Flash Latest)',
        description: 'Uses rolling gemini-flash-latest and gemini-3.8-flash without hitting paid-only models.',
        tier: 'auto'
    },
    {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon (Paid Primary)',
        description: 'High-speed flagship model for complex financial & portfolio reasoning.',
        tier: 'paid'
    },
    {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen (Fast Paid)',
        description: 'Fast everyday Gemini 4 model for responsive research and follow-up Q&A.',
        tier: 'paid'
    },
    {
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon (Deep Reasoning)',
        description: 'Deep multi-step reasoning model (higher latency, paid tier).',
        tier: 'paid'
    },
    {
        id: 'gemini-flash-latest',
        label: 'Gemini Flash Latest (Rolling Alias)',
        description: 'Google rolling alias that automatically tracks the latest Flash release.',
        tier: 'free'
    },
    {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        description: 'Active stable Flash workhorse model (free & paid tier).',
        tier: 'free'
    }
];

export function resolveGeminiCandidateModels(
    preferredModel: string = DEFAULT_GEMINI_MODEL,
    purpose: 'research' | 'utility' = 'research'
): string[] {
    const clean = (preferredModel || DEFAULT_GEMINI_MODEL).trim();

    if (purpose === 'utility') {
        const list = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-neon'];
        if (clean && clean !== 'auto-paid' && clean !== 'auto-free' && clean !== 'auto') {
            return Array.from(new Set([clean, ...list]));
        }
        return list;
    }

    if (clean === 'auto-free') {
        return ['gemini-flash-latest', 'gemini-3.8-flash'];
    }

    const paidCascade = [
        'gemini-4-neon',
        'gemini-4-hydrogen',
        'gemini-4-argon',
        'gemini-flash-latest',
        'gemini-3.8-flash'
    ];

    if (!clean || clean === 'auto-paid' || clean === 'auto') {
        return paidCascade;
    }

    return Array.from(new Set([clean, ...paidCascade]));
}

function isInvalidApiKeyError(err: any): boolean {
    const msg = String(err?.message || '').toLowerCase();
    return (
        err?.status === 401 ||
        msg.includes('api key not valid') ||
        msg.includes('api_key_invalid') ||
        msg.includes('invalid api key')
    );
}

function isRetryableModelError(err: any): boolean {
    if (isInvalidApiKeyError(err)) return false;
    const status = err?.status;
    return [400, 403, 404, 429, 500, 503].includes(status);
}

export async function callGeminiResearchAPI(
    promptOrContents: string | any[],
    apiKey: string,
    enableSearchOrOptions: boolean | GeminiCallOptions = true,
    onStatusUpdateArg?: (status: string) => void
): Promise<GeminiResearchResponse> {
    if (!apiKey || !apiKey.trim()) {
        throw new Error('Google Gemini API Key is missing. Please enter your key in Settings.');
    }

    const options: GeminiCallOptions =
        typeof enableSearchOrOptions === 'object' && enableSearchOrOptions !== null
            ? enableSearchOrOptions
            : {
                enableSearch: enableSearchOrOptions,
                onStatusUpdate: onStatusUpdateArg
            };

    const enableSearch = options.enableSearch ?? true;
    const preferredModel = options.preferredModel || DEFAULT_GEMINI_MODEL;
    const purpose = options.purpose || 'research';
    const onStatusUpdate = options.onStatusUpdate || onStatusUpdateArg;
    const key = apiKey.trim();

    const candidateModels = resolveGeminiCandidateModels(preferredModel, purpose);

    const formattedContents = typeof promptOrContents === 'string'
        ? [{ role: 'user', parts: [{ text: promptOrContents }] }]
        : promptOrContents;

    const tryGenerate = async (modelName: string, withSearch: boolean) => {
        const payload: any = { contents: formattedContents };
        if (options.systemInstruction && options.systemInstruction.trim()) {
            payload.systemInstruction = {
                parts: [{ text: options.systemInstruction.trim() }]
            };
        }
        if (withSearch) {
            payload.tools = [{ google_search: {} }];
        }
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(key)}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err: any = new Error(data.error?.message || `API error ${res.status}`);
            err.status = res.status;
            throw err;
        }
        return data;
    };

    const runCascade = async (withSearch: boolean) => {
        let lastError: any = null;
        for (const model of candidateModels) {
            try {
                if (onStatusUpdate) {
                    onStatusUpdate(
                        withSearch
                            ? `Searching live Google Market Data with ${model}...`
                            : `Analyzing with ${model}...`
                    );
                }
                const data = await tryGenerate(model, withSearch);
                return { data, modelUsed: model, usedSearch: withSearch };
            } catch (err: any) {
                lastError = err;
                if (isInvalidApiKeyError(err)) {
                    throw err;
                }
                if (isRetryableModelError(err)) {
                    continue;
                }
                throw err;
            }
        }
        throw lastError || new Error('All candidate Gemini models failed.');
    };

    let result: { data: any; modelUsed: string; usedSearch: boolean } | null = null;
    let fallbackNote: string | undefined;

    try {
        result = await runCascade(enableSearch);
    } catch (err: any) {
        if (enableSearch && !isInvalidApiKeyError(err)) {
            if (onStatusUpdate) {
                onStatusUpdate('Search Grounding unavailable on current quota/tier — retrying with Standard Gemini...');
            }
            result = await runCascade(false);
            fallbackNote = `Google Search Grounding was unavailable (${err?.status ? `HTTP ${err.status}` : 'quota/tier limit'}); completed using Standard Gemini (${result.modelUsed}).`;
        } else {
            throw new Error(err?.message || 'Failed to generate analysis.');
        }
    }

    const candidate = result.data?.candidates?.[0];
    const text = candidate?.content?.parts?.map((p: any) => p.text || '').filter(Boolean).join('\n') || '';
    if (!text) {
        throw new Error('Gemini returned an empty response.');
    }

    const sources: GeminiSource[] = [];
    const seenUris = new Set<string>();
    const metadata = candidate?.groundingMetadata;
    if (metadata?.groundingChunks) {
        metadata.groundingChunks.forEach((chunk: any) => {
            if (chunk.web?.uri && !seenUris.has(chunk.web.uri)) {
                seenUris.add(chunk.web.uri);
                sources.push({
                    title: chunk.web.title || chunk.web.uri.replace(/^https?:\/\//, '').split('/')[0],
                    uri: chunk.web.uri
                });
            }
        });
    }

    return {
        text,
        sources,
        searchQueries: metadata?.webSearchQueries || [],
        usedSearch: result.usedSearch,
        modelUsed: result.modelUsed,
        fallbackNote
    };
}

export async function discoverGeminiModels(apiKey: string): Promise<GeminiModelOption[]> {
    if (!apiKey || !apiKey.trim()) {
        throw new Error('Please enter a Gemini API Key first.');
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`;
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error?.message || `Failed to list Gemini models (HTTP ${res.status})`);
    }

    const rawModels: any[] = Array.isArray(data.models) ? data.models : [];
    const excludedPatterns = [
        'embedding',
        'aqa',
        'imagen',
        'veo',
        'tts',
        'audio',
        'lyria',
        'robotics',
        'computer-use',
        'gemini-1.',
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3.7',
        'gemma-'
    ];

    const filtered: GeminiModelOption[] = rawModels
        .filter((m) => {
            const methods: string[] = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
            if (!methods.includes('generateContent')) return false;
            const id = String(m.name || '').replace(/^models\//, '').toLowerCase();
            if (!id.startsWith('gemini-')) return false;
            return !excludedPatterns.some((pat) => id.includes(pat));
        })
        .map((m) => {
            const id = String(m.name || '').replace(/^models\//, '');
            return {
                id,
                label: m.displayName ? `${m.displayName} (${id})` : id,
                description: m.description || 'Active Gemini text & reasoning model',
                tier: 'discovered' as const
            };
        });

    const rank = (id: string) => {
        if (id === 'gemini-4-neon') return 0;
        if (id === 'gemini-4-hydrogen') return 1;
        if (id === 'gemini-4-argon') return 2;
        if (id.startsWith('gemini-4')) return 3;
        if (id === 'gemini-flash-latest') return 4;
        if (id === 'gemini-3.8-flash') return 5;
        if (id.startsWith('gemini-3')) return 6;
        return 10;
    };

    return filtered.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

export async function testGeminiConnection(
    apiKey: string,
    preferredModel: string = DEFAULT_GEMINI_MODEL
): Promise<{ ok: boolean; modelUsed?: string; error?: string }> {
    try {
        const res = await callGeminiResearchAPI(
            'Test connection. Respond with JSON: {"status": "ok"}',
            apiKey,
            {
                enableSearch: false,
                preferredModel,
                purpose: 'research'
            }
        );
        if (res.text && res.text.toLowerCase().includes('ok')) {
            return { ok: true, modelUsed: res.modelUsed };
        }
        return { ok: true, modelUsed: res.modelUsed };
    } catch (err: any) {
        return { ok: false, error: err?.message || 'Connection failed' };
    }
}

export async function fetchGeminiBatchPrices(
    symbols: string[],
    apiKey: string,
    preferredModel?: string
): Promise<Record<string, number>> {
    if (!symbols || symbols.length === 0 || !apiKey || !apiKey.trim()) return {};
    const prompt = `You are a financial pricing assistant. Provide the current real-time or latest regular market closing stock price in USD for the following ticker symbols: ${symbols.join(', ')}.
Respond ONLY with a valid, clean JSON object mapping each ticker symbol to its numeric price, with no markdown code blocks, explanation, or extra commentary.
Example output format: {"AAPL": 225.50, "TSLA": 210.25, "NVDA": 128.30}`;

    try {
        const res = await callGeminiResearchAPI(prompt, apiKey, {
            enableSearch: true,
            preferredModel,
            purpose: 'utility'
        });
        if (!res || !res.text) return {};
        const clean = res.text.replace(/```json/gi, '').replace(/```/g, '').trim();
        const jsonMatch = clean.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            const results: Record<string, number> = {};
            for (const [sym, val] of Object.entries(parsed)) {
                const num = parseFloat(String(val));
                if (!isNaN(num) && num > 0) {
                    results[sym.toUpperCase().trim()] = num;
                }
            }
            return results;
        }
    } catch (e) {
        console.error('Failed to parse Gemini batch prices:', e);
    }
    return {};
}
