import * as fs from 'fs';
import * as path from 'path';
import { ChronosEvent } from './types';

export class ChronosStorage {
    private logFilePath: string;

    constructor(filePath: string = path.join(process.cwd(), 'data', 'event-log.jsonl')) {
        this.logFilePath = filePath;
        this.ensureDirectoryExists();
    }

    /**
     * Ensures the data directory exists before writing files.
     */
    private ensureDirectoryExists(): void {
        const dir = path.dirname(this.logFilePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }

    /**
     * Appends a single event to the disk log file synchronously or asynchronously.
     */
    public appendEvent<TEvent extends ChronosEvent>(event: TEvent): void {
        const serializedLine = JSON.stringify(event) + '\n';
        fs.appendFileSync(this.logFilePath, serializedLine, 'utf-8');
    }

    /**
     * Loads and parses all events from the disk log file into memory.
     * Useful for restoring state when booting up the engine.
     */
    public loadEvents<TEvent extends ChronosEvent>(): TEvent[] {
        if (!fs.existsSync(this.logFilePath)) {
            return [];
        }

        const fileContent = fs.readFileSync(this.logFilePath, 'utf-8');
        const lines = fileContent.split('\n').filter((line) => line.trim() !== '');

        return lines.map((line) => JSON.parse(line) as TEvent);
    }

    /**
     * Clears the log file (useful for testing or resetting state).
     */
    public clearLog(): void {
        if (fs.existsSync(this.logFilePath)) {
            fs.writeFileSync(this.logFilePath, '', 'utf-8');
        }
    }
}