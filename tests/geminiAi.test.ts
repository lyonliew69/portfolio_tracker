import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    callGeminiResearchAPI,
    discoverGeminiModels,
    resolveGeminiCandidateModels
} from '../src/services/geminiAi';

describe('Gemini AI Service & Model Cascade', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prioritizes gemini-4-neon for auto-paid and rolling flash for auto-free (no deprecated 3.7)', () => {
        const paid = resolveGeminiCandidateModels('auto-paid', 'research');
        expect(paid[0]).toBe('gemini-4-neon');
        expect(paid).toContain('gemini-4-hydrogen');
        expect(paid).toContain('gemini-flash-latest');
        expect(paid).not.toContain('gemini-3.7-flash');

        const free = resolveGeminiCandidateModels('auto-free', 'research');
        expect(free[0]).toBe('gemini-flash-latest');
        expect(free).not.toContain('gemini-4-neon');

        const custom = resolveGeminiCandidateModels('gemini-4-carbon', 'research');
        expect(custom[0]).toBe('gemini-4-carbon');
        expect(custom[1]).toBe('gemini-4-neon');
    });

    it('cascades past 429/403/404/503 errors instead of aborting on first non-404 failure', async () => {
        const calledUrls: string[] = [];
        const fetchMock = vi.fn(async (url: string) => {
            calledUrls.push(url);
            if (url.includes('gemini-4-neon')) {
                return {
                    ok: false,
                    status: 429,
                    json: async () => ({ error: { message: 'Quota exceeded for gemini-4-neon' } })
                } as any;
            }
            if (url.includes('gemini-4-hydrogen')) {
                return {
                    ok: false,
                    status: 403,
                    json: async () => ({ error: { message: 'Billing required' } })
                } as any;
            }
            if (url.includes('gemini-4-argon')) {
                return {
                    ok: false,
                    status: 503,
                    json: async () => ({ error: { message: 'Overloaded' } })
                } as any;
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [
                        {
                            content: { parts: [{ text: 'Analysis succeeded on fallback' }] },
                            groundingMetadata: {
                                groundingChunks: [
                                    { web: { title: 'Google Finance', uri: 'https://www.google.com/finance' } }
                                ]
                            }
                        }
                    ]
                })
            } as any;
        });

        vi.stubGlobal('fetch', fetchMock);

        const res = await callGeminiResearchAPI('Analyze NVDA', 'test-key', {
            enableSearch: true,
            preferredModel: 'auto-paid',
            systemInstruction: 'You are a PM.'
        });

        expect(res.modelUsed).toBe('gemini-flash-latest');
        expect(res.usedSearch).toBe(true);
        expect(res.text).toContain('Analysis succeeded');
        expect(res.sources.length).toBe(1);
        expect(calledUrls.length).toBe(4);

        // Verify native systemInstruction was sent in request body
        const firstCallBody = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
        expect(firstCallBody.systemInstruction.parts[0].text).toBe('You are a PM.');
    });

    it('automatically falls back from Google Search Grounding to Standard Gemini with fallbackNote', async () => {
        const fetchMock = vi.fn(async (_url: string, init: any) => {
            const body = JSON.parse(init.body);
            if (body.tools) {
                return {
                    ok: false,
                    status: 429,
                    json: async () => ({ error: { message: 'Search grounding quota exceeded' } })
                } as any;
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{ content: { parts: [{ text: 'Standard fallback report' }] } }]
                })
            } as any;
        });

        vi.stubGlobal('fetch', fetchMock);

        const res = await callGeminiResearchAPI('Briefing', 'test-key', {
            enableSearch: true,
            preferredModel: 'auto-free'
        });

        expect(res.usedSearch).toBe(false);
        expect(res.modelUsed).toBe('gemini-flash-latest');
        expect(res.fallbackNote).toContain('Standard Gemini');
    });

    it('fails fast on invalid API key (401) without retrying every model', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: false,
            status: 401,
            json: async () => ({ error: { message: 'API key not valid. Please pass a valid API key.' } })
        }) as any);

        vi.stubGlobal('fetch', fetchMock);

        await expect(
            callGeminiResearchAPI('Test', 'bad-key', { enableSearch: true, preferredModel: 'auto-paid' })
        ).rejects.toThrow(/API key not valid/i);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('discovers active generateContent Gemini models and filters out embeddings/TTS/deprecated IDs', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    models: [
                        { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
                        { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent'] },
                        { name: 'models/gemini-3.8-flash-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
                        { name: 'models/gemini-2.5-flash', displayName: 'Old 2.5', supportedGenerationMethods: ['generateContent'] },
                        { name: 'models/gemini-3.7-flash', displayName: 'Deprecated 3.7', supportedGenerationMethods: ['generateContent'] },
                        { name: 'models/text-embedding-004', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] }
                    ]
                })
            }) as any)
        );

        const models = await discoverGeminiModels('test-key');
        const ids = models.map((m) => m.id);
        expect(ids).toEqual(['gemini-4-neon', 'gemini-3.8-flash']);
    });
});
