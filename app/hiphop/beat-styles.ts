/**
 * Hiphop トラックの曲調 (スタイル) の候補と、日記での指定 (#beat 行) の読み取り。
 *
 * - 曲調はいつも Hiphop の中から選ぶ。指定が無ければ候補からランダムに選ぶ
 * - 日記の行頭に `#beat` (または `#ビート`) と書くと、その行で曲調を指定できる
 *     #beat トラップ
 *     #beat lofi 75bpm ピアノ多めで
 *     #beat ジャズ タイトル:雨の帰り道
 * - `#beat` の行は日記本文から取り除き、画像や曲のプロンプトには混ぜない
 *
 * Worker (Cron) とデバッグページ (ブラウザ) の両方から使うので、外部依存を持たせない。
 */

export interface BeatPreset {
	/** 内部 ID (英小文字) */
	id: string;
	/** デバッグページなどに出す日本語名 */
	label: string;
	/** Suno に渡すジャンルの核 (英語、カンマ区切り)。先頭のタグでどの候補か判定する */
	genre: string;
	/** BPM の範囲 [最小, 最大] */
	bpm: [number, number];
	/** 曲の長さ (秒) の範囲。省略時は DEFAULT_DURATION_RANGE */
	duration?: [number, number];
	/** 楽器・音色の候補。毎回ここから 2 つ選ぶ */
	instruments: string[];
	/** 日記で指定するときの呼び名 (大文字小文字・空白・ハイフンは無視して部分一致) */
	aliases: string[];
}

// アーティスト名は Suno で弾かれることがあるので使わない
export const BEAT_PRESETS: BeatPreset[] = [
	{
		id: "boombap",
		label: "ブーンバップ",
		genre: "boom bap hip hop, dusty drums",
		bpm: [86, 94],
		instruments: ["vinyl crackle", "chopped jazz piano", "upright bass", "horn stabs", "scratching"],
		aliases: ["boombap", "ブーンバップ", "ブンバップ"],
	},
	{
		id: "lofi",
		label: "ローファイ",
		genre: "lo-fi hip hop, mellow",
		bpm: [70, 85],
		duration: [180, 240],
		instruments: ["dusty rhodes", "tape hiss", "soft kick", "nylon guitar", "warm pads"],
		aliases: ["lofi", "lowfi", "ローファイ", "チル", "chill"],
	},
	{
		id: "jazzrap",
		label: "ジャズ",
		genre: "jazz rap instrumental, jazzy hip hop",
		bpm: [84, 96],
		duration: [180, 240],
		instruments: ["muted trumpet", "upright bass", "brushed drums", "vibraphone", "saxophone licks"],
		aliases: ["jazz", "ジャズ"],
	},
	{
		id: "trap",
		label: "トラップ",
		genre: "trap, hard 808",
		bpm: [130, 150],
		duration: [150, 210],
		instruments: ["rolling hi-hats", "dark bells", "plucked synth", "orchestral hits", "deep sub bass"],
		aliases: ["trap", "トラップ"],
	},
	{
		id: "drill",
		label: "ドリル",
		genre: "uk drill, sliding 808",
		bpm: [138, 144],
		duration: [150, 210],
		instruments: ["dark piano", "eerie choir", "syncopated hi-hats", "staccato strings"],
		aliases: ["drill", "ドリル"],
	},
	{
		id: "gfunk",
		label: "G ファンク",
		genre: "west coast g-funk, laid-back groove",
		bpm: [90, 100],
		instruments: ["talkbox synth lead", "funky bassline", "whistle synth", "clap snare", "smooth keys"],
		aliases: ["gfunk", "g-funk", "gファンク", "ジーファンク", "westcoast", "ウエストコースト", "ウェッサイ"],
	},
	{
		id: "phonk",
		label: "フォンク",
		genre: "phonk, memphis style",
		bpm: [130, 145],
		duration: [150, 210],
		instruments: ["cowbell melody", "distorted 808", "lo-fi vocal chops", "drift synth"],
		aliases: ["phonk", "フォンク"],
	},
	{
		id: "cloudrap",
		label: "クラウドラップ",
		genre: "cloud rap, dreamy",
		bpm: [65, 75],
		duration: [180, 240],
		instruments: ["ethereal pads", "reverb guitar", "airy synth", "slow 808"],
		aliases: ["cloud", "クラウド"],
	},
	{
		id: "soulsample",
		label: "ソウルサンプル",
		genre: "soul sample hip hop, sped-up soul chops",
		bpm: [84, 94],
		instruments: ["pitched soul vocal chops", "warm organ", "live bass", "tambourine", "string swells"],
		aliases: ["soul", "ソウル"],
	},
	{
		id: "oldschool",
		label: "オールドスクール",
		genre: "old school 80s hip hop, electro",
		bpm: [98, 110],
		instruments: ["tr-808 drum machine", "scratching", "electro synth bass", "vocoder"],
		aliases: ["oldschool", "オールドスクール", "electro", "エレクトロ", "80s"],
	},
	{
		id: "citypop",
		label: "シティポップ",
		genre: "city pop sample hip hop, nostalgic",
		bpm: [88, 98],
		instruments: ["slap bass", "fm electric piano", "glossy synth brass", "chorus guitar"],
		aliases: ["citypop", "シティポップ"],
	},
	{
		id: "wafu",
		label: "和風",
		genre: "japanese traditional hip hop, wa-fu beat",
		bpm: [80, 92],
		instruments: ["koto", "shakuhachi", "shamisen", "taiko drums", "temple bell"],
		aliases: ["wafu", "和風", "japanese"],
	},
	{
		id: "cinematic",
		label: "シネマティック",
		genre: "cinematic orchestral hip hop, epic",
		bpm: [80, 92],
		duration: [180, 240],
		instruments: ["string section", "choir", "brass", "timpani", "piano ostinato"],
		aliases: ["cinematic", "orchestral", "シネマティック", "オーケストラ", "映画"],
	},
	{
		id: "abstract",
		label: "アブストラクト",
		genre: "abstract instrumental hip hop, off-grid swing drums",
		bpm: [84, 94],
		duration: [180, 240],
		instruments: ["detuned synths", "chopped samples", "warm sub bass", "glitchy percussion"],
		aliases: ["abstract", "アブストラクト", "beatmaker", "ビートメイク"],
	},
	{
		id: "crunk",
		label: "サウス",
		genre: "dirty south crunk, bouncy",
		bpm: [72, 80],
		instruments: ["synth stabs", "booming 808", "crowd chants", "snappy claps"],
		aliases: ["crunk", "クランク", "dirtysouth", "サウス"],
	},
	{
		id: "jerseyclub",
		label: "ジャージークラブ",
		genre: "jersey club hip hop, bouncy kicks",
		bpm: [138, 145],
		duration: [150, 210],
		instruments: ["bed squeak samples", "vocal chops", "bright synths", "triplet kicks"],
		aliases: ["jersey", "ジャージー"],
	},
	{
		id: "rage",
		label: "レイジ",
		genre: "rage beat, hyper",
		bpm: [150, 165],
		duration: [150, 210],
		instruments: ["supersaw synth lead", "distorted 808", "arpeggiated synths"],
		aliases: ["rage", "レイジ"],
	},
	{
		id: "emorap",
		label: "エモラップ",
		genre: "emo rap instrumental, melancholic",
		bpm: [130, 145],
		instruments: ["acoustic guitar loop", "soft 808", "piano", "atmospheric pads"],
		aliases: ["emo", "エモ"],
	},
	{
		id: "chiptune",
		label: "チップチューン",
		genre: "chiptune hip hop, 8-bit",
		bpm: [88, 100],
		instruments: ["8-bit square lead", "game console arpeggios", "punchy drums", "noise hats"],
		aliases: ["chiptune", "8bit", "チップチューン", "ファミコン"],
	},
	{
		id: "latin",
		label: "ラテン",
		genre: "latin hip hop, percussive",
		bpm: [90, 100],
		instruments: ["congas", "spanish guitar", "brass section", "timbales"],
		aliases: ["latin", "ラテン"],
	},
];

/**
 * 曲の長さ (秒) の既定の範囲。短すぎる曲にしないよう 150 秒 (2 分半) 以上にする。
 * 激しい曲調は短め、ゆったりした曲調は長めの範囲を BeatPreset.duration に持たせている
 */
export const DEFAULT_DURATION_RANGE: [number, number] = [150, 240];
/** 日記で長さを指定したときに受け付ける範囲 (Suno V6 系の上限は 360 秒) */
export const DIRECTIVE_DURATION_RANGE: [number, number] = [60, 360];

/** 「おまかせ」を表す言葉。これだけ書かれていたらランダムのまま */
const RANDOM_WORDS = ["random", "ランダム", "おまかせ", "お任せ"];

/** 日記の 1 行が曲の指定行か (行頭の `#beat` / `#ビート` だけ。`#beats` などは対象外) */
const DIRECTIVE_LINE = /^\s*#(?:beat|ビート)(?=$|[\s:：])[:：]?\s*(.*)$/i;
const TITLE_LABEL = /(?:タイトル|title)\s*[:：]\s*/i;
// タイトルを括る記号 (開き → 閉じ)
const TITLE_QUOTES: Record<string, string> = { "「": "」", "『": "』", '"': '"', "“": "”" };
// タイトルの終わりを示す区切り
const TITLE_SEPARATOR = /\s+[/／|｜]\s*|[/／|｜、，,]\s*/;

/**
 * 「タイトル:」から後ろを読み、タイトルと残り (曲調などの指定) に分ける。
 * - 「」『』"" で括ればその中だけ: タイトル:「chatting organ」 シニカル funk trap
 * - / | 、 , で区切ればその手前まで: タイトル: chatting organ / シニカル funk trap
 * - どちらも無ければ、ジャンル・雰囲気の言葉を曲調に回して残りをタイトルにする
 *   (タイトル: 熱海富士 dub trap reggae 静岡場所 → タイトル「熱海富士 静岡場所」)
 */
function splitTitle(afterLabel: string): { title: string; rest: string } {
	const text = afterLabel.trim();
	const close = TITLE_QUOTES[text[0] ?? ""];
	if (close) {
		const end = text.indexOf(close, 1);
		if (end > 0) {
			return { title: text.slice(1, end).trim(), rest: text.slice(end + 1).trim() };
		}
	}
	const sep = text.match(TITLE_SEPARATOR);
	if (sep && sep.index !== undefined && sep.index > 0) {
		return { title: text.slice(0, sep.index).trim(), rest: text.slice(sep.index + sep[0].length).trim() };
	}
	// 区切りが無ければ、ジャンル・雰囲気の言葉と BPM・長さは曲調の指定に回し、残りをタイトルにする
	return splitTitleWords(text);
}

/**
 * 曲調の指定として扱う言葉 (タイトルに混ざっていたら曲調側に回す)。
 * 曲調の候補の呼び名に加え、Hiphop と混ぜやすいジャンル・雰囲気の言葉。楽器名はタイトルに使われやすいので入れない
 */
const STYLE_WORDS = [
	"hiphop", "hip-hop", "ヒップホップ", "rap", "ラップ",
	"dub", "ダブ", "reggae", "レゲエ", "dancehall", "ダンスホール",
	"funk", "ファンク", "soul", "r&b", "rnb", "gospel", "ゴスペル", "blues", "ブルース",
	"house", "ハウス", "techno", "テクノ", "edm", "dubstep", "grime", "garage", "dnb", "jungle", "breakbeat",
	"disco", "ディスコ", "pop", "ポップ", "rock", "ロック", "punk", "パンク", "metal", "メタル",
	"ambient", "アンビエント", "afrobeat", "afrobeats", "amapiano", "bossa", "bossanova", "ボサノバ", "samba",
	"cynical", "シニカル", "dark", "ダーク", "mellow", "メロウ", "chill", "チル", "groovy", "グルーヴィー",
	"bouncy", "aggressive", "dreamy", "nostalgic", "エモい",
];

function isStyleWord(word: string): boolean {
	const w = normalize(word);
	if (!w) return false;
	if (BPM_PATTERN.test(word) || DURATION_PATTERNS.some(({ pattern }) => pattern.test(word))) return true;
	if (STYLE_WORDS.some((sw) => normalize(sw) === w)) return true;
	return BEAT_PRESETS.some((p) => p.aliases.some((a) => normalize(a) === w));
}

/**
 * 区切りの無いタイトル部分を、空白で区切った言葉ごとにタイトルと曲調に分ける。
 * 例: 「熱海富士 dub trap reggae 静岡場所」→ タイトル「熱海富士 静岡場所」、曲調「dub trap reggae」
 * 2 語の呼び名 (boom bap など) もまとめて曲調に回す
 */
function splitTitleWords(text: string): { title: string; rest: string } {
	const words = text.split(/\s+/).filter(Boolean);
	const titleWords: string[] = [];
	const styleWords: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const pair = i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : null;
		if (pair && isStyleWord(pair)) {
			styleWords.push(pair);
			i++;
		} else if (isStyleWord(words[i])) {
			styleWords.push(words[i]);
		} else {
			titleWords.push(words[i]);
		}
	}
	return { title: titleWords.join(" "), rest: styleWords.join(" ") };
}
const BPM_PATTERN = /(\d{2,3})\s*bpm/i;
// 長さ: 「3分」「2分30秒」「200秒」「3:30」
const DURATION_PATTERNS: Array<{ pattern: RegExp; toSeconds: (m: RegExpMatchArray) => number }> = [
	{ pattern: /(\d{1,2})\s*分\s*(?:(\d{1,2})\s*秒)?/, toSeconds: (m) => Number(m[1]) * 60 + Number(m[2] ?? 0) },
	{ pattern: /(\d{2,3})\s*秒/, toSeconds: (m) => Number(m[1]) },
	{ pattern: /(?<![\d:])(\d):([0-5]\d)(?![\d:])/, toSeconds: (m) => Number(m[1]) * 60 + Number(m[2]) },
];

export interface BeatDirective {
	/** 指定行の中身をつなげたもの (#beat は除く) */
	raw: string;
	/** 呼び名から決まった曲調 */
	presetId: string | null;
	/** 指定された BPM */
	bpm: number | null;
	/** 指定された曲の長さ (秒) */
	durationSeconds: number | null;
	/** 指定されたタイトル */
	title: string | null;
	/** 曲調・BPM・タイトル以外の自由な指定 (例: 「ピアノ多めで」) */
	hint: string | null;
}

function normalize(text: string): string {
	return text.toLowerCase().replace(/[\s\-_・.]+/g, "");
}

/**
 * テキストに含まれる呼び名から曲調を探す。
 * 複数当たったら先に書かれたものを、同じ位置なら長い呼び名を優先する
 */
export function findPresetByAlias(text: string): BeatPreset | null {
	const normalized = normalize(text);
	let best: { preset: BeatPreset; index: number; length: number } | null = null;
	for (const preset of BEAT_PRESETS) {
		for (const alias of preset.aliases) {
			const a = normalize(alias);
			if (!a) continue;
			const index = normalized.indexOf(a);
			if (index < 0) continue;
			if (!best || index < best.index || (index === best.index && a.length > best.length)) {
				best = { preset, index, length: a.length };
			}
		}
	}
	return best?.preset ?? null;
}

export function getPreset(id: string | null | undefined): BeatPreset | null {
	if (!id) return null;
	return BEAT_PRESETS.find((p) => p.id === id) ?? null;
}

/** 保存済みのスタイル文字列から、どの曲調で作ったかを推定する (前日と同じ曲調を避けるため) */
export function findPresetByStyle(style: string | null | undefined): BeatPreset | null {
	if (!style) return null;
	const head = style.toLowerCase();
	return BEAT_PRESETS.find((p) => head.startsWith(p.genre.split(",")[0].trim().toLowerCase())) ?? null;
}

/** 指定行の中身 (#beat の後ろ) を読み取る */
export function parseDirectiveText(raw: string): BeatDirective {
	let rest = raw.trim();

	let title: string | null = null;
	const titleMatch = rest.match(TITLE_LABEL);
	if (titleMatch && titleMatch.index !== undefined) {
		const before = rest.slice(0, titleMatch.index);
		const split = splitTitle(rest.slice(titleMatch.index + titleMatch[0].length));
		title = split.title || null;
		rest = `${before} ${split.rest}`.trim();
	}

	let bpm: number | null = null;
	const bpmMatch = rest.match(BPM_PATTERN);
	if (bpmMatch) {
		const n = Number(bpmMatch[1]);
		if (n >= 60 && n <= 180) bpm = n;
		rest = rest.replace(bpmMatch[0], " ").trim();
	}

	let durationSeconds: number | null = null;
	for (const { pattern, toSeconds } of DURATION_PATTERNS) {
		const m = rest.match(pattern);
		if (!m) continue;
		const seconds = toSeconds(m);
		const [min, max] = DIRECTIVE_DURATION_RANGE;
		if (seconds >= min && seconds <= max) durationSeconds = seconds;
		rest = rest.replace(m[0], " ").trim();
		break;
	}

	const isRandom = RANDOM_WORDS.some((w) => normalize(rest) === normalize(w));
	const preset = isRandom ? null : findPresetByAlias(rest);
	const hint = isRandom ? "" : rest.replace(/\s+/g, " ").trim();

	return {
		raw: raw.trim(),
		presetId: preset?.id ?? null,
		bpm,
		durationSeconds,
		title,
		hint: hint || null,
	};
}

/**
 * 日記テキストから `#beat` 行を取り出し、指定と残りの本文に分ける。
 * 指定行が無ければ directive は null。
 */
export function splitBeatDirectives(diary: string): { diary: string; directive: BeatDirective | null } {
	const kept: string[] = [];
	const found: string[] = [];
	for (const line of diary.split("\n")) {
		const m = line.match(DIRECTIVE_LINE);
		if (m) {
			found.push(m[1].trim());
		} else {
			kept.push(line);
		}
	}
	const rest = kept.join("\n").trim();
	if (found.length === 0) return { diary: rest, directive: null };

	// 複数行あれば順につなげて読む (タイトルは最初に書かれたもの)
	const parsed = found.map(parseDirectiveText);
	const merged: BeatDirective = {
		raw: found.filter(Boolean).join(" / "),
		presetId: parsed.find((p) => p.presetId)?.presetId ?? null,
		bpm: parsed.find((p) => p.bpm)?.bpm ?? null,
		durationSeconds: parsed.find((p) => p.durationSeconds)?.durationSeconds ?? null,
		title: parsed.find((p) => p.title)?.title ?? null,
		hint: parsed.map((p) => p.hint).filter(Boolean).join(" / ") || null,
	};
	return { diary: rest, directive: merged };
}

function pickRandom<T>(items: T[], rng: () => number): T {
	return items[Math.floor(rng() * items.length) % items.length];
}

function pickSome<T>(items: T[], count: number, rng: () => number): T[] {
	const pool = [...items];
	const picked: T[] = [];
	while (picked.length < count && pool.length > 0) {
		const i = Math.floor(rng() * pool.length) % pool.length;
		picked.push(pool.splice(i, 1)[0]);
	}
	return picked;
}

/** 範囲内の長さを 10 秒刻みでランダムに選ぶ */
export function randomDuration(range: [number, number], rng: () => number = Math.random): number {
	const [min, max] = range;
	const steps = Math.floor((max - min) / 10);
	return min + (Math.floor(rng() * (steps + 1)) % (steps + 1)) * 10;
}

export interface BeatSelection {
	preset: BeatPreset;
	bpm: number;
	instruments: string[];
	/** 日記の指定で曲調が決まったか (false ならランダム) */
	presetFromDirective: boolean;
	/** 曲の長さ (秒) */
	durationSeconds: number;
}

/**
 * 曲調・BPM・楽器を決める。指定があればそれを使い、無ければランダム。
 * excludePresetId を渡すと、ランダムのときにその曲調を避ける (前日と同じにしない)。
 */
export function selectBeat(
	directive: BeatDirective | null,
	options: { rng?: () => number; excludePresetId?: string | null } = {},
): BeatSelection {
	const rng = options.rng ?? Math.random;
	const specified = getPreset(directive?.presetId);
	const candidates = BEAT_PRESETS.filter((p) => p.id !== options.excludePresetId);
	const preset = specified ?? pickRandom(candidates.length > 0 ? candidates : BEAT_PRESETS, rng);
	const [min, max] = preset.bpm;
	const bpm = directive?.bpm ?? min + Math.floor(rng() * (max - min + 1));
	const durationSeconds = directive?.durationSeconds ?? randomDuration(preset.duration ?? DEFAULT_DURATION_RANGE, rng);
	return {
		preset,
		bpm,
		durationSeconds,
		instruments: pickSome(preset.instruments, 2, rng),
		presetFromDirective: specified !== null,
	};
}

/**
 * カンマ区切りのタグを重複なくつなげ、上限文字数に収める (前にあるものほど優先)。
 * Suno の style は V6 系で 1000 文字まで受け付けるが、要素が多すぎると曲がぼやけるので既定は 200 文字に抑える。
 */
export function composeStyle(parts: Array<string | null | undefined>, maxLength = 200): string {
	const seen = new Set<string>();
	const tags: string[] = [];
	let length = 0;
	for (const part of parts) {
		if (!part) continue;
		for (const tag of part.split(",")) {
			const t = tag.trim();
			const key = t.toLowerCase();
			if (!t || seen.has(key)) continue;
			const added = (tags.length > 0 ? 2 : 0) + t.length;
			if (length + added > maxLength) continue;
			seen.add(key);
			tags.push(t);
			length += added;
		}
	}
	return tags.join(", ");
}

/** デバッグページの説明用: 指定の書き方の例 */
export const DIRECTIVE_EXAMPLES = [
	"#beat トラップ",
	"#beat lofi 75bpm",
	"#beat ジャズ ピアノ多めで夜っぽく",
	"#beat 和風 タイトル:雨の帰り道",
	"#beat タイトル:「chatting organ」 シニカル funk trap",
	"#beat シネマティック 4分",
	"#beat おまかせ タイトル:冬至",
];
