import {GoogleGenAI} from "@google/genai";
import {drizzle} from "drizzle-orm/d1";
import {heroImages} from "../app/db/schema";
import {eq} from "drizzle-orm";
import {fetchDiary} from "./workflowz";
import {splitBeatDirectives} from "../app/hiphop/beat-styles";

/**
 * 日本時間で「昨日」の日付を YYYY-MM-DD で返す
 */
function getYesterdayJST(): string {
    const now = new Date();
    // UTC → JST (+9h) → 昨日 (-1d)
    const jstMs = now.getTime() + 9 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000;
    const yesterday = new Date(jstMs);
    const y = yesterday.getUTCFullYear();
    const m = String(yesterday.getUTCMonth() + 1).padStart(2, "0");
    const d = String(yesterday.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/**
 * 日本時間で「今日」の日付を YYYY-MM-DD で返す
 */
function getTodayJST(): string {
    const now = new Date();
    const jstMs = now.getTime() + 9 * 60 * 60 * 1000;
    const today = new Date(jstMs);
    const y = today.getUTCFullYear();
    const m = String(today.getUTCMonth() + 1).padStart(2, "0");
    const d = String(today.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/**
 * YYYY-MM-DD → YYYY/MM/DD
 */
function formatDateSlash(date: string): string {
    return date.replace(/-/g, "/");
}

// --- Weather fallback ---

/**
 * Gemini + Google Search で昨日の日本の天気を取得
 */
async function fetchYesterdayWeather(
    ai: GoogleGenAI,
    targetDate: string,
): Promise<string> {
    const dateStr = formatDateSlash(targetDate);
    const prompt = `${dateStr} の日本（東京）の天気はどうでしたか？天気、気温、特徴的な気象現象があれば教えてください。簡潔に3行程度で回答してください。`;

    const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
        config: {
            tools: [{googleSearch: {}}],
        },
    });

    let text = "";
    try {
        text = response.text ?? "";
    } catch {
        const parts = response.candidates?.[0]?.content?.parts;
        if (parts) {
            text = parts
                .filter((p: { text?: string }) => typeof p.text === "string")
                .map((p: { text?: string }) => p.text)
                .join("");
        }
    }

    return text || "晴れの穏やかな一日でした。";
}

// --- Image generation ---

/**
 * 日記/天気内容を英語の画像生成プロンプトに変換
 */
async function buildImagePrompt(
    ai: GoogleGenAI,
    content: string,
    dateStr: string,
    source: "diary" | "weather",
): Promise<string> {
    const context =
        source === "diary"
            ? `以下は ${dateStr} の日記です:\n${content}`
            : `以下は ${dateStr} の天気情報です:\n${content}`;

    const translationPrompt = `${context}

上記の内容を元に、かわいくてポップなイラストの画像生成プロンプトを英語で作成してください。
要件:
- イラストのスタイルはかわいく、ポップで、カラフルに
- 日記/天気の内容を反映した具体的なシーンを描写する
- 右下に日付「${formatDateSlash(dateStr)}」と「hidelberq」のテキストを配置する指示を含める
- プロンプトのみを出力し、余計な説明は不要
- 200語以内に収める`;

    const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: translationPrompt,
    });

    let prompt = "";
    try {
        prompt = response.text ?? "";
    } catch {
        const parts = response.candidates?.[0]?.content?.parts;
        if (parts) {
            prompt = parts
                .filter((p: { text?: string }) => typeof p.text === "string")
                .map((p: { text?: string }) => p.text)
                .join("");
        }
    }

    // フォールバックプロンプト
    if (!prompt.trim()) {
        prompt = `A cute, pop-style illustration of a colorful day. Bright pastel colors, kawaii aesthetic, cheerful atmosphere. Include the text "${formatDateSlash(dateStr)}" and "hidelberq" in the bottom-right corner.`;
    }

    return prompt.trim();
}

/** ヒーロー画像の生成に使うモデル (Imagen 4 は 2026-08-17 に提供終了したため後継の Nano Banana 2.1 を使う) */
const IMAGE_MODEL = "gemini-nano-banana-2.1";

type GeneratedImage = {
    bytes: Uint8Array;
    mimeType: string;
};

/**
 * Gemini の画像生成モデル (Nano Banana 2.1) で画像を生成し、バイナリと MIME タイプを返す
 */
async function generateImage(
    ai: GoogleGenAI,
    prompt: string,
): Promise<GeneratedImage> {
    const response = await ai.models.generateContent({
        model: IMAGE_MODEL,
        contents: prompt,
        config: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: {
                aspectRatio: "16:9",
            },
        },
    });

    const candidate = response.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    // 思考過程 (thought) の画像ではなく、最終出力の画像パートを使う
    const imagePart = parts.find((p) => p.inlineData?.data && !p.thought);

    if (!imagePart?.inlineData?.data) {
        const text = parts
            .filter((p) => typeof p.text === "string" && !p.thought)
            .map((p) => p.text)
            .join("");
        throw new Error(
            `${IMAGE_MODEL} did not return an image (finishReason: ${candidate?.finishReason ?? "unknown"}${text ? `, text: ${text.slice(0, 200)}` : ""})`,
        );
    }

    // base64 → Uint8Array
    const binaryString = atob(imagePart.inlineData.data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return {
        bytes,
        mimeType: imagePart.inlineData.mimeType ?? "image/png",
    };
}

// --- Main ---

export async function generateHeroImage(env: Env): Promise<string | null> {
    const geminiApiKey = env.GEMINI_API_KEY;
    if (!geminiApiKey) {
        console.log("GEMINI_API_KEY is not set, skipping hero image generation");
        return null;
    }

    const ai = new GoogleGenAI({apiKey: geminiApiKey});
    const db = drizzle(env.DB);
    const yesterdayDate = getYesterdayJST();
    const todayDate = getTodayJST();
    const imageKey = `hero/${todayDate}.png`;

    console.log(
        `Generating hero image for today ${todayDate} based on yesterday ${yesterdayDate}`,
    );

    // 1. WorkFlowz から昨日の日記を取得
    // Hiphop トラック用の指定行 (#beat) は画像のプロンプトに混ぜない
    const rawDiary = await fetchDiary(env, yesterdayDate);
    const diaryContent = splitBeatDirectives(rawDiary ?? "").diary || null;
    let source: "diary" | "weather" = "diary";

    // 2. 日記がなければ天気にフォールバック
    let contentForPrompt: string;
    if (diaryContent) {
        contentForPrompt = diaryContent;
        source = "diary";
        console.log("Using diary content for hero image");
    } else {
        contentForPrompt = await fetchYesterdayWeather(ai, yesterdayDate);
        source = "weather";
        console.log("Using weather fallback for hero image");
    }

    // 3. 画像生成プロンプトを構築
    const imagePrompt = await buildImagePrompt(
        ai,
        contentForPrompt,
        todayDate,
        source,
    );
    console.log("Image prompt:", imagePrompt);

    // 4. 画像生成
    const image = await generateImage(ai, imagePrompt);
    console.log(`Generated image: ${image.bytes.length} bytes (${image.mimeType})`);

    // 5. R2 に保存
    await env.HERO_BUCKET.put(imageKey, image.bytes, {
        httpMetadata: {
            contentType: image.mimeType,
            cacheControl: "public, max-age=86400",
        },
    });
    console.log(`Saved to R2: ${imageKey}`);

    // 6. DB に記録（既存レコードがあれば上書き）
    const existing = await db
        .select()
        .from(heroImages)
        .where(eq(heroImages.date, todayDate))
        .limit(1);

    if (existing.length > 0) {
        await db
            .update(heroImages)
            .set({
                imageKey,
                prompt: imagePrompt,
                source,
                diaryContent: diaryContent ?? null,
            })
            .where(eq(heroImages.date, todayDate));
    } else {
        await db.insert(heroImages).values({
            date: todayDate,
            imageKey,
            prompt: imagePrompt,
            source,
            diaryContent: diaryContent ?? null,
        });
    }

    console.log(`Hero image generation completed for ${todayDate}`);
    const sourceLabel = source === "diary" ? "日記" : "天気";
    return `ヒーロー画像を生成 (${sourceLabel}ベース: ${todayDate})`;
}

/**
 * 指定プロンプトで画像を再生成する
 * 既存のヒーローイメージのプロンプトを編集して再生成したい場合に使用
 */
export async function regenerateHeroImageWithPrompt(
    env: Env,
    customPrompt: string,
    targetDate: string,
): Promise<void> {
    const geminiApiKey = env.GEMINI_API_KEY;
    if (!geminiApiKey) {
        throw new Error("GEMINI_API_KEY is not set");
    }

    const ai = new GoogleGenAI({apiKey: geminiApiKey});
    const db = drizzle(env.DB);
    const imageKey = `hero/${targetDate}.png`;

    console.log(`Regenerating hero image for ${targetDate} with custom prompt`);

    // 画像生成
    const image = await generateImage(ai, customPrompt);
    console.log(`Generated image: ${image.bytes.length} bytes (${image.mimeType})`);

    // R2 に保存（上書き）
    await env.HERO_BUCKET.put(imageKey, image.bytes, {
        httpMetadata: {
            contentType: image.mimeType,
            cacheControl: "public, max-age=86400",
        },
    });
    console.log(`Saved to R2: ${imageKey}`);

    // DB を更新（既存レコードがあれば上書き、なければ新規）
    const existing = await db
        .select()
        .from(heroImages)
        .where(eq(heroImages.date, targetDate))
        .limit(1);

    if (existing.length > 0) {
        await db
            .update(heroImages)
            .set({
                imageKey,
                prompt: customPrompt,
                source: existing[0].source,
            })
            .where(eq(heroImages.date, targetDate));
    } else {
        await db.insert(heroImages).values({
            date: targetDate,
            imageKey,
            prompt: customPrompt,
            source: "diary",
        });
    }

    console.log(`Hero image regeneration completed for ${targetDate}`);
}
