import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChronosEngine } from './ChronosEngine.js';
import { ChronosEvent, Reducer } from './types.js';

interface TestState {
    hp: number;
    flags: string[];
}

type TestEvent =
    | ChronosEvent<{ amount: number }> & { type: 'DAMAGE' }
    | ChronosEvent<{ amount: number }> & { type: 'HEAL' }
    | ChronosEvent<{ flag: string }> & { type: 'ADD_FLAG' };

const initialState: TestState = {
    hp: 100,
    flags: []
};

const testReducer: Reducer<TestState, TestEvent> = (state, event) => {
    const next: TestState = {
        hp: state.hp,
        flags: [...state.flags]
    };

    switch (event.type) {
        case 'DAMAGE':
            next.hp = Math.max(0, next.hp - event.payload.amount);
            break;
        case 'HEAL':
            next.hp = Math.min(100, next.hp + event.payload.amount);
            break;
        case 'ADD_FLAG':
            if (!next.flags.includes(event.payload.flag)) {
                next.flags.push(event.payload.flag);
            }
            break;
    }

    return next;
};

describe('ChronosEngine', () => {
    let originalCwd: string;
    let tempDir: string;

    beforeEach(() => {
        originalCwd = process.cwd();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronos-test-'));
        process.chdir(tempDir);
    });

    afterEach(() => {
        process.chdir(originalCwd);
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('dispatches events with monotonic ticks and persists to disk', () => {
        const engine = new ChronosEngine<TestState, TestEvent>(initialState, testReducer, 2);

        const e1 = engine.dispatch({
            actorId: 'dm',
            type: 'DAMAGE',
            payload: { amount: 25 }
        });
        const e2 = engine.dispatch({
            actorId: 'cleric',
            type: 'ADD_FLAG',
            payload: { flag: 'blessed' }
        });

        assert.equal(e1.tick, 1);
        assert.equal(e2.tick, 2);
        assert.ok(e1.eventId.length > 0);
        assert.equal(engine.getHistoryLength(), 2);
        assert.deepEqual(engine.getState(), { hp: 75, flags: ['blessed'] });

        const diskEntries = fs.readdirSync(tempDir);
        assert.ok(diskEntries.length > 0, 'Expected event log data to be written to disk');
    });

    it('recovers and replays persisted events from disk on restart', () => {
        const firstEngine = new ChronosEngine<TestState, TestEvent>(initialState, testReducer, 2);
        firstEngine.dispatch({ actorId: 'dm', type: 'DAMAGE', payload: { amount: 40 } });
        firstEngine.dispatch({ actorId: 'wizard', type: 'ADD_FLAG', payload: { flag: 'shielded' } });
        firstEngine.dispatch({ actorId: 'cleric', type: 'HEAL', payload: { amount: 15 } });

        assert.equal(firstEngine.getHistoryLength(), 3);
        assert.deepEqual(firstEngine.getState(), { hp: 75, flags: ['shielded'] });

        // Simulate fresh process rehydrating from disk
        const recoveredEngine = new ChronosEngine<TestState, TestEvent>(initialState, testReducer, 2);
        assert.equal(recoveredEngine.getHistoryLength(), 3);
        assert.deepEqual(recoveredEngine.getState(), { hp: 75, flags: ['shielded'] });

        const nextEvent = recoveredEngine.dispatch({ actorId: 'dm', type: 'DAMAGE', payload: { amount: 10 } });
        assert.equal(nextEvent.tick, 4);
        assert.equal(recoveredEngine.getState().hp, 65);
    });

    it('supports time-travel rewinding and fast-forwarding across snapshot intervals', () => {
        const engine = new ChronosEngine<TestState, TestEvent>(initialState, testReducer, 2);

        engine.dispatch({ actorId: 'dm', type: 'DAMAGE', payload: { amount: 10 } }); // tick 1 -> hp 90
        engine.dispatch({ actorId: 'dm', type: 'DAMAGE', payload: { amount: 20 } }); // tick 2 -> hp 70 (snapshot)
        engine.dispatch({ actorId: 'rogue', type: 'ADD_FLAG', payload: { flag: 'hidden' } }); // tick 3 -> hp 70, hidden
        engine.dispatch({ actorId: 'cleric', type: 'HEAL', payload: { amount: 15 } }); // tick 4 -> hp 85, hidden (snapshot)

        assert.deepEqual(engine.jumpToTick(0), { hp: 100, flags: [] });
        assert.deepEqual(engine.jumpToTick(1), { hp: 90, flags: [] });
        assert.deepEqual(engine.jumpToTick(2), { hp: 70, flags: [] });
        assert.deepEqual(engine.jumpToTick(3), { hp: 70, flags: ['hidden'] });
        assert.deepEqual(engine.jumpToTick(4), { hp: 85, flags: ['hidden'] });

        assert.throws(() => engine.jumpToTick(-1), /out of bounds/);
        assert.throws(() => engine.jumpToTick(5), /out of bounds/);
    });
});