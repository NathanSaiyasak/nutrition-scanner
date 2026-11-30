// read-label: the AI label reader (30 Nov 2026). Runs on Supabase, never on the phone.
//
// The add form sends 1 to 3 photos of a nutrition label (shrunk on the phone, base64 JPEG) and the
// contributor passcode. This function:
//   1. checks the passcode and the daily limit in the database (claim_label_read, label-reader.sql),
//   2. asks Claude Haiku 5.5 to copy the nutrition table exactly as printed,
//   3. sends the reading back. The phone then fills the boxes and the person checks every value.
// Nothing is saved: the photos are not stored anywhere, only the day's count goes up by one.
//
// Secret: LABEL_READER_KEY (an Anthropic API key) is set in Supabase > Edge Functions > Secrets.
// It is never in the app or in this repository.
//
// Deploy with JWT checking off (the passcode is the check):
//   supabase functions deploy read-label --no-verify-jwt
import Anthropic from 'npm:@anthropic-ai/sdk@1.14.0';

const MODEL = 'claude-haiku-5-5';
const DAILY_LIMIT = 200; // about $0.30 a day at most (about $1.30 per 1,000 labels)
const MAX_PHOTOS = 3;
const MAX_PHOTO_CHARS = 2_500_000; // about 1.8 MB per photo once decoded; the phone sends ~300 KB

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const value = {
  type: ['string', 'null'],
  description: 'The number exactly as printed, without the unit, e.g. "12", "0.5", "<1". null if not printed or unreadable.',
};
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_nutrition_label', 'product_name', 'brand', 'quantity', 'basis', 'serving_size',
    'energy_kcal', 'fat_g', 'saturated_fat_g', 'carbohydrates_g', 'sugars_g', 'fibre_g', 'protein_g', 'sodium_mg',
    'ingredients', 'ins_numbers', 'unsure'],
  properties: {
    is_nutrition_label: { type: 'boolean', description: 'false if no nutrition table can be seen in the photos' },
    product_name: { type: ['string', 'null'] },
    brand: { type: ['string', 'null'] },
    quantity: { type: ['string', 'null'], description: 'Net weight or volume of the whole pack as printed, e.g. "60 g", "350 ml"' },
    basis: { type: 'string', enum: ['per serving', 'per 100 g', 'per 100 ml'], description: 'Which column the values below come from' },
    serving_size: { type: ['string', 'null'], description: 'Serving size as printed, e.g. "1 ซอง (60 กรัม)"' },
    energy_kcal: value, fat_g: value, saturated_fat_g: value, carbohydrates_g: value,
    sugars_g: value, fibre_g: value, protein_g: value, sodium_mg: value,
    ingredients: { type: ['string', 'null'], description: 'The ingredients list as printed, in its own language' },
    ins_numbers: { type: 'array', items: { type: 'string' }, description: 'INS or E numbers in the ingredients, e.g. ["621", "211"]' },
    unsure: {
      type: 'array',
      items: { type: 'string', enum: ['energy_kcal', 'fat_g', 'saturated_fat_g', 'carbohydrates_g', 'sugars_g', 'fibre_g', 'protein_g', 'sodium_mg', 'basis', 'serving_size'] },
      description: 'Values that are printed but blurred, cut off, glared or otherwise not read with confidence. Never list a value that is simply not printed on the label.',
    },
  },
};

const PROMPT = `These are photos of one packaged food or drink sold in Thailand. Read the nutrition table (ข้อมูลโภชนาการ) and the ingredients.

Rules:
- Copy numbers exactly as printed. Never estimate, calculate or guess a value. If a value is not printed, return null. If a number is blurred, cut off or hidden, return your best reading and list it in "unsure", or null if you cannot read it at all. A value that is not printed at all is null and is not "unsure".
- Write numbers with digits only, a dot for decimals and no thousands separator (1910, not 1,910). For "less than 1" (น้อยกว่า 1) write "<1".
- Thai labels usually give values per serving (หนึ่งหน่วยบริโภค). Use the per 100 g/ml column only if the label prints one and no per serving column.
- Energy in kcal (กิโลแคลอรี). If only kJ is printed, return null for energy.
- Sodium (โซเดียม) in mg. If the label gives salt in g instead, return null for sodium.
- Fibre is ใยอาหาร, saturated fat is ไขมันอิ่มตัว, sugars is น้ำตาล, carbohydrate is คาร์โบไฮเดรตทั้งหมด, protein is โปรตีน, fat is ไขมันทั้งหมด.
- A 0 only when the label prints 0.`;

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

// Passcode and daily count in one database call. Uses the service role, which only this function has.
async function claim(passcode: string): Promise<string> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(`${url}/rest/v1/rpc/claim_label_read`, {
    method: 'POST',
    headers: { apikey: key!, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_passcode: passcode, p_limit: DAILY_LIMIT }),
  });
  if (!res.ok) return 'error';
  return await res.json();
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'method' });

  const apiKey = Deno.env.get('LABEL_READER_KEY');
  if (!apiKey) return reply(503, { error: 'not-set-up' });

  let body: { passcode?: unknown; photos?: unknown };
  try { body = await req.json(); } catch { return reply(400, { error: 'bad-request' }); }
  const passcode = typeof body.passcode === 'string' ? body.passcode : '';
  const photos = Array.isArray(body.photos) ? body.photos : [];
  if (!passcode) return reply(403, { error: 'wrong-passcode' });
  if (!photos.length || photos.length > MAX_PHOTOS
    || !photos.every((p) => typeof p === 'string' && p.length > 100 && p.length < MAX_PHOTO_CHARS && /^[A-Za-z0-9+/=]+$/.test(p))) {
    return reply(400, { error: 'bad-photos' });
  }

  const claimed = await claim(passcode);
  if (claimed === 'wrong-passcode') return reply(403, { error: 'wrong-passcode' });
  if (claimed === 'limit') return reply(429, { error: 'limit' });
  if (claimed !== 'ok') return reply(500, { error: 'server' });

  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 45_000 });
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          ...photos.map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: data as string } })),
          { type: 'text' as const, text: PROMPT },
        ],
      }],
    });
    if (res.stop_reason === 'refusal') return reply(422, { error: 'unreadable' });
    const text = res.content.find((b) => b.type === 'text');
    if (!text || text.type !== 'text') return reply(422, { error: 'unreadable' });
    const reading = JSON.parse(text.text);
    return reply(200, { reading, usage: { input: res.usage.input_tokens, output: res.usage.output_tokens } });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return reply(429, { error: 'busy' });
    if (err instanceof Anthropic.APIError) {
      console.error('Anthropic error', err.status, err.message);
      return reply(502, { error: 'ai' });
    }
    console.error('read-label failed', err instanceof Error ? err.message : String(err));
    return reply(500, { error: 'server' });
  }
});
