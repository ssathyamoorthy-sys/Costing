import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

// Google Gemini reads the enquiries when GEMINI_API_KEY is in backend\.env, otherwise Claude with
// ANTHROPIC_API_KEY. Both defaults are fast, cheap and can read pictures; GEMINI_MODEL or ANTHROPIC_MODEL
// picks another one. Gemini's larger models read enquiries no better and take ten times as long.
// "latest" follows Google's current model, so it doesn't stop working when Google retires an older one.
const GEMINI_MODEL = () => process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
const CLAUDE_MODEL = () => process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';

export class AiExtractNotConfiguredError extends Error {}

/** The AI could not be asked. `message` is for the person waiting, `status` what to answer them with. */
export class AiServiceError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const BUSY = 'The AI service is busy, or its limit is used up for now. Try again in a minute, or enter the quote yourself.';
const NO_ANSWER = 'The AI service did not answer in time. Try again, or enter the quote yourself.';
const FAILED = 'The AI service could not read this right now. Try again, or enter the quote yourself.';
const MISCONFIGURED = 'AI filling is not set up correctly on the server (its key or model was refused). Tell your administrator.';

const confidence = z.enum(['high', 'low', 'none']);
const matchRef = () => z.object({ matchedId: z.number().int().positive().nullable(), guessedText: z.string(), confidence });

export const ExtractionResultSchema = z.object({
  customer: matchRef().nullable(),
  color: z.string().nullable(),
  qtySets: z.number().nullable(),
  targetPrice: z.number().nullable(),
  segments: z.array(
    z.object({
      product: matchRef(),
      yarnComponents: z.array(z.object({ slot: z.string(), rawMaterial: matchRef(), mixingPct: z.number().nullable() })),
      items: z.array(
        z.object({
          itemType: matchRef(),
          lengthCm: z.number().nullable(),
          widthCm: z.number().nullable(),
          gsm: z.number().nullable(),
          qtyPerSet: z.number().nullable(),
          hsnCode: matchRef(),
        }),
      ),
    }),
  ),
  warnings: z.array(z.string()),
});
export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;

export interface MasterDataContext {
  customers?: { id: number; name: string }[];
  products: { id: number; code: string; name: string | null }[];
  rawMaterials: { id: number; code: string; description: string | null }[];
  itemTypes: { id: number; name: string }[];
  hsnCodes: { id: number; hsCode: string; description: string }[];
}

function formatList(rows: { id: number }[], render: (row: any) => string): string {
  if (rows.length === 0) return '(none on file)';
  return rows.map((r) => `${r.id}: ${render(r)}`).join('\n');
}

function buildSystemPrompt(master: MasterDataContext): string {
  const sections = [
    `You read customer product inquiries (screenshots, spreadsheets, or pasted emails/WhatsApp messages) for a terry towel manufacturer and extract a structured quote draft.`,
    master.customers
      ? `Existing customers (id: name):\n${formatList(master.customers, (c) => c.name)}`
      : `The quote already has a fixed customer - do not try to identify one.`,
    `Existing products (id: code / name):\n${formatList(master.products, (p) => `${p.code}${p.name ? ' / ' + p.name : ''}`)}`,
    `Existing raw materials / yarns (id: code / description):\n${formatList(master.rawMaterials, (r) => `${r.code}${r.description ? ' / ' + r.description : ''}`)}`,
    `Existing item types (id: name):\n${formatList(master.itemTypes, (i) => i.name)}`,
    `Existing HSN codes (id: hsCode / description):\n${formatList(master.hsnCodes, (h) => `${h.hsCode} / ${h.description}`)}`,
    [
      `For the customer (if applicable), product, each yarn raw material, each item type, and each HSN code, try to match the text you read against the lists above.`,
      `Set matchedId only when you are reasonably confident it's the same real-world thing (exact or near-exact code/name match). Otherwise leave matchedId null and put your best-guess raw text in guessedText so a human can pick the closest real record.`,
      `Rate your own confidence per field as "high" (clear match), "low" (plausible guess), or "none" (no real signal).`,
    ].join(' '),
    [
      `Domain hints: GSM is grams per square meter. Yarn recipe slots are typically named Ground, Pile, Weft, or Scoured.`,
      `Within one product segment, the yarn components' mixingPct values should sum to roughly 100 - if the source clearly implies a recipe that doesn't, add a note to warnings instead of silently fixing it.`,
      `Leave a numeric field null rather than guessing a value the source doesn't state.`,
      `Do not fabricate any data not present in the source material.`,
    ].join(' '),
  ];
  return sections.join('\n\n');
}

export type ExtractInput =
  | { kind: 'image'; base64: string; mediaType: string }
  | { kind: 'text'; text: string; sourceLabel: 'pasted email/WhatsApp text' | 'uploaded spreadsheet' };

export async function extractQuoteFromInput(input: ExtractInput, master: MasterDataContext): Promise<ExtractionResult> {
  const ask = process.env.GEMINI_API_KEY ? askGemini : process.env.ANTHROPIC_API_KEY ? askClaude : null;
  if (!ask) throw new AiExtractNotConfiguredError();
  const question = input.kind === 'image' ? 'Extract the quote inquiry from this screenshot.' : `Extract the quote inquiry from this ${input.sourceLabel}:\n\n${input.text}`;
  const answer = await ask(buildSystemPrompt(master), question, input.kind === 'image' ? input : null);
  if (!answer) throw new Error('AI did not return a usable extraction');
  return onlyKnown(answer, master);
}

type Image = { base64: string; mediaType: string };

async function askClaude(system: string, question: string, image: Image | null): Promise<ExtractionResult | null> {
  const content: Anthropic.ContentBlockParam[] = [{ type: 'text', text: question }];
  if (image) content.unshift({ type: 'image', source: { type: 'base64', media_type: image.mediaType as any, data: image.base64 } });
  try {
    const response = await new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }).messages.parse({
      model: CLAUDE_MODEL(),
      max_tokens: 4096,
      system,
      output_config: { effort: 'low', format: zodOutputFormat(ExtractionResultSchema) },
      messages: [{ role: 'user', content }],
    });
    return response.parsed_output;
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) throw new AiServiceError(429, BUSY);
    if (err instanceof Anthropic.APIConnectionError) throw new AiServiceError(504, NO_ANSWER);
    if (err instanceof Anthropic.APIError) console.error('[aiExtract] Claude', err);
    if (err instanceof Anthropic.AuthenticationError) throw new AiServiceError(500, MISCONFIGURED);
    if (err instanceof Anthropic.APIError) throw new AiServiceError(502, FAILED);
    throw err;
  }
}

const TRIES = 4;

async function askGemini(system: string, question: string, image: Image | null): Promise<ExtractionResult | null> {
  const parts: object[] = [{ text: question }];
  if (image) parts.unshift({ inlineData: { mimeType: image.mediaType, data: image.base64 } });
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: z.toJSONSchema(ExtractionResultSchema), maxOutputTokens: 32768 },
  });

  for (let attempt = 1; ; attempt++) {
    let res: Response;
    let answer: any;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL())}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY! },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      answer = await res.json().catch(() => null);
    } catch (err) {
      console.error('[aiExtract] Gemini', err);
      throw new AiServiceError(504, NO_ANSWER);
    }
    if (res.ok) {
      const candidate = answer?.candidates?.[0];
      const text = (candidate?.content?.parts ?? []).filter((p: any) => !p.thought && p.text).map((p: any) => p.text).join('');
      const read = ExtractionResultSchema.safeParse(parseJson(text));
      if (read.success) return read.data;
      console.error('[aiExtract] Gemini gave no usable answer:', candidate?.finishReason ?? answer?.promptFeedback?.blockReason ?? 'no reason given');
      return null;
    }
    // Overloaded for a moment is common, and usually over within a few tries.
    if ([500, 503].includes(res.status) && attempt < TRIES) {
      await new Promise((r) => setTimeout(r, attempt * 1000));
      continue;
    }
    console.error('[aiExtract] Gemini', res.status, answer?.error?.message);
    if (res.status === 429 || res.status === 503) throw new AiServiceError(429, BUSY);
    // 400 is also what a wrong key gets; a picture it can't open is the other reason for it.
    const refusedKey = [401, 403, 404].includes(res.status) || /API key/i.test(answer?.error?.message ?? '');
    throw refusedKey ? new AiServiceError(500, MISCONFIGURED) : new AiServiceError(502, FAILED);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Drops a match that isn't on the lists the AI was given: it would fill a box with something that doesn't exist. */
function onlyKnown(result: ExtractionResult, master: MasterDataContext): ExtractionResult {
  const check = (match: { matchedId: number | null; confidence: string }, list: { id: number }[] = []) => {
    if (match.matchedId === null || list.some((row) => row.id === match.matchedId)) return;
    match.matchedId = null;
    match.confidence = 'none';
  };
  if (result.customer) check(result.customer, master.customers);
  for (const segment of result.segments) {
    check(segment.product, master.products);
    segment.yarnComponents.forEach((y) => check(y.rawMaterial, master.rawMaterials));
    segment.items.forEach((item) => {
      check(item.itemType, master.itemTypes);
      check(item.hsnCode, master.hsnCodes);
    });
  }
  return result;
}
