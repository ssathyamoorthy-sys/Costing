import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalEnv = { ...process.env };

const master = {
  products: [{ id: 1, code: 'PDD', name: 'Plain Dyed Dobby' }],
  rawMaterials: [{ id: 2, code: '1/16s K', description: null }],
  itemTypes: [{ id: 3, name: 'Bath Towel' }],
  hsnCodes: [{ id: 4, hsCode: '5802', description: 'Terry towelling' }],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  process.env = { ...originalEnv };
});
beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODEL;
});

describe('extractQuoteFromInput', () => {
  it('throws AiExtractNotConfiguredError and makes no network call when ANTHROPIC_API_KEY is unset', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const parseSpy = vi.fn();
    vi.doMock('@anthropic-ai/sdk', () => ({
      default: class {
        messages = { parse: parseSpy };
      },
    }));

    const { extractQuoteFromInput, AiExtractNotConfiguredError } = await import('./aiExtract');
    await expect(extractQuoteFromInput({ kind: 'text', text: 'hi', sourceLabel: 'pasted email/WhatsApp text' }, master)).rejects.toBeInstanceOf(
      AiExtractNotConfiguredError,
    );
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('returns parsed_output unchanged when the model returns a usable extraction', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const canned = {
      customer: { matchedId: null, guessedText: 'Acme Towels', confidence: 'low' },
      color: 'White',
      qtySets: 500,
      targetPrice: null,
      segments: [],
      warnings: [],
    };
    const parseSpy = vi.fn().mockResolvedValue({ parsed_output: canned });
    vi.doMock('@anthropic-ai/sdk', () => ({
      default: class {
        messages = { parse: parseSpy };
      },
    }));

    const { extractQuoteFromInput } = await import('./aiExtract');
    const result = await extractQuoteFromInput({ kind: 'text', text: 'hi', sourceLabel: 'pasted email/WhatsApp text' }, master);
    expect(result).toEqual(canned);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    const call = parseSpy.mock.calls[0][0];
    expect(call.system).toContain('PDD');
    expect(call.output_config.effort).toBe('low');
  });

  it('throws when the model returns no parsed_output', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const parseSpy = vi.fn().mockResolvedValue({ parsed_output: null });
    vi.doMock('@anthropic-ai/sdk', () => ({
      default: class {
        messages = { parse: parseSpy };
      },
    }));

    const { extractQuoteFromInput } = await import('./aiExtract');
    await expect(extractQuoteFromInput({ kind: 'text', text: 'hi', sourceLabel: 'pasted email/WhatsApp text' }, master)).rejects.toThrow(
      'AI did not return a usable extraction',
    );
  });

  it('passes an image content block + text block for image input', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const parseSpy = vi.fn().mockResolvedValue({
      parsed_output: { customer: null, color: null, qtySets: null, targetPrice: null, segments: [], warnings: [] },
    });
    vi.doMock('@anthropic-ai/sdk', () => ({
      default: class {
        messages = { parse: parseSpy };
      },
    }));

    const { extractQuoteFromInput } = await import('./aiExtract');
    await extractQuoteFromInput({ kind: 'image', base64: 'ZmFrZQ==', mediaType: 'image/png' }, master);
    const content = parseSpy.mock.calls[0][0].messages[0].content;
    expect(content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZQ==' } });
    expect(content[1].type).toBe('text');
  });
});

describe('with a GEMINI_API_KEY', () => {
  const match = (matchedId: number | null) => ({ matchedId, guessedText: 'x', confidence: 'high' });
  const canned = {
    customer: null,
    color: 'Navy',
    qtySets: 3000,
    targetPrice: 9.2,
    segments: [{ product: match(1), yarnComponents: [{ slot: 'Pile', rawMaterial: match(2), mixingPct: 60 }], items: [{ itemType: match(3), lengthCm: 140, widthCm: 70, gsm: 500, qtyPerSet: 2, hsnCode: match(null) }] }],
    warnings: [],
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const answer = (value: unknown) => reply(200, { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: JSON.stringify(value) }] } }] });
  const text = { kind: 'text', text: 'hi', sourceLabel: 'uploaded spreadsheet' } as const;

  /** Answers with each of `replies` in turn. The waits between tries are skipped. */
  async function ask(replies: (() => Response | Promise<Response>)[], input: Parameters<typeof import('./aiExtract').extractQuoteFromInput>[0] = text) {
    process.env.GEMINI_API_KEY = 'gemini-key';
    process.env.ANTHROPIC_API_KEY = 'claude-key';
    const asked = vi.fn(async (_url: string, _init: any) => replies.shift()!());
    vi.stubGlobal('fetch', asked);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    const { extractQuoteFromInput } = await import('./aiExtract');
    const result = extractQuoteFromInput(input, master).then((value) => ({ value, error: null as any }), (error) => ({ value: null, error }));
    await vi.runAllTimersAsync();
    return { ...(await result), asked };
  }

  it('asks Gemini rather than Claude, with the key in a header and not in the address', async () => {
    const { value, asked } = await ask([() => answer(canned)]);
    expect(value).toEqual(canned);
    const [url, init] = asked.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest:generateContent');
    expect(init.headers['x-goog-api-key']).toBe('gemini-key');
    const body = JSON.parse(init.body);
    expect(body.systemInstruction.parts[0].text).toContain('PDD');
    expect(body.generationConfig.responseJsonSchema.properties.segments.type).toBe('array');
  });
  it('sends a screenshot along', async () => {
    const { asked } = await ask([() => answer(canned)], { kind: 'image', base64: 'ZmFrZQ==', mediaType: 'image/png' });
    expect(JSON.parse(asked.mock.calls[0][1].body).contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } });
  });
  it('drops matches that are not on the lists', async () => {
    const { value } = await ask([() => answer({ ...canned, segments: [{ ...canned.segments[0], product: match(99) }] })]);
    expect(value!.segments[0].product).toEqual({ matchedId: null, guessedText: 'x', confidence: 'none' });
    expect(value!.segments[0].items[0].itemType.matchedId).toBe(3);
  });
  it('tries again while Google is overloaded, up to four times', async () => {
    const busy = () => reply(503, { error: { message: 'high demand' } });
    expect((await ask([busy, busy, () => answer(canned)])).value).toEqual(canned);
    vi.resetModules();
    const { error, asked } = await ask([busy, busy, busy, busy, () => answer(canned)]);
    expect(error.status).toBe(429);
    expect(asked).toHaveBeenCalledTimes(4);
  });
  it('says what is wrong without repeating what Google said', async () => {
    const cases: [() => Response | Promise<Response>, number, RegExp][] = [
      [() => reply(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }), 500, /not set up correctly/],
      [() => reply(403, { error: { message: 'denied' } }), 500, /not set up correctly/],
      [() => reply(404, { error: { message: 'no such model' } }), 500, /not set up correctly/],
      [() => reply(429, { error: { message: 'quota' } }), 429, /limit is used up/],
      [() => reply(400, { error: { message: 'Unable to process input image' } }), 502, /could not read/],
      [() => Promise.reject(new TypeError('fetch failed')), 504, /did not answer/],
    ];
    for (const [response, status, message] of cases) {
      vi.resetModules();
      const { error, asked } = await ask([response]);
      expect(error.status).toBe(status);
      expect(error.message).toMatch(message);
      expect(asked).toHaveBeenCalledTimes(1);
    }
  });
  it('refuses an answer that is blocked, cut off or not in the agreed form', async () => {
    for (const body of [{ promptFeedback: { blockReason: 'SAFETY' } }, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"customer":' }] } }] }, { candidates: [{ content: { parts: [{ text: '{"color":"Navy"}' }] } }] }]) {
      vi.resetModules();
      expect((await ask([() => reply(200, body)])).error.message).toBe('AI did not return a usable extraction');
    }
  });
});
