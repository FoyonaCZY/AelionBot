import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioSample,
  BufferTarget,
  CustomAudioDecoder,
  EncodedAudioPacketSource,
  EncodedPacket,
  Mp4OutputFormat,
  Output,
  registerDecoder,
} from 'mediabunny';
import {
  createAudioPcmDecodeSessionFromReader,
  decodeAudioPcmRangeFromReader,
  MemoryRangeReader,
} from '@aelionsdk/media';

const SAMPLE_RATE = 48_000;
const PACKET_FRAMES = 1_024;
const PACKETS = 240; // ~5.1 s
const LEVEL = 0.5;

/**
 * Stands in for AAC or MP3: like the real codecs it builds each frame from the one before it, so a decoder that
 * starts on a frame without having decoded its predecessor puts out silence for that frame.
 */
class OverlappingAudioDecoder extends CustomAudioDecoder {
  #previous: number | undefined;

  static override supports(codec: string): boolean {
    return codec === 'aac';
  }

  init(): void {}

  decode(packet: EncodedPacket): void {
    const index = new DataView(packet.data.buffer, packet.data.byteOffset, packet.data.byteLength).getUint32(0);
    const intact = index === 0 || this.#previous === index - 1;
    this.#previous = index;
    this.onSample(
      new AudioSample({
        data: new Float32Array(PACKET_FRAMES).fill(intact ? LEVEL : 0),
        format: 'f32',
        numberOfChannels: 1,
        sampleRate: SAMPLE_RATE,
        timestamp: packet.timestamp,
      }),
    );
  }

  flush(): void {}
  close(): void {}
}

registerDecoder(OverlappingAudioDecoder);

async function overlappingAudioFile(): Promise<Uint8Array> {
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const source = new EncodedAudioPacketSource('aac');
  output.addAudioTrack(source);
  await output.start();
  for (let index = 0; index < PACKETS; index += 1) {
    const data = new Uint8Array(8);
    new DataView(data.buffer).setUint32(0, index);
    const packet = new EncodedPacket(data, 'key', (index * PACKET_FRAMES) / SAMPLE_RATE, PACKET_FRAMES / SAMPLE_RATE);
    await source.add(
      packet,
      index === 0
        ? {
            decoderConfig: {
              codec: 'mp4a.40.2',
              sampleRate: SAMPLE_RATE,
              numberOfChannels: 1,
              // AudioSpecificConfig: AAC-LC, 48 kHz, mono.
              description: new Uint8Array([0x11, 0x88]),
            },
          }
        : undefined,
    );
  }
  await output.finalize();
  return new Uint8Array(target.buffer!);
}

function silentFrames(pcm: Float32Array): number[] {
  const silent: number[] = [];
  for (let frame = 0; frame < pcm.length; frame += 1) if (pcm[frame] !== LEVEL) silent.push(frame);
  return silent;
}

test('audio decoded from the middle of a stream is whole from its first sample', async () => {
  const bytes = await overlappingAudioFile();
  // Starts part way into a frame, as playback's decode windows and export's audio blocks do.
  const startUs = 2_150_000;
  const durationUs = 500_000;

  const block = await decodeAudioPcmRangeFromReader(new MemoryRangeReader('a', bytes), startUs, durationUs);
  assert.equal(block.frameCount, 24_000);
  assert.deepEqual(silentFrames(block.interleaved).slice(0, 5), []);

  const session = createAudioPcmDecodeSessionFromReader(new MemoryRangeReader('b', bytes));
  try {
    for (const windowStartUs of [startUs, 3_017_000, 4_001_234]) {
      const window = await session.pcmRange(windowStartUs, durationUs);
      assert.deepEqual(silentFrames(window.interleaved).slice(0, 5), [], `window at ${windowStartUs} µs`);
    }
  } finally {
    session.dispose();
  }
});
