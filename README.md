# chronos-engine

**Event-Sourced Multi-Speaker Discord Voice Capture & Campaign Signal Archiver**

`chronos-engine` is a TypeScript and Node.js system designed to capture multi-speaker tabletop RPG sessions over Discord, filter out above-table chatter so only canonical campaign events remain, and manage session state through an append-only event-sourced engine with deterministic tick replay.

Built by **Levern Butler III** as a Computer Science capstone project at **Southern New Hampshire University (SNHU)**.

---

## Architecture Overview

Rather than treating session logging as a single fragile API call, `chronos-engine` decouples live audio capture, state persistence, and signal filtering into four independent layers:

```text
Discord Voice Channel
        │
        ▼  (Per-speaker Opus streams + DAVE E2EE decryption)
  src/index.ts ──────────► recordings/*.wav
                                  │
                                  ▼  (16kHz mono downsampling + Gemini signal filtering)
                           src/transcribe.ts ──► transcripts/*.txt + *.json
                                  │
                                  ▼  (Append-only ChronosEvent dispatch)
                     src/core/ChronosEngine.ts ◄──► Disk Event Log & Snapshots
                                  │
                                  ▼  (Deterministic replay & jumpToTick)
                        src/inspect-tick.ts
