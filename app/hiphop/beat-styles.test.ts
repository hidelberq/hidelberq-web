import { describe, expect, it } from "bun:test";
import {
	BEAT_PRESETS,
	DIRECTIVE_EXAMPLES,
	DEFAULT_DURATION_RANGE,
	composeStyle,
	randomDuration,
	findPresetByAlias,
	findPresetByStyle,
	parseDirectiveText,
	selectBeat,
	splitBeatDirectives,
} from "./beat-styles";

/** 決まった値を順に返す乱数 (テスト用) */
function fixedRng(...values: number[]) {
	let i = 0;
	return () => values[i++ % values.length];
}

describe("splitBeatDirectives", () => {
	it("#beat 行を本文から取り除き、指定として読む", () => {
		const diary = ["朝から雨だった", "  #beat トラップ 140bpm", "夜はカレー"].join("\n");
		const { diary: rest, directive } = splitBeatDirectives(diary);
		expect(rest).toBe("朝から雨だった\n夜はカレー");
		expect(directive?.presetId).toBe("trap");
		expect(directive?.bpm).toBe(140);
	});

	it("指定行が無ければ directive は null で、本文はそのまま", () => {
		const { diary, directive } = splitBeatDirectives("今日は #hiphop を聴いた\n#beats という単語");
		expect(directive).toBeNull();
		expect(diary).toBe("今日は #hiphop を聴いた\n#beats という単語");
	});

	it("行の途中の #beat は指定にしない (誤爆防止)", () => {
		const { directive } = splitBeatDirectives("友だちと #beat の話をした");
		expect(directive).toBeNull();
	});

	it("#ビート とコロン区切りも受け付ける", () => {
		const { directive } = splitBeatDirectives("#ビート: ローファイ");
		expect(directive?.presetId).toBe("lofi");
	});

	it("タイトルとヒントを取り出す", () => {
		const { directive } = splitBeatDirectives("#beat ジャズ ピアノ多めで タイトル:雨の帰り道");
		expect(directive?.presetId).toBe("jazzrap");
		expect(directive?.title).toBe("雨の帰り道");
		expect(directive?.hint).toBe("ジャズ ピアノ多めで");
	});

	it("複数行はまとめて読む", () => {
		const { directive } = splitBeatDirectives("#beat 和風\n日記\n#beat title: 冬至");
		expect(directive?.presetId).toBe("wafu");
		expect(directive?.title).toBe("冬至");
	});

	it("#beat だけの日は本文が空になる", () => {
		const { diary, directive } = splitBeatDirectives("#beat トラップ");
		expect(diary).toBe("");
		expect(directive?.presetId).toBe("trap");
	});
});

describe("parseDirectiveText", () => {
	it("おまかせはランダムのまま", () => {
		const d = parseDirectiveText("おまかせ");
		expect(d.presetId).toBeNull();
		expect(d.hint).toBeNull();
	});

	it("範囲外の BPM は使わない", () => {
		expect(parseDirectiveText("trap 300bpm").bpm).toBeNull();
	});

	it("呼び名の表記ゆれを吸収する", () => {
		expect(parseDirectiveText("Lo-Fi").presetId).toBe("lofi");
		expect(parseDirectiveText("boom bap").presetId).toBe("boombap");
		expect(parseDirectiveText("G-Funk").presetId).toBe("gfunk");
	});

	it("先に書かれた呼び名を優先する", () => {
		expect(parseDirectiveText("trap jazzy").presetId).toBe("trap");
		expect(parseDirectiveText("jazz trap").presetId).toBe("jazzrap");
	});

	it("書き方の例はどれも読める", () => {
		for (const example of DIRECTIVE_EXAMPLES) {
			expect(splitBeatDirectives(example).directive).not.toBeNull();
		}
	});
});

describe("findPresetByAlias", () => {
	it("平和 のような言葉で和風にならない", () => {
		expect(findPresetByAlias("平和な感じ")).toBeNull();
	});
});

describe("selectBeat", () => {
	it("指定が無ければランダムで、BPM は範囲内", () => {
		for (let i = 0; i < 50; i++) {
			const s = selectBeat(null);
			expect(s.presetFromDirective).toBe(false);
			expect(s.bpm).toBeGreaterThanOrEqual(s.preset.bpm[0]);
			expect(s.bpm).toBeLessThanOrEqual(s.preset.bpm[1]);
			expect(s.instruments.length).toBe(2);
		}
	});

	it("指定があればその曲調と BPM を使う", () => {
		const s = selectBeat(parseDirectiveText("drill 142bpm"));
		expect(s.preset.id).toBe("drill");
		expect(s.bpm).toBe(142);
		expect(s.presetFromDirective).toBe(true);
	});

	it("ランダムのときは前日の曲調を避ける", () => {
		const first = BEAT_PRESETS[0].id;
		for (let i = 0; i < 50; i++) {
			expect(selectBeat(null, { excludePresetId: first }).preset.id).not.toBe(first);
		}
	});

	it("乱数を固定すると同じ結果になる", () => {
		const a = selectBeat(null, { rng: fixedRng(0.1, 0.5, 0.9) });
		const b = selectBeat(null, { rng: fixedRng(0.1, 0.5, 0.9) });
		expect(a).toEqual(b);
	});
});

describe("findPresetByStyle", () => {
	it("保存済みスタイルの先頭から曲調を当てる", () => {
		for (const preset of BEAT_PRESETS) {
			const style = composeStyle([preset.genre, "90bpm", "nostalgic"]);
			expect(findPresetByStyle(style)?.id).toBe(preset.id);
		}
		expect(findPresetByStyle("lo-fi hip-hop, chill trap")).toBeNull();
	});
});

describe("composeStyle", () => {
	it("重複を除いてつなげる", () => {
		expect(composeStyle(["trap, hard 808", "Trap, dark", null, ""])).toBe("trap, hard 808, dark");
	});

	it("200 文字を超えない", () => {
		const long = Array.from({ length: 60 }, (_, i) => `tag${i}`).join(", ");
		const style = composeStyle(["boom bap hip hop", long]);
		expect(style.length).toBeLessThanOrEqual(200);
		expect(style.startsWith("boom bap hip hop")).toBe(true);
	});
});

describe("曲の長さ", () => {
	it("日記で長さを指定できる", () => {
		expect(parseDirectiveText("トラップ 3分").durationSeconds).toBe(180);
		expect(parseDirectiveText("lofi 2分30秒").durationSeconds).toBe(150);
		expect(parseDirectiveText("jazz 200秒").durationSeconds).toBe(200);
		expect(parseDirectiveText("jazz 3:30").durationSeconds).toBe(210);
	});

	it("長さの指定はヒントに残さない", () => {
		const d = parseDirectiveText("シネマティック 4分");
		expect(d.presetId).toBe("cinematic");
		expect(d.hint).toBe("シネマティック");
	});

	it("範囲外の長さは使わない", () => {
		expect(parseDirectiveText("trap 10分").durationSeconds).toBeNull();
		expect(parseDirectiveText("trap 30秒").durationSeconds).toBeNull();
	});

	it("指定が無ければ 150 秒以上で、曲調ごとの範囲に収まる", () => {
		for (let i = 0; i < 200; i++) {
			const s = selectBeat(null);
			const [min, max] = s.preset.duration ?? DEFAULT_DURATION_RANGE;
			expect(s.durationSeconds).toBeGreaterThanOrEqual(Math.max(min, 150));
			expect(s.durationSeconds).toBeLessThanOrEqual(max);
			expect(s.durationSeconds % 10).toBe(0);
		}
	});

	it("指定があればその長さを使う", () => {
		expect(selectBeat(parseDirectiveText("drill 2分40秒")).durationSeconds).toBe(160);
	});

	it("randomDuration は両端も出る", () => {
		expect(randomDuration([150, 240], () => 0)).toBe(150);
		expect(randomDuration([150, 240], () => 0.9999)).toBe(240);
	});
});

describe("タイトルの区切り", () => {
	it("#beet は指定として読まない (#beat だけ)", () => {
		expect(splitBeatDirectives("#beet トラップ").directive).toBeNull();
	});

	it("括弧で括ったタイトルの後ろは曲調の指定として読む", () => {
		const d = parseDirectiveText("タイトル:「chatting organ」 シニカル funk trap");
		expect(d.title).toBe("chatting organ");
		expect(d.presetId).toBe("trap");
		expect(d.hint).toBe("シニカル funk trap");
	});

	it("/ や 、 で区切ったタイトルも読める", () => {
		const a = parseDirectiveText("タイトル: chatting organ / シニカル funk trap");
		expect(a.title).toBe("chatting organ");
		expect(a.hint).toBe("シニカル funk trap");
		const b = parseDirectiveText("タイトル: 熱海富士、dub trap reggae");
		expect(b.title).toBe("熱海富士");
		expect(b.presetId).toBe("trap");
	});

	it("曲調を「タイトル:」より前に書いてもよい", () => {
		const d = parseDirectiveText("シニカル funk trap タイトル: chatting organ");
		expect(d.title).toBe("chatting organ");
		expect(d.presetId).toBe("trap");
	});

	it("区切りが無ければ、ジャンル・雰囲気の言葉を曲調に回して残りをタイトルにする", () => {
		const a = parseDirectiveText("タイトル: 熱海富士 dub   trap reggae 静岡場所");
		expect(a.title).toBe("熱海富士 静岡場所");
		expect(a.hint).toBe("dub trap reggae");
		expect(a.presetId).toBe("trap");

		const b = parseDirectiveText("タイトル: chatting organ シニカル funk trap");
		expect(b.title).toBe("chatting organ");
		expect(b.hint).toBe("シニカル funk trap");
	});

	it("2 語の呼び名や BPM・長さもタイトルから外す", () => {
		const d = parseDirectiveText("タイトル: 冬の朝 boom bap 90bpm 3分");
		expect(d.title).toBe("冬の朝");
		expect(d.presetId).toBe("boombap");
		expect(d.bpm).toBe(90);
		expect(d.durationSeconds).toBe(180);
	});

	it("全部が曲調の言葉ならタイトルは自動", () => {
		const d = parseDirectiveText("タイトル: dub trap");
		expect(d.title).toBeNull();
		expect(d.presetId).toBe("trap");
	});
});
