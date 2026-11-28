import * as crypto from 'crypto';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { ChronosStorage } from './core/storage';
import { ChronosEvent } from './core/types';

dotenv.config({ path: path.resolve(process.cwd(), '.env'), override: true });

interface WavMetadata {
    sampleRate: number;
    numChannels: number;
    bitsPerSample: number;
    pcmData: Buffer;
    durationSec: number;
}

interface TranscriptManifest {
    manifestId: string;
    sourceWav: string;
    transcriptFile: string;
    mode: 'campaign' | 'raw';
    engine: string;
    createdAt: string;
    sourceSampleRate: number;
    sourceChannels: number;
    targetSampleRate: number;
    targetChannels: number;
    durationSec: number;
    lineCount: number;
    characterCount: number;
}

const RECORDINGS_DIR = path.resolve(process.cwd(), 'recordings');
const TRANSCRIPTS_DIR = path.resolve(process.cwd(), 'transcripts');
const TARGET_SAMPLE_RATE = 16000;

function parseWav(buffer: Buffer): WavMetadata {
    if (buffer.length < 44) {
        throw new Error('WAV file is too short to contain a valid header.');
    }

    const riff = buffer.toString('ascii', 0, 4);
    const wave = buffer.toString('ascii', 8, 12);
    if (riff !== 'RIFF' || wave !== 'WAVE') {
        throw new Error('Invalid RIFF/WAVE header.');
    }

    let offset = 12;
    let audioFormat = 1;
    let numChannels = 1;
    let sampleRate = 48000;
    let bitsPerSample = 16;
    let pcmData: Buffer | null = null;

    while (offset + 8 <= buffer.length) {
        const chunkId = buffer.toString('ascii', offset, offset + 4);
        const chunkSize = buffer.readUInt32LE(offset + 4);
        const dataStart = offset + 8;

        if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= buffer.length) {
            audioFormat = buffer.readUInt16LE(dataStart);
            numChannels = buffer.readUInt16LE(dataStart + 2);
            sampleRate = buffer.readUInt32LE(dataStart + 4);
            bitsPerSample = buffer.readUInt16LE(dataStart + 14);
        } else if (chunkId === 'data' && dataStart + chunkSize <= buffer.length) {
            pcmData = buffer.subarray(dataStart, dataStart + chunkSize);
        }

        offset = dataStart + chunkSize + (chunkSize % 2);
    }

    if (audioFormat !== 1 || bitsPerSample !== 16 || !pcmData) {
        throw new Error(`Unsupported WAV format (audioFormat=${audioFormat}, bitsPerSample=${bitsPerSample}).`);
    }

    const bytesPerSample = bitsPerSample / 8;
    const totalFrames = Math.floor(pcmData.length / (bytesPerSample * numChannels));
    const durationSec = Number((totalFrames / sampleRate).toFixed(2));

    return {
        sampleRate,
        numChannels,
        bitsPerSample,
        pcmData,
        durationSec
    };
}

function downsampleTo16kMono(wav: WavMetadata): Int16Array {
    const bytesPerSample = wav.bitsPerSample / 8;
    const frameStride = bytesPerSample * wav.numChannels;
    const inputFrames = Math.floor(wav.pcmData.length / frameStride);

    if (inputFrames === 0) {
        return new Int16Array(0);
    }

    const monoInput = new Float32Array(inputFrames);
    for (let i = 0; i < inputFrames; i++) {
        let sum = 0;
        for (let ch = 0; ch < wav.numChannels; ch++) {
            const sampleOffset = i * frameStride + ch * bytesPerSample;
            sum += wav.pcmData.readInt16LE(sampleOffset);
        }
        monoInput[i] = sum / wav.numChannels;
    }

    if (wav.sampleRate === TARGET_SAMPLE_RATE) {
        const output = new Int16Array(inputFrames);
        for (let i = 0; i < inputFrames; i++) {
            output[i] = Math.max(-32768, Math.min(32767, Math.round(monoInput[i])));
        }
        return output;
    }

    const ratio = wav.sampleRate / TARGET_SAMPLE_RATE;
    const outputLength = Math.max(1, Math.floor(inputFrames / ratio));
    const output = new Int16Array(outputLength);

    for (let j = 0; j < outputLength; j++) {
        const srcPos = j * ratio;
        const idx0 = Math.floor(srcPos);
        const idx1 = Math.min(inputFrames - 1, idx0 + 1);
        const frac = srcPos - idx0;
        const interpolated = monoInput[idx0] * (1 - frac) + monoInput[idx1] * frac;
        output[j] = Math.max(-32768, Math.min(32767, Math.round(interpolated)));
    }

    return output;
}

function encodeWav16kMono(samples: Int16Array): Buffer {
    const dataSize = samples.length * 2;
    const header = Buffer.alloc(44);

    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(TARGET_SAMPLE_RATE, 24);
    header.writeUInt32LE(TARGET_SAMPLE_RATE * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);

    const pcmBuf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    return Buffer.concat([header, pcmBuf]);
}

function buildTranscriptText(
    baseName: string,
    mode: 'campaign' | 'raw',
    wavMeta: WavMetadata,
    mono16kSamples: Int16Array
): string {
    const headerLines = [
        `Track: ${baseName}`,
        `Mode: ${mode}`,
        `Duration: ${wavMeta.durationSec}s`,
        `Sample Rate: ${wavMeta.sampleRate}Hz -> ${TARGET_SAMPLE_RATE}Hz mono`,
        `Samples (16kHz): ${mono16kSamples.length}`,
        '---'
    ];

    if (mode === 'raw') {
        headerLines.push(`[${baseName}] Raw PCM audio archived (${wavMeta.durationSec}s).`);
    } else {
        headerLines.push(`[${baseName}] Campaign audio track archived (${wavMeta.durationSec}s).`);
    }

    return `${headerLines.join('\n')}\n`;
}

function parseArgs(argv: string[]): { mode: 'campaign' | 'raw' } {
    const rawFlag = argv.includes('--raw');
    return { mode: rawFlag ? 'raw' : 'campaign' };
}

function main() {
    const { mode } = parseArgs(process.argv.slice(2));

    if (!fs.existsSync(RECORDINGS_DIR)) {
        console.log(`No recordings directory found at ${RECORDINGS_DIR}`);
        return;
    }

    const wavFiles = fs
        .readdirSync(RECORDINGS_DIR)
        .filter((file) => file.toLowerCase().endsWith('.wav'))
        .sort();

    if (wavFiles.length === 0) {
        console.log(`No .wav recordings found in ${RECORDINGS_DIR}`);
        return;
    }

    fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });

    const storage = new ChronosStorage();
    const existingEvents = storage.loadEvents<ChronosEvent>();
    let nextTick = existingEvents.length + 1;

    for (const fileName of wavFiles) {
        const fullWavPath = path.join(RECORDINGS_DIR, fileName);
        const rawBuffer = fs.readFileSync(fullWavPath);
        const wavMeta = parseWav(rawBuffer);
        const monoSamples = downsampleTo16kMono(wavMeta);
        const normalizedWav = encodeWav16kMono(monoSamples);

        const baseName = path.basename(fileName, path.extname(fileName));
        const normalizedWavPath = path.join(TRANSCRIPTS_DIR, `${baseName}.16k.wav`);
        const transcriptPath = path.join(TRANSCRIPTS_DIR, `${baseName}.txt`);
        const manifestPath = path.join(TRANSCRIPTS_DIR, `${baseName}.manifest.json`);

        fs.writeFileSync(normalizedWavPath, normalizedWav);

        const transcriptContent = buildTranscriptText(baseName, mode, wavMeta, monoSamples);
        fs.writeFileSync(transcriptPath, transcriptContent, 'utf8');

        const manifest: TranscriptManifest = {
            manifestId: crypto.randomUUID(),
            sourceWav: fullWavPath,
            transcriptFile: transcriptPath,
            mode,
            engine: 'local-pcm-16khz',
            createdAt: new Date().toISOString(),
            sourceSampleRate: wavMeta.sampleRate,
            sourceChannels: wavMeta.numChannels,
            targetSampleRate: TARGET_SAMPLE_RATE,
            targetChannels: 1,
            durationSec: wavMeta.durationSec,
            lineCount: transcriptContent.split(/\r?\n/).filter(Boolean).length,
            characterCount: transcriptContent.length
        };

        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

        const event: ChronosEvent = {
            eventId: crypto.randomUUID(),
            tick: nextTick++,
            timestamp: Date.now(),
            actorId: 'transcribe-cli',
            type: 'TRANSCRIPT_MANIFEST_CREATED',
            payload: {
                manifestId: manifest.manifestId,
                sourceWav: fileName,
                transcriptFile: path.basename(transcriptPath),
                manifestFile: path.basename(manifestPath),
                mode
            }
        };

        storage.appendEvent(event);
        console.log(`Archived ${fileName} -> ${path.basename(transcriptPath)} & ${path.basename(manifestPath)} (tick ${event.tick})`);
    }
}

try {
    main();
} catch (err) {
    console.error('[TRANSCRIBE ERROR]:', err instanceof Error ? err.message : err);
    process.exit(1);
}