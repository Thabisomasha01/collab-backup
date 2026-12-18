const { AccessToken } = require('livekit-server-sdk');
const { query } = require('../config/db');
const { getLiveKitConfig } = require('../config/livekit');

const roomNamePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const issueLiveKitToken = async (req, res) => {
    const roomName = typeof req.body?.roomName === 'string'
        ? req.body.roomName.trim()
        : '';
    const identity = typeof req.firebaseUid === 'string'
        ? req.firebaseUid.trim()
        : '';

    if (!roomNamePattern.test(roomName)) {
        return res.status(400).json({
            success: false,
            code: 'INVALID_ROOM_NAME',
            message: 'A valid call room name is required.'
        });
    }

    if (!identity || identity.length > 128) {
        return res.status(401).json({
            success: false,
            code: 'INVALID_USER_IDENTITY',
            message: 'A valid authenticated user identity is required.'
        });
    }

    const liveKit = getLiveKitConfig();
    const apiKey = liveKit.apiKey;
    const apiSecret = liveKit.apiSecret;
    const serverUrl = liveKit.serverUrl;
    if (!liveKit.configured) {
        return res.status(503).json({
            success: false,
            code: 'LIVEKIT_NOT_CONFIGURED',
            message: 'Calling is temporarily unavailable.'
        });
    }

    try {
        const participantResult = await query(
            `SELECT call.state_version
             FROM message_calls call
             JOIN message_call_participants participant
               ON participant.call_id = call.call_id
             WHERE call.room_name = $1
               AND call.call_id = $1::uuid
               AND participant.firebase_uid = $2
               AND participant.status = 'accepted'
               AND call.status IN ('ringing', 'accepted')
               AND (call.status <> 'ringing' OR call.ring_expires_at > NOW())`,
            [roomName, identity]
        );

        if (!participantResult.rowCount) {
            return res.status(403).json({
                success: false,
                code: 'CALL_ACCESS_DENIED',
                message: 'You are not an active participant in this call.'
            });
        }

        const accessToken = new AccessToken(apiKey, apiSecret, {
            identity,
            ttl: '1h'
        });
        accessToken.addGrant({
            room: roomName,
            roomJoin: true,
            canPublish: true,
            canSubscribe: true,
            canPublishData: true
        });

        return res.json({
            success: true,
            data: {
                token: await accessToken.toJwt(),
                identity,
                roomName,
                serverUrl,
                state_version: participantResult.rows[0].state_version
            }
        });
    } catch (error) {
        console.error('Unable to issue LiveKit call token:', error.message);
        return res.status(500).json({
            success: false,
            code: 'LIVEKIT_TOKEN_FAILED',
            message: 'Unable to join the call.'
        });
    }
};

module.exports = { issueLiveKitToken };