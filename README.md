# Chronos Engine (`chronos-engine`)
>>
>> **Chronos: The Lore Keeper** is an event-sourced state engine and multi-speaker Discord voice capture pipeline built in TypeScript and Node.js. It captures per-user Discord voice streams, persists deterministic state transitions to an append-only event log with periodic snapshots, archives raw WAV audio tracks locally to `C:\Users\lever\chronos-engine\recordings`, and normalizes recordings into 16kHz audio and session manifests for downstream transcription.
>>
>> ---
>>
>> ## Core Architecture
>>
>> - **Deterministic Event-Sourced Core (`src/core/`):**
>>   - `ChronosEngine<TState, TEvent>` manages monotonic ticks, pure reducer state transitions, append-only JSONL event persistence, and configurable snapshot intervals for fast recovery and time-travel state replay.
>>   - Typed domain events (`HP_MODIFIED`, `STATUS_APPLIED`, `STATUS_REMOVED`, `FLAG_SET`, `TRANSCRIPT_RECORDED`, and `SESSION_RECORDING_ARCHIVED`).
>> - **Multi-Speaker Discord Voice Ingestion (`src/index.ts`):**
>>   - Uses `discord.js`, `@discordjs/voice`, `@snazzah/davey` (DAVE E2EE support), `prism-media`, and `opusscript` to subscribe to individual speaker Opus streams and decode them into PCM audio tracks.
>>   - Archives per-speaker WAV recordings (`voice_<guildId>_<userId>_<timestamp>_<index>.wav`) to `C:\Users\lever\chronos-engine\recordings` and dispatches `SESSION_RECORDING_ARCHIVED` into the engine on `!stop`.
>> - **16kHz Audio Normalization & Manifest Pipeline (`src/transcribe.ts`):**
>>   - Downshifts archived 48kHz stereo PCM WAV tracks into mono 16kHz WAV files (`*.16k.wav`) and emits structured session manifests (`*.manifest.json`) and transcript placeholders (`*.txt`).
>> - **Historical State Inspection (`src/inspect-tick.ts`):**
>>   - Replays the persisted event log to inspect engine state at any recorded tick (`--all` or a specific tick number).
>>
>> ---
>>
>> ## Project Structure
>>
>> ```text
>> chronos-engine/
>> ├── src/
>> │   ├── core/
>> │   │   ├── ChronosEngine.ts        # Event-sourced engine, snapshotting, and time-travel replay
>> │   │   ├── ChronosEngine.test.ts   # Node native test runner unit tests
>> │   │   └── types.ts                # Core ChronosEvent and Reducer interfaces
>> │   ├── index.ts                    # Discord gateway client, voice capture, and WAV archival
>> │   ├── transcribe.ts               # 48kHz -> 16kHz WAV downsampler and manifest generator
>> │   └── inspect-tick.ts             # CLI utility for inspecting historical engine ticks
>> ├── dist/                           # Compiled JavaScript output (generated via tsc)
>> ├── package.json
>> └── tsconfig.json
>>
>>
