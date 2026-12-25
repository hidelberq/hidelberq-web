// daily-track の「歌を録る」で使う AudioWorklet。
// マイクの音 (1 チャンネル目) を 4096 サンプルずつまとめて、AudioContext 上の位置 (currentFrame) と一緒にメインスレッドへ送る。
// 位置がわかるので、トラックを鳴らし始めた瞬間と歌をサンプル単位で揃えられる。

const CHUNK = 4096;

class VocalRecorderProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.recording = false;
		this.buffer = new Float32Array(CHUNK);
		this.length = 0;
		this.bufferStart = 0;
		this.port.onmessage = (event) => {
			if (event.data === "start") {
				this.recording = true;
				this.length = 0;
			} else if (event.data === "stop") {
				this.flush();
				this.recording = false;
				this.port.postMessage({ type: "stopped" });
			}
		};
	}

	flush() {
		if (this.length === 0) return;
		const samples = this.buffer.slice(0, this.length);
		this.port.postMessage({ type: "chunk", startFrame: this.bufferStart, samples }, [samples.buffer]);
		this.length = 0;
	}

	process(inputs, outputs) {
		if (!this.recording) return true;
		const input = inputs[0] && inputs[0][0];
		const blockSize = (outputs[0] && outputs[0][0] && outputs[0][0].length) || 128;
		// currentFrame はこのブロックの先頭のフレーム (AudioWorkletGlobalScope のグローバル)
		let frame = currentFrame;
		for (let i = 0; i < blockSize; i++) {
			if (this.length === 0) this.bufferStart = frame;
			// マイクの入力が無いブロック (無音) も 0 で埋めて、時間をずらさない
			this.buffer[this.length++] = input ? input[i] : 0;
			frame++;
			if (this.length === CHUNK) this.flush();
		}
		return true;
	}
}

registerProcessor("vocal-recorder", VocalRecorderProcessor);
