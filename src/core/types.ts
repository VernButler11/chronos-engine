// Base event structure ensuring chronological ordering and provenance
export interface ChronosEvent<TPayload = Record<string, any>> {
    eventId: string;
    tick: number;          // Monotonically increasing sequence number
    timestamp: number;     // Logical clock or sequential tick time
    actorId: string;       // Who/what triggered the action
    type: string;          // Action category (e.g., 'HP_MODIFIED', 'STATUS_APPLIED')
    payload: TPayload;
}

// Type definition for a pure state reducer function
export type Reducer<TState, TEvent extends ChronosEvent> = (
    state: Readonly<TState>,
    event: TEvent
) => TState;