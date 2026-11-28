import * as dotenv from 'dotenv';
import * as path from 'path';
import { ChronosEngine } from './core/ChronosEngine';
import { ChronosStorage } from './core/storage';
import { ChronosEvent, Reducer } from './core/types';

dotenv.config({ path: path.resolve(process.cwd(), '.env'), override: true });

interface InspectorState {
    sessionsLogged: number;
    transcriptsCreated: number;
    lastEventType: string | null;
    lastActorId: string | null;
    eventsByType: Record<string, number>;
    recentPayloads: Array<{
        tick: number;
        type: string;
        actorId: string;
        payload: Record<string, any>;
    }>;
}

const initialInspectorState: InspectorState = {
    sessionsLogged: 0,
    transcriptsCreated: 0,
    lastEventType: null,
    lastActorId: null,
    eventsByType: {},
    recentPayloads: []
};

const inspectorReducer: Reducer<InspectorState, ChronosEvent> = (state, event) => {
    const nextEventsByType: Record<string, number> = { ...state.eventsByType };
    nextEventsByType[event.type] = (nextEventsByType[event.type] ?? 0) + 1;

    const sessionsLogged =
        event.type === 'TRANSCRIPT_RECORDED'
            ? state.sessionsLogged + 1
            : state.sessionsLogged;

    const transcriptsCreated =
        event.type === 'TRANSCRIPT_MANIFEST_CREATED'
            ? state.transcriptsCreated + 1
            : state.transcriptsCreated;

    const updatedRecent = [
        ...state.recentPayloads,
        {
            tick: event.tick,
            type: event.type,
            actorId: event.actorId,
            payload: event.payload ?? {}
        }
    ].slice(-5);

    return {
        sessionsLogged,
        transcriptsCreated,
        lastEventType: event.type,
        lastActorId: event.actorId,
        eventsByType: nextEventsByType,
        recentPayloads: updatedRecent
    };
};

function parseTickArgument(argv: string[], maxTick: number): { targetTick: number; showAll: boolean } {
    let showAll = false;
    let requested: number | undefined;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--all') {
            showAll = true;
        } else if (arg === '--tick' && i + 1 < argv.length) {
            requested = Number(argv[i + 1]);
            i++;
        } else if (arg.startsWith('--tick=')) {
            requested = Number(arg.split('=')[1]);
        } else if (!arg.startsWith('--') && requested === undefined) {
            requested = Number(arg);
        }
    }

    if (requested === undefined || Number.isNaN(requested)) {
        return { targetTick: maxTick, showAll };
    }

    if (!Number.isInteger(requested) || requested < 0 || requested > maxTick) {
        throw new Error(`Requested tick ${requested} is out of valid range (0..${maxTick}).`);
    }

    return { targetTick: requested, showAll };
}

function main() {
    const storage = new ChronosStorage();
    const rawEvents = storage.loadEvents<ChronosEvent>();
    const maxTick = rawEvents.length;

    const { targetTick, showAll } = parseTickArgument(process.argv.slice(2), maxTick);
    const engine = new ChronosEngine<InspectorState, ChronosEvent>(
        initialInspectorState,
        inspectorReducer
    );

    console.log(`\n=== ChronosEngine State Inspector ===`);
    console.log(`Total persisted events on disk: ${maxTick}`);

    if (showAll) {
        for (let t = 0; t <= maxTick; t++) {
            const snap = engine.jumpToTick(t);
            const ev = t > 0 ? rawEvents[t - 1] : null;
            console.log(`\n--- Tick ${t}${ev ? ` [${ev.type} by ${ev.actorId}]` : ' [Initial Baseline]'} ---`);
            console.log(JSON.stringify(snap, null, 2));
        }
        return;
    }

    const snapshot = engine.jumpToTick(targetTick);
    const eventAtTick = targetTick > 0 ? rawEvents[targetTick - 1] : null;

    console.log(`Requested tick: ${targetTick}`);
    if (eventAtTick) {
        console.log(`Event at tick ${targetTick}: ${eventAtTick.type} (eventId: ${eventAtTick.eventId}, actor: ${eventAtTick.actorId}, ts: ${new Date(eventAtTick.timestamp).toISOString()})`);
    } else {
        console.log(`Event at tick 0: <Initial Baseline State>`);
    }

    console.log('\n--- State Snapshot ---');
    console.log(JSON.stringify(snapshot, null, 2));
}

try {
    main();
} catch (err) {
    console.error('[INSPECT ERROR]:', err instanceof Error ? err.message : err);
    process.exit(1);
}