import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createGeminiModel } from './model.js';
import { tokenUsage } from './token-usage.js';

it('collects Gemini usage from a real LangChain response callback', async (t) => {
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fixture-key';
  t.after(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  });
  const replies = [
    { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 },
    {
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      thoughtsTokenCount: 800,
      cachedContentTokenCount: 40,
      totalTokenCount: 920,
    },
    { promptTokenCount: 10, candidatesTokenCount: 7, totalTokenCount: 12 },
    { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 20.5 },
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ text: 'hello' }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: replies.shift(),
  }), { headers: { 'content-type': 'application/json' } }));
  const model = createGeminiModel({ provider: 'gemini', model: 'gemini-3.1-pro-preview', attempt: 1, maxAttempts: 1, maxFiles: 20, maxFileBytes: 60000 });
  await model.invoke('hello');
  assert.deepEqual(tokenUsage(), { input: 12, output: 5 });
  await model.invoke('hello');
  assert.deepEqual(tokenUsage(), { input: 112, output: 825 });
  await model.invoke('hello');
  assert.deepEqual(tokenUsage(), { input: 122, output: 832 });
  await model.invoke('hello');
  assert.deepEqual(tokenUsage(), { input: 132, output: 837 });
});
