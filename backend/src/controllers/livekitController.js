const { AccessToken } = require('livekit-server-sdk');
const { pool, query } = require('../config/db');
const { getLiveKitConfig } = require('../config/livekit');
const { emitCallState } = require('../realtime/messageSocket');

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
            ttl: '5m'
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

const handleLiveKitWebhook = async (req, res) => {
    const liveKit = getLiveKitConfig();
    if (!liveKit.configured) {
        return res.status(503).json({
            success: false,
            code: 'LIVEKIT_NOT_CONFIGURED',
            message: 'Calling is temporarily unavailable.'
        });
    }
    if (!Buffer.isBuffer(req.body) || !req.get('Authorization')) {
        return res.status(401).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_UNAUTHORIZED',
            message: 'A valid LiveKit webhook signature is required.'
        });
    }

    const event = req.liveKitWebhookEvent;
    if (!event) {
        return res.status(401).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_UNAUTHORIZED',
            message: 'The LiveKit webhook signature or body is invalid.'
        });
    }

    const eventId = typeof event.id === 'string' ? event.id.trim() : '';
    const eventName = typeof event.event === 'string' ? event.event : '';
    const roomName = typeof event.room?.name === 'string' ? event.room.name : '';
    const identity = typeof event.participant?.identity === 'string'
        ? event.participant.identity
        : '';
    if (!eventId || eventId.length > 255 || !roomName || roomName.length > 255) {
        return res.status(400).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_INVALID_EVENT',
            message: 'The LiveKit webhook event is incomplete.'
        });
    }

    let client;
    let callId = null;
    let committed = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const replayResult = await client.query(
            `INSERT INTO livekit_webhook_events (event_id, event_name, room_name)
             VALUES ($1, $2, $3)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
            [eventId, eventName || 'unknown', roomName]
        );
        if (!replayResult.rowCount) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                code: 'LIVEKIT_WEBHOOK_REPLAYED',
                message: 'This LiveKit webhook event was already processed.'
            });
        }

        const callResult = await client.query(
            `SELECT call_id::text AS call_id, caller_uid, status
             FROM message_calls
             WHERE room_name = $1 AND call_id::text = $1
             FOR UPDATE`,
            [roomName]
        );
        const call = callResult.rows[0];
        if (call) {
            callId = call.call_id;
            if (eventName === 'participant_joined' && identity) {
                const participantResult = await client.query(
                    `UPDATE message_call_participants
                     SET status = 'accepted',
                         accepted_at = COALESCE(accepted_at, NOW()),
                         left_at = NULL
                     WHERE call_id = $1::uuid AND firebase_uid = $2
                     RETURNING firebase_uid`,
                    [callId, identity]
                );
                if (participantResult.rowCount && identity !== call.caller_uid && call.status === 'ringing') {
                    await client.query(
                        `UPDATE message_calls
                         SET status = 'accepted', accepted_at = COALESCE(accepted_at, NOW())
                         WHERE call_id = $1::uuid AND status = 'ringing'`,
                        [callId]
                    );
                }
            } else if (eventName === 'participant_left' && identity) {
                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'left', left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid
                       AND firebase_uid = $2
                       AND status IN ('accepted', 'ringing')`,
                    [callId, identity]
                );
                const remainingAccepted = await client.query(
                    `SELECT COUNT(*)::integer AS count
                     FROM message_call_participants
                     WHERE call_id = $1::uuid AND status = 'accepted'`,
                    [callId]
                );
                if (remainingAccepted.rows[0]?.count === 0) {
                    await client.query(
                        `UPDATE message_calls
                         SET status = 'ended', ended_at = COALESCE(ended_at, NOW())
                         WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                        [callId]
                    );
                    await client.query(
                        `UPDATE message_call_participants
                         SET status = 'missed', left_at = COALESCE(left_at, NOW())
                         WHERE call_id = $1::uuid AND status = 'ringing'`,
                        [callId]
                    );
                }
            } else if (eventName === 'room_finished') {
                await client.query(
                    `UPDATE message_calls
                     SET status = 'ended', ended_at = COALESCE(ended_at, NOW())
                     WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                    [callId]
                );
                await client.query(
                    `UPDATE message_call_participants
                     SET status = CASE WHEN status = 'ringing' THEN 'missed' ELSE 'left' END,
                         left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                    [callId]
                );
            }
        }

        await client.query('COMMIT');
        committed = true;
        if (callId && ['participant_joined', 'participant_left', 'room_finished'].includes(eventName)) {
            await emitCallState(roomName, 'call:updated').then((updatedCall) => {
                console.info('[call-state]', {
                    callId: roomName,
                    event: eventName,
                    status: updatedCall?.status,
                    ring_expires_at: updatedCall?.ring_expires_at
                });
            }).catch((error) => {
                console.error('Unable to broadcast LiveKit call state:', {
                    callId,
                    event: eventName,
                    message: error.message
                });
            });
        }
        return res.status(200).json({ success: true });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        console.error('Unable to process LiveKit webhook:', {
            event: eventName,
            message: error.message
        });
        if (committed) return res.status(200).json({ success: true });
        return res.status(500).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_FAILED',
            message: 'Unable to process the LiveKit webhook.'
        });
    } finally {
        client?.release();
    }
};

module.exports = { issueLiveKitToken, handleLiveKitWebhook };