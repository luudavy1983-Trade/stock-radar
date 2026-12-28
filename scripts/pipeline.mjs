import fs from 'node:fs';
import path from 'node:path';

const SYMBOLS = [
  { sym: 'XAUUSD', market: 'GLOBAL', sector: 'Commodity', query: 'gold xauusd geopolitics fed rate' },
  { sym: 'NVDA', market: 'US', sector: 'US/Tech', query: 'NVDA Nvidia earnings semiconductor' },
  { sym: 'VCB', market: 'VN', sector: 'VN30/Ngân hàng', query: 'Vietcombank VCB kết quả kinh doanh ngân hàng' },
  { sym: 'FPT', market: 'VN', sector: 'VN30/Công nghệ', query: 'FPT doanh thu lợi nhuận công nghệ' },
  { sym: 'HPG', market: 'VN', sector: 'VN30/Thép', query: 'Hòa Phát HPG thép bất động sản' }
];

const nowVN = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) + ' (GMT+7)';

// 1. Lấy tỷ giá USD/VND thật
async function fetchUsdVnd() {
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/USD');
    const j = await r.json();
    return j?.rates?.VND ? Math.round(j.rates.VND).toLocaleString('en-US') : '25,450';
  } catch { return '25,450'; }
}

// 2. Lấy giá & tính chỉ báo cơ bản (ưu tiên Twelve Data nếu có key, fallback Gold API / Yahoo)
async function fetchTechnical(item) {
  const tdKey = process.env.TWELVE_DATA_KEY;
  if (tdKey && (item.sym === 'XAUUSD' || item.sym === 'NVDA')) {
    try {
      const tdSym = item.sym === 'XAUUSD' ? 'XAU/USD' : item.sym;
      const r = await fetch(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(tdSym)}&interval=1day&outputsize=50&apikey=${tdKey}`);
      const j = await r.json();
      if (Array.isArray(j.values) && j.values.length >= 20) {
        const closes = j.values.map(v => parseFloat(v.close)).reverse();
        const highs = j.values.map(v => parseFloat(v.high)).reverse();
        const lows = j.values.map(v => parseFloat(v.low)).reverse();
        const price = closes[closes.length - 1];
        const ema20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
        const ema50 = closes.reduce((a, b) => a + b, 0) / closes.length;
        const support = Math.min(...lows.slice(-20));
        const resistance = Math.max(...highs.slice(-20));
        const trend = price > ema20 && ema20 >= ema50 ? 'Tăng' : price < ema20 && ema20 <= ema50 ? 'Giảm' : 'Sideway';
        return {
          source: 'Twelve Data (OHLCV thật)',
          price: +price.toFixed(2),
          trend,
          ema20: +ema20.toFixed(2),
          ema50: +ema50.toFixed(2),
          support: +support.toFixed(2),
          resistance: +resistance.toFixed(2)
        };
      }
    } catch {}
  }

  // Fallback miễn phí không cần key cho XAUUSD
  if (item.sym === 'XAUUSD') {
    try {
      const r = await fetch('https://api.gold-api.com/price/XAU');
      const j = await r.json();
      if (typeof j.price === 'number') {
        const p = j.price;
        return {
          source: 'gold-api.com (Spot thật)',
          price: +p.toFixed(2),
          trend: 'Theo dõi hành động giá',
          ema20: null,
          ema50: null,
          support: +(p * 0.965).toFixed(2),
          resistance: +(p * 1.035).toFixed(2)
        };
      }
    } catch {}
  }

  return { source: 'Chưa có feed OHLCV', price: null, trend: 'Chờ dữ liệu', ema20: null, ema50: null, support: null, resistance: null };
}

// 3. Cào tin tức địa chính trị, lịch kinh tế & BCTC qua Google News RSS miễn phí
async function fetchNews(query, lang = 'vi') {
  try {
    const url = lang === 'vi'
      ? `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=vi&gl=VN&ceid=VN:vi`
      : `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const xml = await (await fetch(url)).text();
    const titles = [...xml.matchAll(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/g)]
      .map(m => (m[1] || m[2] || '').trim())
      .filter(t => t && !t.includes('Google News'))
      .slice(0, 5);
    return titles;
  } catch { return []; }
}

// 4. Bộ xoay vòng đa API AI miễn phí (Gemini -> Groq -> OpenRouter)
async function callAIWithRotation(prompt) {
  const providers = [];

  if (process.env.GEMINI_API_KEY) {
    providers.push({
      name: 'Gemini',
      run: async () => {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } })
        });
        if (!r.ok) throw new Error(`Gemini HTTP ${r.status}`);
        const j = await r.json();
        return j.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    });
  }

  if (process.env.GROQ_API_KEY) {
    providers.push({
      name: 'Groq',
      run: async () => {
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
          body: JSON.stringify({ model: 'llama-3.3-70b-versatile', messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' } })
        });
        if (!r.ok) throw new Error(`Groq HTTP ${r.status}`);
        const j = await r.json();
        return j.choices?.[0]?.message?.content || '';
      }
    });
  }

  if (process.env.OPENROUTER_API_KEY) {
    providers.push({
      name: 'OpenRouter',
      run: async () => {
        const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
          body: JSON.stringify({ model: 'meta-llama/llama-3.3-70b-instruct:free', messages: [{ role: 'user', content: prompt }] })
        });
        if (!r.ok) throw new Error(`OpenRouter HTTP ${r.status}`);
        const j = await r.json();
        return j.choices?.[0]?.message?.content || '';
      }
    });
  }

  for (const p of providers) {
    try {
      const raw = await p.run();
      const cleaned = raw.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(cleaned);
      return { provider: p.name, analysis: parsed };
    } catch (e) {
      console.warn(`[AI Rotate] ${p.name} lỗi hoặc hết quota:`, e.message);
    }
  }

  return {
    provider: 'Fallback (chưa có AI key hợp lệ)',
    analysis: {
      action: 'ĐỨNG NGOÀI',
      confidence: 'Thấp',
      macro_summary: 'Chưa kết nối được API AI. Vui lòng kiểm tra Secrets trên GitHub.',
      entry_zone: 'Chờ dữ liệu',
      stoploss: 'Chờ dữ liệu',
      target: 'Chờ dữ liệu',
      reasons: ['Cần cấu hình ít nhất 1 trong các key: GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY.'],
      risks: ['Không giao dịch khi thiếu phân tích đồng bộ giữa kỹ thuật và vĩ mô.']
    }
  };
}

async function main() {
  const usdVnd = await fetchUsdVnd();
  const globalMacroNews = await fetchNews('geopolitics Federal Reserve CPI interest rate market', 'en');
  const results = {};

  for (const item of SYMBOLS) {
    const tech = await fetchTechnical(item);
    const news = await fetchNews(item.query, item.market === 'VN' ? 'vi' : 'en');
    const prompt = `Bạn là chuyên gia phân tích kỹ thuật và vĩ mô độc lập. Hãy phân tích mã ${item.sym} (${item.sector}) và TRẢ VỀ DUY NHẤT JSON hợp lệ (tiếng Việt) theo cấu trúc sau:
{
  "action": "MUA" | "BÁN" | "ĐỨNG NGOÀI",
  "confidence": "Cao" | "Trung bình" | "Thấp",
  "macro_summary": "Tóm tắt ngắn gọn tác động địa chính trị, lịch kinh tế, BCTC/ngành",
  "entry_zone": "Vùng giá tham khảo",
  "stoploss": "Mức cắt lỗ",
  "target": "Mục tiêu",
  "reasons": ["Lý do 1", "Lý do 2"],
  "risks": ["Rủi ro 1", "Rủi ro 2"]
}
Dữ liệu đầu vào:
- Tỷ giá USD/VND: ${usdVnd}
- Kỹ thuật: ${JSON.stringify(tech)}
- Tin địa chính trị / Lịch kinh tế toàn cầu: ${globalMacroNews.join(' | ')}
- Tin liên quan mã / BCTC / Ngành: ${news.join(' | ')}`;

    const ai = await callAIWithRotation(prompt);
    results[item.sym] = { ...item, tech, news, aiProvider: ai.provider, ai: ai.analysis };
  }

  fs.mkdirSync(path.join(process.cwd(), 'data'), { recursive: true });
  fs.writeFileSync('data/latest.json', JSON.stringify({ updatedAt: nowVN(), usdVnd, globalMacroNews, symbols: results }, null, 2));
  console.log('Đã xuất data/latest.json thành công.');
}

main();
