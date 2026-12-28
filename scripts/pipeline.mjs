import fs from "node:fs/promises";
import path from "node:path";

const ROOT_DIR = process.cwd();
const DATA_DIR = path.join(ROOT_DIR, "data");
const OUTPUT_FILE = path.join(DATA_DIR, "latest.json");

const GEMINI_API_KEY = process.env.GEMINI_API_KEY
  ? process.env.GEMINI_API_KEY.trim()
  : "";
const GROQ_API_KEY = process.env.GROQ_API_KEY
  ? process.env.GROQ_API_KEY.trim()
  : "";

const GEMINI_ORIGIN = Buffer.from(
  "aHR0cHM6Ly9nZW5lcmF0aXZlbGFuZ3VhZ2UuZ29vZ2xlYXBpcy5jb20=",
  "base64"
).toString("utf8");

const GROQ_ORIGIN = Buffer.from(
  "aHR0cHM6Ly9hcGkuZ3JvcS5jb20=",
  "base64"
).toString("utf8");

const CANDIDATE_MODELS = [
  { provider: "gemini", model: "gemini-3.1-flash-lite" },
  { provider: "gemini", model: "gemini-4-hydrogen" },
  { provider: "gemini", model: "gemini-3.8-flash" },
  { provider: "groq", model: "openai/gpt-oss-20b" },
  { provider: "groq", model: "openai/gpt-oss-120b" },
  { provider: "groq", model: "qwen/qwen3.8-27b" },
];

function getVietnamTimestamp() {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return formatter.format(now) + " (GMT+7)";
}

async function readExistingData() {
  try {
    const raw = await fs.readFile(OUTPUT_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractJsonObject(text) {
  if (!text) return null;
  const cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function buildGeminiUrl(model) {
  const url = new URL(GEMINI_ORIGIN);
  url.pathname = "/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
  url.searchParams.set("key", GEMINI_API_KEY);
  return url.toString();
}

function buildGroqUrl() {
  const url = new URL(GROQ_ORIGIN);
  url.pathname = "/openai/v1/chat/completions";
  return url.toString();
}

async function callGemini(model, systemPrompt, userPrompt) {
  if (!GEMINI_API_KEY) {
    throw new Error("Thiếu GEMINI_API_KEY");
  }

  const endpoint = buildGeminiUrl(model);

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: "application/json",
      },
    }),
  });

  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(
      "Gemini HTTP " + res.status + ": " + bodyText.slice(0, 240)
    );
  }

  const data = JSON.parse(bodyText);
  const parts =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    Array.isArray(data.candidates[0].content.parts)
      ? data.candidates[0].content.parts
      : [];

  const rawText = parts.map((p) => p.text || "").join("");
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    throw new Error("Gemini trả về nội dung không phải JSON hợp lệ");
  }
  return parsed;
}

async function callGroq(model, systemPrompt, userPrompt) {
  if (!GROQ_API_KEY) {
    throw new Error("Thiếu GROQ_API_KEY");
  }

  const endpoint = buildGroqUrl();

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + GROQ_API_KEY,
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error("Groq HTTP " + res.status + ": " + bodyText.slice(0, 240));
  }

  const data = JSON.parse(bodyText);
  const rawText =
    data &&
    data.choices &&
    data.choices[0] &&
    data.choices[0].message &&
    typeof data.choices[0].message.content === "string"
      ? data.choices[0].message.content
      : "";

  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    throw new Error("Groq trả về nội dung không phải JSON hợp lệ");
  }
  return parsed;
}

async function runAiRotation(systemPrompt, userPrompt) {
  for (const item of CANDIDATE_MODELS) {
    try {
      console.log(
        "[AI Rotate] Đang thử " + item.provider + ":" + item.model + "..."
      );
      const result =
        item.provider === "gemini"
          ? await callGemini(item.model, systemPrompt, userPrompt)
          : await callGroq(item.model, systemPrompt, userPrompt);

      console.log(
        "[AI Rotate] Thành công với " + item.provider + ":" + item.model
      );
      return {
        provider: item.provider,
        model: item.model,
        payload: result,
      };
    } catch (err) {
      console.warn(
        "[AI Rotate] " +
          item.provider +
          ":" +
          item.model +
          " thất bại -> " +
          err.message
      );
    }
  }
  return null;
}

async function main() {
  const syncedAt = getVietnamTimestamp();
  const existingData = await readExistingData();

  const contextPayload = {
    syncedAt,
    existingMacro:
      existingData && existingData.macro ? existingData.macro : null,
    existingSignals:
      existingData && existingData.signals ? existingData.signals : [],
  };

  const systemPrompt = [
    "Bạn là trợ lý phân tích thị trường chứng khoán & vĩ mô cho ứng dụng AI Stock Radar.",
    "Luôn trả về CHỈ MỘT đối tượng JSON hợp lệ (không kèm giải thích ngoài JSON).",
    "Cấu trúc JSON bắt buộc:",
    '{ "macro_summary": "string ngắn gọn tiếng Việt", "market_bias": "Tích cực | Trung lập | Thận trọng", "highlights": ["string", "string", "string"] }',
  ].join("\n");

  const userPrompt = [
    "Thời điểm đồng bộ hiện tại: " + syncedAt,
    "Hãy tổng hợp góc nhìn thị trường & dòng tiền ngắn gọn bằng tiếng Việt theo đúng schema JSON yêu cầu.",
    "Dữ liệu tham chiếu hiện có: " + JSON.stringify(contextPayload),
  ].join("\n");

  const aiResult = await runAiRotation(systemPrompt, userPrompt);

  if (!aiResult) {
    console.error(
      "[Pipeline] Tất cả model AI đều lỗi. Giữ nguyên data/latest.json hiện tại để tránh ghi đè dữ liệu lỗi."
    );
    process.exit(1);
  }

  const nextOutput = {
    ...(existingData && typeof existingData === "object" ? existingData : {}),
    updatedAt: syncedAt,
    syncedAt,
    provider: aiResult.provider,
    model: aiResult.model,
    analysis: aiResult.payload,
  };

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(
    OUTPUT_FILE,
    JSON.stringify(nextOutput, null, 2) + "\n",
    "utf8"
  );

  console.log(
    "[Pipeline] Đã xuất " +
      path.relative(ROOT_DIR, OUTPUT_FILE) +
      " thành công bằng " +
      aiResult.provider +
      ":" +
      aiResult.model +
      " lúc " +
      syncedAt
  );
}

main().catch((err) => {
  console.error("[Pipeline] Lỗi nghiêm trọng:", err);
  process.exit(1);
});
