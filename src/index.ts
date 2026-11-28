import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { Client, GatewayIntentBits, TextChannel } from 'discord.js';
import {
    joinVoiceChannel,
    getVoiceConnection,
    EndBehaviorType,
    VoiceConnection
} from '@discordjs/voice';
import prism from 'prism-media';
import { ChronosEngine } from './core/ChronosEngine';
import { ChronosEvent, Reducer } from './core/types';

dotenv.config({ path: path.resolve(process.cwd(), '.env'), override: true });

interface GameEntity {
    hp: number;
    maxHp: number;
    status: string[];
}

interface GameSystemState {
    entities: Record<string, GameEntity>;
    globalFlags: Record<string, boolean>;
    sessionsLogged: number;
}

type GameEvent =
    | ChronosEvent<{ entityId: string; delta: number }> & { type: 'HP_MODIFIED' }
    | ChronosEvent<{ entityId: string; status: string }> & { type: 'STATUS_APPLIED' }
    | ChronosEvent<{ entityId: string; status: string }> & { type: 'STATUS_REMOVED' }
    | ChronosEvent<{ flagKey: string; value: boolean }> & { type: 'FLAG_SET' }
    | ChronosEvent<{ speakerCount: number; charLength: number }> & { type: 'TRANSCRIPT_RECORDED' }
    | ChronosEvent<{ guildId: string; speakerCount: number; files: string[] }> & { type: 'SESSION_RECORDING_ARCHIVED' };

const gameReducer: Reducer<GameSystemState, GameEvent> = (state, event) => {
    const nextState: GameSystemState = JSON.parse(JSON.stringify(state));

    switch (event.type) {
        case 'HP_MODIFIED': {
            const { entityId, delta } = event.payload;
            if (nextState.entities[entityId]) {
                const entity = nextState.entities[entityId];
                entity.hp = Math.max(0, Math.min(entity.maxHp, entity.hp + delta));
            }
            break;
        }
        case 'STATUS_APPLIED': {
            const { entityId, status } = event.payload;
            if (nextState.entities[entityId] && !nextState.entities[entityId].status.includes(status)) {
                nextState.entities[entityId].status.push(status);
            }
            break;
        }
        case 'STATUS_REMOVED': {
            const { entityId, status } = event.payload;
            if (nextState.entities[entityId]) {
                nextState.entities[entityId].status = nextState.entities[entityId].status.filter((s) => s !== status);
            }
            break;
        }
        case 'FLAG_SET': {
            const { flagKey, value } = event.payload;
            nextState.globalFlags[flagKey] = value;
            break;
        }
        case 'TRANSCRIPT_RECORDED': {
            nextState.sessionsLogged += 1;
            break;
        }
        case 'SESSION_RECORDING_ARCHIVED': {
            nextState.sessionsLogged += 1;
            break;
        }
    }

    return nextState;
};

const initialState: GameSystemState = {
    entities: {
        'hero-barrion': { hp: 50, maxHp: 50, status: [] },
        'hero-azura': { hp: 38, maxHp: 38, status: [] },
        'boss-dragon': { hp: 150, maxHp: 150, status: [] }
    },
    globalFlags: { combatActive: true },
    sessionsLogged: 0
};

const engine = new ChronosEngine<GameSystemState, GameEvent>(initialState, gameReducer, 5);

interface SpeakerCapture {
    userId: string;
    speakerName: string;
    chunks: Buffer[];
}

interface ActiveSession {
    guildId: string;
    textChannel: TextChannel;
    speakers: Map<string, SpeakerCapture>;
}

const activeSessions = new Map<string, ActiveSession>();

function pcmToWav(pcmBuffer: Buffer, sampleRate = 48000, numChannels = 2, bitsPerSample = 16): Buffer {
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const header = Buffer.alloc(44);

    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcmBuffer.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcmBuffer.length, 40);

    return Buffer.concat([header, pcmBuffer]);
}

async function sendLongMessage(channel: TextChannel, content: string): Promise<void> {
    const maxLen = 1900;
    for (let i = 0; i < content.length; i += maxLen) {
        await channel.send(content.slice(i, i + maxLen));
    }
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.once('clientReady', () => {
    console.log('[CHRONOS-VOICE] Online as ' + client.user?.tag + ' | Tick ' + engine.getHistoryLength());
});

client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    const cmd = message.content.trim().toLowerCase();

    if (cmd === '!join') {
        const voiceChannel = message.member?.voice.channel;
        if (!voiceChannel) {
            await message.reply('Join a voice channel first, then run `!join`.');
            return;
        }

        const connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: voiceChannel.guild.id,
            adapterCreator: voiceChannel.guild.voiceAdapterCreator,
            selfDeaf: false,
            selfMute: true
        });

        const session: ActiveSession = {
            guildId: voiceChannel.guild.id,
            textChannel: message.channel as TextChannel,
            speakers: new Map()
        };
        activeSessions.set(voiceChannel.guild.id, session);

        attachPerUserListeners(connection, session, message.guild!);
        await message.reply(
            'Listening in **' + voiceChannel.name + '** with per-voice tracking. Run `!stop` when ready to filter out above-table talk and transcribe the campaign record.'
        );
    }

    if (cmd === '!stop') {
        const connection = getVoiceConnection(message.guild!.id);
        const session = activeSessions.get(message.guild!.id);

        if (!connection || !session) {
            await message.reply('Not currently recording in a voice channel.');
            return;
        }

        await message.reply('Stopping capture, filtering above-table chatter, and transcribing the campaign record...');
        activeSessions.delete(message.guild!.id);
        connection.destroy();

        await processSessionTranscript(session);
    }
});

function attachPerUserListeners(connection: VoiceConnection, session: ActiveSession, guild: any) {
    const receiver = connection.receiver;
    const subscribedUsers = new Set<string>();

    receiver.speaking.on('start', async (userId) => {
        if (subscribedUsers.has(userId)) return;
        subscribedUsers.add(userId);

        let speaker = session.speakers.get(userId);
        if (!speaker) {
            let displayName = userId;
            try {
                const member = await guild.members.fetch(userId);
                displayName = member.displayName || member.user.username;
            } catch {}
            speaker = { userId, speakerName: displayName, chunks: [] };
            session.speakers.set(userId, speaker);
        }

        const opusStream = receiver.subscribe(userId, {
            end: { behavior: EndBehaviorType.Manual }
        });

        const decoder = new prism.opus.Decoder({
            rate: 48000,
            channels: 2,
            frameSize: 960
        });

        opusStream.on('error', (err) => {
            console.error('[OPUS STREAM ERROR - ' + speaker!.speakerName + ']:', err);
        });

        decoder.on('data', (pcmChunk: Buffer) => {
            speaker!.chunks.push(pcmChunk);
        });

        decoder.on('error', (err) => {
            console.error('[DECODER ERROR - ' + speaker!.speakerName + ']:', err);
        });

        opusStream.pipe(decoder);
    });
}

async function processSessionTranscript(session: ActiveSession) {
    const tempFiles: string[] = [];

    try {
        const activeSpeakers = Array.from(session.speakers.values()).filter((s) => s.chunks.length > 0);
        if (activeSpeakers.length === 0) {
            await session.textChannel.send('No voice audio was captured during this session.');
            return;
        }

        const archiveDir = path.join(process.cwd(), 'recordings');
        if (!fs.existsSync(archiveDir)) {
            fs.mkdirSync(archiveDir, { recursive: true });
        }

        const archivedFiles: string[] = [];

        for (let i = 0; i < activeSpeakers.length; i++) {
            const sp = activeSpeakers[i];
            const pcmBuffer = Buffer.concat(sp.chunks);
            const wavBuffer = pcmToWav(pcmBuffer);
            const fileName = 'voice_' + session.guildId + '_' + sp.userId + '_' + Date.now() + '_' + i + '.wav';
            const archivePath = path.join(archiveDir, fileName);
            fs.writeFileSync(archivePath, wavBuffer);
            archivedFiles.push(fileName);
        }

        if (archivedFiles.length === 0) {
            await session.textChannel.send('No voice audio was captured during this session.');
            return;
        }

        engine.dispatch({
            actorId: 'ChronosVoice',
            type: 'SESSION_RECORDING_ARCHIVED',
            payload: {
                guildId: session.guildId,
                speakerCount: activeSpeakers.length,
                files: archivedFiles
            }
        });

        await session.textChannel.send(
            'Archived ' + archivedFiles.length + ' speaker track(s) to recordings/.'
        );
    } catch (err) {
        console.error('[TRANSCRIPT ERROR]:', err);
        await session.textChannel.send('An error occurred while archiving the voice session.');
    } finally {
        for (const f of tempFiles) {
            if (fs.existsSync(f)) {
                try { fs.unlinkSync(f); } catch {}
            }
        }
    }

}

if (!process.env.DISCORD_TOKEN) {
    console.error('[FATAL] DISCORD_TOKEN is missing from environment / .env');
    process.exit(1);
}

client.login(process.env.DISCORD_TOKEN).catch((err: unknown) => {
    console.error('[LOGIN ERROR]:', err);
    process.exit(1);
});
