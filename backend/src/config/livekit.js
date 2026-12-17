const DEFAULT_LIVEKIT_URL = 'wss://collab-5qbdd0de.livekit.cloud';

function getLiveKitConfig() {
    const serverUrl = String(process.env.LIVEKIT_URL || DEFAULT_LIVEKIT_URL).trim();
    const apiKey = String(process.env.LIVEKIT_API_KEY || '').trim();
    const apiSecret = String(process.env.LIVEKIT_API_SECRET || '').trim();

    return {
        serverUrl,
        apiKey,
        apiSecret,
        configured: Boolean(serverUrl && apiKey && apiSecret)
    };
}

function getLiveKitRoomServiceUrl(serverUrl) {
    const normalized = String(serverUrl || '').trim().replace(/\/$/, '');
    if (normalized.startsWith('wss://')) {
        return `https://${normalized.slice('wss://'.length)}`;
    }
    if (normalized.startsWith('ws://')) {
        return `http://${normalized.slice('ws://'.length)}`;
    }
    return normalized;
}

module.exports = {
    DEFAULT_LIVEKIT_URL,
    getLiveKitConfig,
    getLiveKitRoomServiceUrl
};
