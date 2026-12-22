import {GoogleGenAI} from "@google/genai";
import {drizzle} from "drizzle-orm/d1";
import {heroImages} from "../app/db/schema";
import {eq} from "drizzle-orm";
import {fetchDiary} from "./workflowz";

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

/**
 * Imagen 4 で画像を生成し、PNG バイナリを返す
 */
async function generateImage(
    ai: GoogleGenAI,
    prompt: string,
): Promise<Uint8Array> {
    const response = await ai.models.generateImages({
        model: "imagen-4.0-generate-001",
        prompt,
        config: {
            numberOfImages: 1,
            aspectRatio: "16:9",
        },
    });

    const generatedImages = response.generatedImages;
    if (!generatedImages || generatedImages.length === 0) {
        throw new Error("Imagen 4 did not return any images");
    }

    const imageBytes = generatedImages[0].image?.imageBytes;
    if (!imageBytes) {
        throw new Error("Imagen 4 returned empty image data");
    }

    // base64 → Uint8Array
    const binaryString = atob(imageBytes);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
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
    const diaryContent = await fetchDiary(env, yesterdayDate);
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

    // 4. Imagen 4 で画像生成
    const imageBytes = await generateImage(ai, imagePrompt);
    console.log(`Generated image: ${imageBytes.length} bytes`);

    // 5. R2 に保存
    await env.HERO_BUCKET.put(imageKey, imageBytes, {
        httpMetadata: {
            contentType: "image/png",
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

    // Imagen 4 で画像生成
    const imageBytes = await generateImage(ai, customPrompt);
    console.log(`Generated image: ${imageBytes.length} bytes`);

    // R2 に保存（上書き）
    await env.HERO_BUCKET.put(imageKey, imageBytes, {
        httpMetadata: {
            contentType: "image/png",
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
