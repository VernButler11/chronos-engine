import { ChronosEvent, Reducer } from './types';
import { ChronosStorage } from './storage';

export class ChronosEngine<TState, TEvent extends ChronosEvent> {
    private currentState: TState;
    private eventLog: TEvent[] = [];
    private snapshots: Map<number, TState> = new Map();
    private reducer: Reducer<TState, TEvent>;
    private storage: ChronosStorage;
    private snapshotInterval: number;

    constructor(
        initialState: TState,
        reducer: Reducer<TState, TEvent>,
        snapshotInterval: number = 10
    ) {
        this.reducer = reducer;
        this.snapshotInterval = snapshotInterval;
        this.storage = new ChronosStorage();

        // Baseline state setup
        this.currentState = JSON.parse(JSON.stringify(initialState));
        this.snapshots.set(0, JSON.parse(JSON.stringify(initialState)));

        // Recover state from disk if prior event logs exist
        this.hydrateFromDisk(initialState);
    }

    /**
     * Loads existing event logs from disk and replays them to restore state.
     */
    private hydrateFromDisk(initialState: TState): void {
        const savedEvents = this.storage.loadEvents < TEvent > ();
        if (savedEvents.length > 0) {
            console.log(`[ChronosEngine] Recovered ${savedEvents.length} events from disk. Replaying state...`);
            let state = JSON.parse(JSON.stringify(initialState));

            for (let i = 0; i < savedEvents.length; i++) {
                const event = savedEvents[i];
                this.eventLog.push(event);
                state = this.reducer(state, event);

                if (event.tick % this.snapshotInterval === 0) {
                    this.snapshots.set(event.tick, JSON.parse(JSON.stringify(state)));
                }
            }
            this.currentState = state;
            console.log(`[ChronosEngine] State successfully restored up to tick ${this.eventLog.length}.`);
        }
    }

    /**
     * Dispatches a new event, writes it to disk, reduces state, and snapshots periodically.
     */
    public dispatch(eventPayload: Omit<TEvent, 'eventId' | 'tick' | 'timestamp'>): TEvent {
        const tick = this.eventLog.length + 1;
        const event = {
            ...eventPayload,
            eventId: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
            tick,
            timestamp: Date.now(),
        } as TEvent;

        // 1. Persist to disk first (Append-only log)
        this.storage.appendEvent(event);

        // 2. Append to memory log and compute next state
        this.eventLog.push(event);
        this.currentState = this.reducer(this.currentState, event);

        // 3. Take periodic snapshot for quick time-travel jumps
        if (tick % this.snapshotInterval === 0) {
            this.snapshots.set(tick, JSON.parse(JSON.stringify(this.currentState)));
        }

        return event;
    }

    /**
     * Time-Travel Core: Rewinds or fast-forwards state to any historical tick using snapshots.
     */
    public jumpToTick(targetTick: number): TState {
        if (targetTick < 0 || targetTick > this.eventLog.length) {
            throw new Error(`Target tick ${targetTick} is out of bounds (0 - ${this.eventLog.length})`);
        }

        // Find closest prior snapshot
        let bestSnapshotTick = 0;
        for (const tick of this.snapshots.keys()) {
            if (tick <= targetTick && tick > bestSnapshotTick) {
                bestSnapshotTick = tick;
            }
        }

        // Rebuild from snapshot
        let rebuiltState = JSON.parse(JSON.stringify(this.snapshots.get(bestSnapshotTick)));

        // Replay forward from snapshot to target tick
        for (let i = bestSnapshotTick; i < targetTick; i++) {
            rebuiltState = this.reducer(rebuiltState, this.eventLog[i]);
        }

        this.currentState = rebuiltState;
        return this.currentState;
    }

    public getState(): Readonly<TState> {
        return this.currentState;
    }

    public getHistoryLength(): number {
        return this.eventLog.length;
    }
}
