
const { randomUUID } = require('node:crypto');
const { RoomServiceClient } = require('livekit-server-sdk');
const { pool, query } = require('../config/db');
const {
    emitCallSignalToUser,
    emitCallSignalToParticipants,
    emitCallState
} = require('../realtime/messageSocket');
const { getConversation } = require('./messageController');
const { sendPushNotification } = require('../services/pushNotificationService');
const {
    CALL_RING_DURATION_SECONDS,
    MAX_CALL_PARTICIPANTS
} = require('../config/messageCallConfig');
const {
    getLiveKitConfig,
    getLiveKitRoomServiceUrl
} = require('../config/livekit');

const callIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

const notifyCallParticipant = async (
    firebaseUid,
    call,
    title,
    body,
    type = 'incoming_call'
) => {
    const result = await query(
        'SELECT push_token FROM user_push_tokens WHERE firebase_uid = $1',
        [firebaseUid]
    );
    await Promise.all(result.rows.map(({ push_token: pushToken }) =>
        sendPushNotification(pushToken, title, body, {
            type,
            channelName: call.call_id,
            callId: call.call_id,
            state_version: call.state_version,
            conversationId: call.conversation_id,
            callerId: call.caller_uid,
            callerName: call.caller_name,
            callType: call.call_type
        }).catch(error => {
            console.error('Call push notification delivery failed.', {
                firebaseUid,
                errorName: error.name,
                message: error.message
            });
        })
    ));
};

const queueCallNotification = (firebaseUid, call, title, body, type) => {
    notifyCallParticipant(firebaseUid, call, title, body, type).catch(error => {
        console.error('Call push notification could not be prepared.', {
            firebaseUid,
            errorName: error.name,
            message: error.message
        });
    });
};

const getCallParticipants = async callId => {
    const result = await query(
        `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
         FROM message_call_participants
         WHERE call_id = $1::uuid
         ORDER BY invited_at, display_name`,
        [callId]
    );
    return result.rows;
};

const getMember = async (conversationId, firebaseUid, client = null) => {
    const executor = client || { query };
    const result = await executor.query(
        `SELECT email, display_name FROM message_conversation_members
         WHERE conversation_id = $1::uuid AND firebase_uid = $2`,
        [conversationId, firebaseUid]
    );
    return result.rows[0] || null;
};

const toPublicCall = call => ({
    call_id: call.call_id,
    conversation_id: call.conversation_id,
    conversation_type: call.conversation_type,
    caller_uid: call.caller_uid,
    caller_name: call.caller_name,
    initiator_uid: call.caller_uid,
    initiator_name: call.caller_name,
    callee_uid: call.callee_uid,
    callee_name: call.callee_name,
    call_type: call.call_type,
    status: call.status,
    state_version: call.state_version,
    created_at: call.created_at,
    accepted_at: call.accepted_at,
    ended_at: call.ended_at,
    ended_by_uid: call.ended_by_uid,
    ring_expires_at: call.ring_expires_at
});

const respondWithCurrentCallState = async (client, res, call) => {
    await client.query('ROLLBACK');
    const callResult = await query(
        `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                conversation.conversation_type,
                call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                call.call_type, call.status, call.state_version, call.created_at,
                call.accepted_at, call.ended_at, call.ended_by_uid, call.ring_expires_at
         FROM message_calls call
         JOIN message_conversations conversation
           ON conversation.conversation_id = call.conversation_id
         WHERE call.call_id = $1::uuid`,
        [call.call_id]
    );
    const currentCall = callResult.rows[0] || call;
    const participants = await getCallParticipants(call.call_id);
    return res.json({
        success: true,
        data: {
            call: toPublicCall(currentCall),
            status: currentCall.status,
            state_version: currentCall.state_version,
            participants
        }
    });
};

const responseError = (res, error, operation) => {
    console.error(`${operation} failed.`, {
        errorName: error.name,
        code: error.code || null,
        constraint: error.constraint || null,
        detail: error.detail || null,
        message: error.message,
        status: error.status || null,
        stack: error.stack
    });
    return res.status(500).json({
        success: false,
        code: 'CALL_OPERATION_FAILED',
        message: 'The call could not be completed. Please try again.'
    });
};

const sweepExpiredMessageCalls = async (conversationId = null) => {
    const client = await pool.connect();
    const changedCalls = [];
    try {
        await client.query('BEGIN');
        const expiredCalls = await client.query(
            `SELECT call.call_id, call.status
             FROM message_calls call
             WHERE ($1::uuid IS NULL OR call.conversation_id = $1::uuid)
               AND (
                   (call.status = 'ringing' AND call.ring_expires_at <= NOW())
                   OR (
                       call.status = 'accepted'
                       AND EXISTS (
                           SELECT 1
                           FROM message_call_participants participant
                           WHERE participant.call_id = call.call_id
                             AND participant.status = 'ringing'
                             AND participant.invited_at
                                 + ($2 * INTERVAL '1 second') <= NOW()
                       )
                   )
               )
             ORDER BY call.ring_expires_at
             LIMIT 100
             FOR UPDATE OF call SKIP LOCKED`,
            [conversationId, CALL_RING_DURATION_SECONDS]
        );

        for (const expiredCall of expiredCalls.rows) {
            if (expiredCall.status === 'ringing') {
                await client.query(
                    `UPDATE message_calls
                     SET status = 'missed', ended_at = COALESCE(ended_at, NOW())
                     WHERE call_id = $1::uuid AND status = 'ringing'`,
                    [expiredCall.call_id]
                );
                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'missed', left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid AND status = 'ringing'`,
                    [expiredCall.call_id]
                );
            } else {
                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'missed', left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid
                       AND status = 'ringing'
                       AND invited_at + ($2 * INTERVAL '1 second') <= NOW()`,
                    [expiredCall.call_id, CALL_RING_DURATION_SECONDS]
                );
            }

            changedCalls.push(expiredCall.call_id);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(rollbackError => {
            console.error('Expired call sweep rollback failed:', rollbackError.message);
        });
        throw error;
    } finally {
        client.release();
    }

    for (const callId of changedCalls) {
        await emitCallState(callId);
    }
    return changedCalls.length;
};

const getCallHistory = async (req, res) => {
    const conversationId = req.params.conversationId;
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 200);
    try {
        const conversation = await getConversation(conversationId, req.firebaseUid);
        if (!conversation || !['direct', 'group'].includes(conversation.conversation_type)) {
            return res.status(404).json({
                success: false, code: 'CONVERSATION_NOT_FOUND',
                message: 'Conversation not found.'
            });
        }
        await sweepExpiredMessageCalls(conversation.conversation_id);
        const result = await query(
            `SELECT calls.call_id, calls.conversation_id::text AS conversation_id,
                    calls.caller_uid, calls.caller_name, calls.callee_uid, calls.callee_name,
                    calls.caller_uid AS initiator_uid, calls.caller_name AS initiator_name,
                    calls.call_type, calls.status, calls.state_version, calls.created_at, calls.accepted_at, calls.ended_at,
                    calls.ended_by_uid, calls.ring_expires_at,
                    conversation.conversation_type,
                    participant.status AS participant_status,
                    participant.invited_at AS participant_invited_at,
                    COALESCE((
                        SELECT json_agg(json_build_object(
                            'firebase_uid', call_participant.firebase_uid,
                            'display_name', call_participant.display_name,
                            'status', call_participant.status,
                            'invited_at', call_participant.invited_at,
                            'accepted_at', call_participant.accepted_at,
                            'left_at', call_participant.left_at
                        ) ORDER BY call_participant.invited_at, call_participant.display_name)
                        FROM message_call_participants call_participant
                        WHERE call_participant.call_id = calls.call_id
                    ), '[]'::json) AS participants
             FROM message_calls calls
             JOIN message_conversations conversation
                 ON conversation.conversation_id = calls.conversation_id
             LEFT JOIN message_call_participants participant
                 ON participant.call_id = calls.call_id
                AND participant.firebase_uid = $2
             LEFT JOIN message_conversation_user_state state
                 ON state.conversation_id = calls.conversation_id
                AND state.firebase_uid = $2
             WHERE calls.conversation_id = $1::uuid
                 AND (state.calls_cleared_at IS NULL OR calls.created_at > state.calls_cleared_at)
             ORDER BY calls.created_at DESC, calls.call_id DESC
             LIMIT $3`,
            [conversation.conversation_id, req.firebaseUid, limit]
        );
        return res.json({ success: true, data: { calls: result.rows } });
    } catch (error) {
        return responseError(res, error, 'Fetch call history');
    }
};

const markCallHistoryRead = async (req, res) => {
    try {
        const conversation = await getConversation(req.params.conversationId, req.firebaseUid);
        if (!conversation || !['direct', 'group'].includes(conversation.conversation_type)) {
            return res.status(404).json({
                success: false, code: 'CONVERSATION_NOT_FOUND',
                message: 'Conversation not found.'
            });
        }
        const result = await query(
            `UPDATE message_call_reads call_read
             SET seen_at = NOW()
             FROM message_calls calls
             WHERE call_read.call_id = calls.call_id
               AND calls.conversation_id = $1::uuid
               AND call_read.firebase_uid = $2
               AND call_read.seen_at IS NULL
               AND (
                   calls.status IN ('declined', 'missed', 'ended')
                   OR (calls.status = 'accepted' AND calls.ended_at IS NOT NULL)
               )
             RETURNING call_read.call_id`,
            [conversation.conversation_id, req.firebaseUid]
        );
        return res.json({
            success: true,
            data: { updatedCount: result.rowCount }
        });
    } catch (error) {
        return responseError(res, error, 'Mark conversation call history read');
    }
};

const getUserCallHistory = async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 200);
    try {
        const result = await query(
            `SELECT calls.call_id, calls.conversation_id::text AS conversation_id,
                    calls.caller_uid, calls.caller_name, calls.callee_uid, calls.callee_name,
                    calls.caller_uid AS initiator_uid, calls.caller_name AS initiator_name,
                    calls.call_type, calls.status, calls.state_version, calls.created_at, calls.accepted_at,
                    calls.ended_at, calls.ended_by_uid, calls.ring_expires_at
             FROM message_calls calls
             JOIN message_conversations conversation
               ON conversation.conversation_id = calls.conversation_id
              AND conversation.conversation_type IN ('direct', 'group')
             JOIN message_conversation_members member
               ON member.conversation_id = calls.conversation_id
              AND member.firebase_uid = $1
             LEFT JOIN message_conversation_user_state state
               ON state.conversation_id = calls.conversation_id
              AND state.firebase_uid = $1
             WHERE (state.hidden_at IS NULL)
               AND (state.calls_cleared_at IS NULL OR calls.created_at > state.calls_cleared_at)
             ORDER BY calls.created_at DESC, calls.call_id DESC
             LIMIT $2`,
            [req.firebaseUid, limit]
        );
        return res.json({ success: true, data: { calls: result.rows } });
    } catch (error) {
        return responseError(res, error, 'Fetch user call history');
    }
};

const getActiveCalls = async (req, res) => {
    try {
        const result = await query(
            `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                    call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                    call.caller_uid AS initiator_uid, call.caller_name AS initiator_name,
                    conversation.conversation_type, call.call_type, call.status,
                    call.state_version, call.created_at, call.accepted_at, call.ended_at,
                    call.ended_by_uid, call.ring_expires_at,
                    participant.status AS participant_status,
                    participant.invited_at AS participant_invited_at,
                    COALESCE((
                        SELECT json_agg(json_build_object(
                            'firebase_uid', call_participant.firebase_uid,
                            'display_name', call_participant.display_name,
                            'status', call_participant.status,
                            'invited_at', call_participant.invited_at,
                            'accepted_at', call_participant.accepted_at,
                            'left_at', call_participant.left_at
                        ) ORDER BY call_participant.invited_at, call_participant.display_name)
                        FROM message_call_participants call_participant
                        WHERE call_participant.call_id = call.call_id
                    ), '[]'::json) AS participants
             FROM message_calls call
             JOIN message_conversations conversation
               ON conversation.conversation_id = call.conversation_id
             JOIN message_call_participants participant
               ON participant.call_id = call.call_id
              AND participant.firebase_uid = $1
             LEFT JOIN message_conversation_user_state state
               ON state.conversation_id = call.conversation_id
              AND state.firebase_uid = $1
             WHERE conversation.conversation_type IN ('direct', 'group')
               AND (
                   call.status IN ('accepted', 'active')
                   OR (call.status = 'ringing' AND call.ring_expires_at > NOW())
               )
               AND participant.status IN ('ringing', 'accepted')
               AND state.hidden_at IS NULL
               AND (state.calls_cleared_at IS NULL OR call.created_at > state.calls_cleared_at)
             ORDER BY call.created_at DESC, call.call_id DESC`,
            [req.firebaseUid]
        );
        return res.json({ success: true, data: { calls: result.rows } });
    } catch (error) {
        return responseError(res, error, 'Fetch active calls');
    }
};

const startCall = async (req, res) => {
    const callType = req.body?.callType;
    if (!['audio', 'video'].includes(callType)) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_TYPE',
            message: 'Choose an audio or video call.'
        });
    }
    let client;
    let conversationId;
    let callId = null;
    let roomService = null;
    let roomProvisioned = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const conversation = await getConversation(req.params.conversationId, req.firebaseUid, client);
        if (!conversation) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.'
            });
        }
        conversationId = conversation.conversation_id;
        const isDirect = conversation.conversation_type === 'direct';
        const isGroup = conversation.conversation_type === 'group';
        const memberUids = Array.isArray(conversation.member_uids)
            ? [...new Set(conversation.member_uids.filter(Boolean))]
            : [];
        if ((!isDirect && !isGroup) || memberUids.length < 2 || (isDirect && memberUids.length !== 2)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_CONVERSATION_UNAVAILABLE',
                message: 'Calls are available for direct and group conversations.'
            });
        }
        if (isGroup && memberUids.length > MAX_CALL_PARTICIPANTS) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_PARTICIPANT_LIMIT',
                message: `Group calls can have up to ${MAX_CALL_PARTICIPANTS} participants, including you.`
            });
        }
        await client.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [`call:${conversationId}`]
        );
        const active = await client.query(
                `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                    conversation.conversation_type,
                    call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                    call.call_type, call.status, call.created_at, call.accepted_at,
                    call.ended_at, call.ended_by_uid, call.ring_expires_at, call.state_version
             FROM message_calls call
             JOIN message_conversations conversation
               ON conversation.conversation_id = call.conversation_id
             WHERE call.conversation_id = $1::uuid
               AND (
                   call.status = 'accepted'
                   OR (
                       call.status = 'ringing'
                       AND call.ring_expires_at > NOW()
                   )
               )
             LIMIT 1`,
            [conversationId]
        );
        if (active.rowCount) {
            const activeCallParticipants = await client.query(
                `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
                 FROM message_call_participants
                 WHERE call_id = $1::uuid
                 ORDER BY invited_at, display_name`,
                [active.rows[0].call_id]
            );
            await client.query('ROLLBACK');
            res.set('Cache-Control', 'no-store');
            return res.json({
                success: true,
                data: {
                    existingCall: true,
                    state_version: active.rows[0].state_version,
                    activeCall: {
                        ...active.rows[0],
                        participants: activeCallParticipants.rows
                    }
                }
            });
        }
        const calleeUids = memberUids.filter(uid => uid !== req.firebaseUid);
        const caller = await getMember(conversationId, req.firebaseUid, client);
        const callees = await Promise.all(calleeUids.map(async firebaseUid => ({
            firebaseUid,
            member: await getMember(conversationId, firebaseUid, client)
        })));
        if (!caller || !callees.length || callees.some(({ member }) => !member)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_MEMBERS_UNAVAILABLE',
                message: 'Conversation members could not be loaded.'
            });
        }
        callId = randomUUID();
        const callerName = caller.display_name || caller.email || 'Unknown';
        const firstCallee = callees[0];
        const liveKit = getLiveKitConfig();
        const liveKitUrl = liveKit.serverUrl;
        const liveKitApiKey = liveKit.apiKey;
        const liveKitApiSecret = liveKit.apiSecret;

        if (!liveKit.configured) {
            await client.query('ROLLBACK');
            return res.status(503).json({
                success: false,
                code: 'LIVEKIT_NOT_CONFIGURED',
                message: 'Calling is temporarily unavailable.'
            });
        }

        const roomServiceUrl = getLiveKitRoomServiceUrl(liveKitUrl);

        roomService = new RoomServiceClient(
            roomServiceUrl,
            liveKitApiKey,
            liveKitApiSecret
        );
        try {
            await roomService.createRoom({
                name: callId,
                emptyTimeout: CALL_RING_DURATION_SECONDS,
                maxParticipants: MAX_CALL_PARTICIPANTS
            });
            roomProvisioned = true;
        } catch (roomError) {
            await client.query('ROLLBACK');
            console.error('Unable to create LiveKit call room:', {
                callId,
                errorName: roomError.name,
                message: roomError.message
            });
            return res.status(502).json({
                success: false,
                code: 'LIVEKIT_ROOM_CREATE_FAILED',
                message: 'Unable to prepare the call room. Please try again.'
            });
        }

        const callResult = await client.query(
            `INSERT INTO message_calls (
                call_id, conversation_id, caller_uid, caller_name,
                callee_uid, callee_name, call_type, status,
                room_name, room_url,
                created_at, ring_expires_at, expires_at
             ) VALUES (
                $1::uuid, $2::uuid, $3, $4, $5, $6, $7, 'ringing',
                $8, $9,
                     NOW(), NOW() + ($10 * INTERVAL '1 second'), NOW() + INTERVAL '24 hours'
             )
             RETURNING call_id, conversation_id::text AS conversation_id,
                       caller_uid, caller_name, callee_uid, callee_name,
                       call_type, status, created_at, accepted_at, ended_at,
                       ended_by_uid, ring_expires_at, state_version`,
            [
                callId,
                conversationId,
                req.firebaseUid,
                callerName,
                firstCallee.firebaseUid,
                firstCallee.member.display_name || firstCallee.member.email || 'Unknown',
                callType,
                callId,
                liveKitUrl,
                CALL_RING_DURATION_SECONDS
            ]
        );
        const call = callResult.rows[0];
        const participantsToInsert = [
            {
                firebaseUid: req.firebaseUid,
                displayName: callerName,
                status: 'accepted'
            },
            ...callees.map(({ firebaseUid, member }) => ({
                firebaseUid,
                displayName: member.display_name || member.email || 'Unknown',
                status: 'ringing'
            }))
        ];
        for (const participant of participantsToInsert) {
            await client.query(
                `INSERT INTO message_call_participants (
                    call_id, firebase_uid, display_name, status,
                    invited_by_uid, invited_at, accepted_at
                 ) VALUES ($1::uuid, $2, $3, $4, $5, NOW(),
                           CASE WHEN $4 = 'accepted' THEN NOW() ELSE NULL END)`,
                [
                    callId,
                    participant.firebaseUid,
                    participant.displayName,
                    participant.status,
                    req.firebaseUid
                ]
            );
            await client.query(
                `INSERT INTO message_call_reads (call_id, firebase_uid, seen_at)
                 VALUES ($1::uuid, $2, $3)
                 ON CONFLICT (call_id, firebase_uid)
                 DO UPDATE SET seen_at = EXCLUDED.seen_at`,
                [callId, participant.firebaseUid, participant.firebaseUid === req.firebaseUid ? new Date() : null]
            );
        }
        const stateVersionResult = await client.query(
            'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        call.state_version = stateVersionResult.rows[0].state_version;
        await client.query('COMMIT');
        const participants = await getCallParticipants(callId);
        const callWithParticipants = {
            ...call,
            conversation_type: conversation.conversation_type,
            participants
        };
        for (const callee of callees) {
            queueCallNotification(
                callee.firebaseUid,
                callWithParticipants,
                'Incoming call',
                `${callerName} is calling you`
            );
        }
        await emitCallState(callId);
        await emitCallSignalToParticipants(
            callWithParticipants,
            'call:invite',
            callWithParticipants
        );
        res.set('Cache-Control', 'no-store');
        return res.status(201).json({
            success: true,
            data: {
                call: {
                    ...call,
                    peer_name: call.callee_name,
                    peer_uid: callees[0].firebaseUid,
                    participants
                }
            }
        });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        if (roomProvisioned && roomService && callId) {
            await roomService.deleteRoom(callId).catch(cleanupError => {
                console.error('Unable to delete LiveKit room after call creation failed:', {
                    callId,
                    message: cleanupError.message
                });
            });
        }
        return responseError(res, error, 'Start message call');
    } finally {
        client?.release();
    }
};

const inviteCallParticipants = async (req, res) => {
    const conversationId = req.params.conversationId;
    const callId = req.params.callId;
    const projectId = req.body?.projectId;
    const requestedUids = Array.isArray(req.body?.participantFirebaseUids)
        ? [...new Set(req.body.participantFirebaseUids.filter(uid =>
            typeof uid === 'string' && uid.trim() && uid.length <= 128
        ).map(uid => uid.trim()))]
        : [];
    if (!callIdPattern.test(conversationId || '') || !callIdPattern.test(callId || '') ||
        !projectIdPattern.test(projectId || '') ||
        !requestedUids.length || requestedUids.length > 3) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_INVITE',
            message: 'Choose one to three project members to invite.'
        });
    }

    let client;
    try {
        await sweepExpiredMessageCalls(conversationId);
        client = await pool.connect();
        await client.query('BEGIN');
        const conversation = await getConversation(conversationId, req.firebaseUid, client);
        if (!conversation || !['direct', 'group'].includes(conversation.conversation_type)) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.'
            });
        }
        const callResult = await client.query(
            `SELECT call_id, conversation_id::text AS conversation_id,
                    caller_uid, caller_name, callee_uid, callee_name,
                    call_type, status, expires_at, state_version
             FROM message_calls
             WHERE call_id = $1::uuid AND conversation_id = $2::uuid
             FOR UPDATE`,
            [callId, conversation.conversation_id]
        );
        const call = callResult.rows[0];
        if (!call || call.caller_uid !== req.firebaseUid ||
            !['ringing', 'accepted'].includes(call.status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE', message: 'Only the caller can invite members to an active call.'
            });
        }
        const projectAccess = await client.query(
            `SELECT 1 FROM projects p
             WHERE p.project_id = $1
               AND (p.creator_firebase_uid = $2 OR EXISTS (
                   SELECT 1 FROM project_invitations i
                   WHERE i.project_id = p.project_id
                     AND i.invited_firebase_uid = $2 AND i.status = 'accepted'
               ))`,
            [projectId, req.firebaseUid]
        );
        if (!projectAccess.rowCount) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false, code: 'CALL_PROJECT_ACCESS_DENIED',
                message: 'You do not have access to this project.'
            });
        }
        const invitedMembers = await client.query(
            `SELECT candidates.firebase_uid,
                    COALESCE(profile.full_name, invitation.invited_name, profile.email, 'Project member') AS display_name
             FROM unnest($2::text[]) AS candidates(firebase_uid)
             JOIN projects p ON p.project_id = $1
             LEFT JOIN user_profiles profile ON profile.firebase_uid = candidates.firebase_uid
             LEFT JOIN LATERAL (
                 SELECT invited_name
                 FROM project_invitations
                 WHERE project_id = p.project_id
                   AND invited_firebase_uid = candidates.firebase_uid
                   AND status = 'accepted'
                 ORDER BY created_at DESC
                 LIMIT 1
             ) invitation ON TRUE
             WHERE candidates.firebase_uid <> $3
               AND (p.creator_firebase_uid = candidates.firebase_uid OR EXISTS (
                   SELECT 1 FROM project_invitations i
                   WHERE i.project_id = p.project_id
                     AND i.invited_firebase_uid = candidates.firebase_uid
                     AND i.status = 'accepted'
               ))`,
            [projectId, requestedUids, req.firebaseUid]
        );
        if (invitedMembers.rowCount !== requestedUids.length) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_INVITEE_NOT_IN_PROJECT',
                message: 'Every invitee must be an accepted member of the selected project.'
            });
        }
        const activeCount = await client.query(
            `SELECT COUNT(*)::integer AS count
             FROM message_call_participants
             WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
            [callId]
        );
        const existingActiveInvitees = await client.query(
            `SELECT COUNT(*)::integer AS count
             FROM message_call_participants
             WHERE call_id = $1::uuid
               AND firebase_uid = ANY($2::text[])
               AND status IN ('ringing', 'accepted')`,
            [callId, invitedMembers.rows.map(member => member.firebase_uid)]
        );
        const newInviteCount = invitedMembers.rowCount - existingActiveInvitees.rows[0].count;
        if (activeCount.rows[0].count + newInviteCount > MAX_CALL_PARTICIPANTS) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_PARTICIPANT_LIMIT',
                message: `Calls can have up to ${MAX_CALL_PARTICIPANTS} participants.`
            });
        }
        const invited = [];
        for (const member of invitedMembers.rows) {
            const inserted = await client.query(
                `INSERT INTO message_call_participants (
                    call_id, firebase_uid, display_name, status, invited_by_uid, invited_at
                 ) VALUES ($1::uuid, $2, $3, 'ringing', $4, NOW())
                 ON CONFLICT (call_id, firebase_uid) DO UPDATE
                 SET display_name = EXCLUDED.display_name, status = 'ringing',
                     invited_by_uid = EXCLUDED.invited_by_uid, invited_at = NOW(),
                     accepted_at = NULL, left_at = NULL
                 WHERE message_call_participants.status IN ('declined', 'missed', 'left')
                 RETURNING firebase_uid, display_name, status, invited_at, accepted_at, left_at`,
                [callId, member.firebase_uid, member.display_name, req.firebaseUid]
            );
            if (inserted.rowCount) {
                invited.push(inserted.rows[0]);
                await client.query(
                    `INSERT INTO message_call_reads (call_id, firebase_uid, seen_at)
                     VALUES ($1::uuid, $2, NULL)
                     ON CONFLICT (call_id, firebase_uid)
                     DO UPDATE SET seen_at = NULL`,
                    [callId, member.firebase_uid]
                );
            }
        }
        const stateVersionResult = await client.query(
            'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        call.state_version = stateVersionResult.rows[0].state_version;
        await client.query('COMMIT');
        await emitCallState(callId);
        for (const member of invited) {
            queueCallNotification(
                member.firebase_uid,
                {
                    ...call,
                    callee_uid: member.firebase_uid,
                    callee_name: member.display_name
                },
                'Call invitation',
                `${call.caller_name} invited you to an ${call.call_type} call`
            );
        }
        return res.status(200).json({
            success: true,
            data: { invited, state_version: call.state_version }
        });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Invite call participants');
    } finally {
        client?.release();
    }
};

const joinInvitedCall = async (req, res) => {
    const callId = req.params.callId;
    const conversationId = req.params.conversationId;
    if (!callIdPattern.test(callId || '') || !callIdPattern.test(conversationId || '')) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_ID', message: 'The call identifier is not valid.'
        });
    }
    let client;
    try {
        await sweepExpiredMessageCalls(conversationId);
        client = await pool.connect();
        await client.query('BEGIN');
        const conversation = await getConversation(conversationId, req.firebaseUid, client);
        if (!conversation) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CONVERSATION_NOT_FOUND',
                message: 'Conversation not found.'
            });
        }
        if (conversation.conversation_type !== 'group') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false, code: 'CALL_JOIN_GROUP_ONLY',
                message: 'Joining an ongoing call is only available in group conversations.'
            });
        }

        const callResult = await client.query(
            `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                    'group'::text AS conversation_type,
                    call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                    call.call_type, call.status, call.ended_at, call.ring_expires_at,
                    (call.ring_expires_at <= NOW()) AS ring_expired,
                    call.state_version
             FROM message_calls call
             WHERE call.call_id = $1::uuid
               AND call.conversation_id = $2::uuid
             FOR UPDATE`,
            [callId, conversationId]
        );
        const call = callResult.rows[0];
        const ringExpired = call?.status === 'ringing' && call.ring_expired;
        if (ringExpired) {
            await client.query(
                `UPDATE message_calls
                 SET status = 'missed', ended_at = COALESCE(ended_at, NOW())
                 WHERE call_id = $1::uuid AND status = 'ringing'`,
                [callId]
            );
            await client.query(
                `UPDATE message_call_participants
                 SET status = 'missed', left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid AND status = 'ringing'`,
                [callId]
            );
            await client.query('COMMIT');
            await emitCallState(callId, 'call:updated');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'This group call has already ended.'
            });
        }
        if (!call || call.ended_at || !['ringing', 'accepted'].includes(call.status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'This group call has already ended.'
            });
        }

        const inviteExpiry = await client.query(
                `SELECT invited_at, status,
                    invited_at + ($3 * INTERVAL '1 second') <= NOW() AS invite_expired
             FROM message_call_participants
             WHERE call_id = $1::uuid
               AND firebase_uid = $2`,
                [callId, req.firebaseUid, CALL_RING_DURATION_SECONDS]
        );

        const existingInvite = inviteExpiry.rows[0];

        if (
            existingInvite?.status === 'ringing' && existingInvite.invite_expired
        ) {
            await client.query(
                `UPDATE message_call_participants
                 SET status = 'missed',
                     left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid
                   AND firebase_uid = $2
                   AND status = 'ringing'`,
                [callId, req.firebaseUid]
            );

            const stateVersionResult = await client.query(
                'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
                [callId]
            );
            call.state_version = stateVersionResult.rows[0].state_version;

            await client.query('COMMIT');
            await emitCallState(callId);

            return res.status(409).json({
                success: false,
                code: 'CALL_INVITE_EXPIRED',
                message: 'This call invitation has expired.',
                data: { state_version: call.state_version }
            });
        }

        const participantStatsResult = await client.query(
            `SELECT
                 COUNT(*) FILTER (WHERE status = 'accepted')::integer AS total_accepted,
                 COUNT(*) FILTER (WHERE firebase_uid <> $2 AND status = 'accepted')::integer AS other_accepted,
                 MAX(CASE WHEN firebase_uid = $2 THEN status ELSE NULL END) AS self_status
             FROM message_call_participants
             WHERE call_id = $1::uuid`,
            [callId, req.firebaseUid]
        );
        const participantStats = participantStatsResult.rows[0] || {
            total_accepted: 0,
            other_accepted: 0,
            self_status: null
        };
        if (participantStats.other_accepted < 1) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'No active participants remain on this group call.'
            });
        }
        if (
            participantStats.self_status !== 'accepted' &&
            participantStats.total_accepted >= MAX_CALL_PARTICIPANTS
        ) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_PARTICIPANT_LIMIT',
                message: `Group calls can have up to ${MAX_CALL_PARTICIPANTS} participants.`
            });
        }

        const memberResult = await client.query(
            `SELECT email, display_name FROM message_conversation_members
             WHERE conversation_id = $1::uuid AND firebase_uid = $2`,
            [conversationId, req.firebaseUid]
        );
        const member = memberResult.rows[0];
        const displayName = member?.display_name || member?.email || 'Project member';

        await client.query(
            `INSERT INTO message_call_participants (
                 call_id, firebase_uid, display_name, status, invited_by_uid,
                 invited_at, accepted_at, left_at
             ) VALUES ($1::uuid, $2, $3, 'accepted', $4, NOW(), NOW(), NULL)
             ON CONFLICT (call_id, firebase_uid) DO UPDATE
             SET display_name = COALESCE(NULLIF(message_call_participants.display_name, ''), EXCLUDED.display_name),
                 status = 'accepted',
                 accepted_at = COALESCE(message_call_participants.accepted_at, NOW()),
                 left_at = NULL`,
            [callId, req.firebaseUid, displayName, call.caller_uid]
        );
        await client.query(
            `UPDATE message_calls
             SET status = 'accepted', accepted_at = COALESCE(accepted_at, NOW())
             WHERE call_id = $1::uuid AND status = 'ringing'`,
            [callId]
        );
        await client.query(
            `INSERT INTO message_call_reads (call_id, firebase_uid, seen_at)
             VALUES ($1::uuid, $2, NOW())
             ON CONFLICT (call_id, firebase_uid)
             DO UPDATE SET seen_at = COALESCE(message_call_reads.seen_at, NOW())`,
            [callId, req.firebaseUid]
        );
        const participants = await client.query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [callId]
        );
        const stateVersionResult = await client.query(
            'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        call.state_version = stateVersionResult.rows[0].state_version;
        await client.query('COMMIT');

        const acceptedCall = {
            ...call,
            status: 'accepted',
            participants: participants.rows
        };
        await emitCallState(callId);
        participants.rows
            .filter(participant => participant.firebase_uid !== req.firebaseUid && participant.status === 'accepted')
            .forEach(participant => emitCallSignalToUser(
                participant.firebase_uid,
                'call:accept',
                acceptedCall,
                { acceptedByUid: req.firebaseUid }
            ));
        res.set('Cache-Control', 'no-store');
        return res.json({
            success: true,
            data: {
                call: toPublicCall(acceptedCall),
                participants: participants.rows
            }
        });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Join invited call');
    } finally {
        client?.release();
    }
};

const declineInvitedCall = async (req, res) => {
    const callId = req.params.callId;
    if (!callIdPattern.test(callId || '')) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_ID', message: 'The call identifier is not valid.'
        });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        const callResult = await client.query(
            `SELECT call_id, conversation_id::text AS conversation_id,
                    caller_uid, caller_name, callee_uid, callee_name,
                    call_type, status, ring_expires_at, state_version
             FROM message_calls
             WHERE call_id = $1::uuid
             FOR UPDATE`,
            [callId]
        );

        const call = callResult.rows[0];

        if (!call) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                code: 'CALL_INVITE_NOT_FOUND',
                message: 'This call invitation is no longer available.'
            });
        }

        const existingParticipant = await client.query(
            `SELECT status
             FROM message_call_participants
             WHERE call_id = $1::uuid AND firebase_uid = $2`,
            [callId, req.firebaseUid]
        );
        if (existingParticipant.rows[0]?.status === 'declined') {
            return respondWithCurrentCallState(client, res, call);
        }

        if (!['ringing', 'accepted'].includes(call.status)) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                code: 'CALL_INVITE_NOT_FOUND',
                message: 'This call invitation is no longer available.'
            });
        }

        const participantResult = await client.query(
            `UPDATE message_call_participants
             SET status = 'declined', left_at = NOW()
             WHERE call_id = $1::uuid
               AND firebase_uid = $2
               AND status = 'ringing'
             RETURNING firebase_uid`,
            [callId, req.firebaseUid]
        );

        if (!participantResult.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                code: 'CALL_INVITE_NOT_FOUND',
                message: 'This call invitation is no longer available.'
            });
        }

        const remainingInvitees = await client.query(
            `SELECT COUNT(*)::integer AS count
             FROM message_call_participants
             WHERE call_id = $1::uuid
               AND status = 'ringing'`,
            [callId]
        );

        let updatedStatus = call.status;

        if (call.status === 'ringing' && remainingInvitees.rows[0].count === 0) {
            await client.query(
                `UPDATE message_calls
                 SET status = 'declined',
                     ended_at = COALESCE(ended_at, NOW()),
                     ended_by_uid = $2
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId, req.firebaseUid]
            );
            updatedStatus = 'declined';
        }

        await client.query(
            `UPDATE message_call_reads
             SET seen_at = COALESCE(seen_at, NOW())
             WHERE call_id = $1::uuid
               AND firebase_uid = $2`,
            [callId, req.firebaseUid]
        );

        const participants = await client.query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [callId]
        );

        const stateVersionResult = await client.query(
            'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        call.state_version = stateVersionResult.rows[0].state_version;

        await client.query('COMMIT');

        const updatedCall = {
            ...call,
            status: updatedStatus,
            participants: participants.rows
        };

        emitCallSignalToUser(
            call.caller_uid,
            'call:decline',
            {
                ...updatedCall,
                call_id: callId,
                callee_uid: req.firebaseUid
            },
            { declinedByUid: req.firebaseUid }
        );

        await emitCallState(callId);

        return res.json({ success: true, data: { state_version: call.state_version } });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Decline invited call');
    } finally {
        client?.release();
    }
};

const leaveCall = async (req, res) => {
    const callId = req.params.callId;
    if (!callIdPattern.test(callId || '')) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_ID', message: 'The call identifier is not valid.'
        });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const callResult = await client.query(
            `SELECT call.call_id, call.status, call.state_version, conversation.conversation_type
             FROM message_calls call
             JOIN message_conversations conversation
               ON conversation.conversation_id = call.conversation_id
             WHERE call.call_id = $1::uuid
             FOR UPDATE OF call`,
            [callId]
        );
        const call = callResult.rows[0];
        if (!call) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CALL_NOT_FOUND',
                message: 'This call is no longer available.'
            });
        }
        const participantResult = await client.query(
            `SELECT status
             FROM message_call_participants
             WHERE call_id = $1::uuid AND firebase_uid = $2
             FOR UPDATE`,
            [callId, req.firebaseUid]
        );
        const participant = participantResult.rows[0];
        if (!participant) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false, code: 'CALL_ACCESS_DENIED',
                message: 'You are not a participant in this call.'
            });
        }
        if (participant.status === 'left') {
            return respondWithCurrentCallState(client, res, call);
        }
        if (!['ringing', 'accepted'].includes(call.status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'This call has already ended.'
            });
        }
        await client.query(
            `UPDATE message_call_participants
             SET status = 'left', left_at = NOW()
             WHERE call_id = $1::uuid AND firebase_uid = $2`,
            [callId, req.firebaseUid]
        );
        const remainingAccepted = await client.query(
            `SELECT COUNT(*)::integer AS count
             FROM message_call_participants
             WHERE call_id = $1::uuid
               AND status = 'accepted'`,
            [callId]
        );
        let updatedStatus = call.status;
        if (remainingAccepted.rows[0].count === 0) {
            updatedStatus = 'ended';
            await client.query(
                `UPDATE message_calls
                 SET status = 'ended', ended_at = NOW(), ended_by_uid = $2
                 WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                [callId, req.firebaseUid]
            );
            await client.query(
                `UPDATE message_call_participants
                 SET status = CASE WHEN status = 'ringing' THEN 'missed' ELSE status END,
                     left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid AND status = 'ringing'`,
                [callId]
            );
        }
        const participants = await client.query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [callId]
        );
        const stateVersionResult = await client.query(
            'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        call.state_version = stateVersionResult.rows[0].state_version;
        await client.query('COMMIT');
        const updatedCall = {
            ...call,
            status: updatedStatus,
            participants: participants.rows
        };
        await emitCallState(callId);
        return res.json({
            success: true,
            data: {
                status: updatedStatus,
                state_version: call.state_version,
                participants: participants.rows
            }
        });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Leave message call');
    } finally {
        client?.release();
    }
};

const updateCall = async (req, res) => {
    const callId = req.params.callId;
    const action = req.params.action;
    const allowedActions = ['accept', 'decline', 'cancel', 'end', 'missed'];
    if (!callIdPattern.test(callId || '') || !allowedActions.includes(action)) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_ACTION',
            message: 'The call action is not valid.'
        });
    }

    let client;
    try {
        const callConversationResult = await query(
            'SELECT conversation_id::text AS conversation_id FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        if (callConversationResult.rows[0]) {
            await sweepExpiredMessageCalls(callConversationResult.rows[0].conversation_id);
        }
        client = await pool.connect();
        await client.query('BEGIN');
        const callResult = await client.query(
            `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                    conversation.conversation_type,
                    call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                    call.call_type, call.status, call.created_at, call.accepted_at,
                    call.ended_at, call.ended_by_uid, call.ring_expires_at,
                    (call.ring_expires_at <= NOW()) AS ring_expired,
                    call.state_version
             FROM message_calls call
             JOIN message_conversations conversation
               ON conversation.conversation_id = call.conversation_id
             WHERE call.call_id = $1::uuid
             FOR UPDATE OF call`,
            [callId]
        );
        const call = callResult.rows[0];
        if (!call) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CALL_NOT_FOUND',
                message: 'This call is no longer available.'
            });
        }

        const participantResult = await client.query(
            `SELECT firebase_uid, status
             FROM message_call_participants
             WHERE call_id = $1::uuid AND firebase_uid = $2
             FOR UPDATE`,
            [callId, req.firebaseUid]
        );
        const participant = participantResult.rows[0];

        if (
            action === 'accept' &&
            call.status === 'ringing' &&
            call.ring_expired
        ) {
            await client.query(
                `UPDATE message_calls
                 SET status = 'missed',
                     ended_at = COALESCE(ended_at, NOW())
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId]
            );

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'missed',
                     left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId]
            );

            const stateVersionResult = await client.query(
                'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
                [callId]
            );
            call.state_version = stateVersionResult.rows[0].state_version;

            await client.query('COMMIT');
            await emitCallState(callId);

            return res.status(409).json({
                success: false,
                code: 'CALL_EXPIRED',
                message: 'This call has expired. Please start a new call.',
                data: { state_version: call.state_version }
            });
        }

        if (!participant) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false, code: 'CALL_ACCESS_DENIED',
                message: 'You are not a participant in this call.'
            });
        }

        if (action === 'decline' && participant.status === 'declined') {
            return respondWithCurrentCallState(client, res, call);
        }

        if (
            action === 'accept' &&
            participant.status === 'accepted'
        ) {
            return respondWithCurrentCallState(client, res, call);
        }
        if (action === 'end' && participant.status === 'left') {
            return respondWithCurrentCallState(client, res, call);
        }

        if (action === 'accept') {
            if (!['ringing', 'accepted'].includes(call.status) ||
                !['ringing', 'accepted'].includes(participant.status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_NOT_ACTIVE',
                    message: 'This call invitation is no longer available.'
                });
            }

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'accepted',
                     accepted_at = COALESCE(accepted_at, NOW()),
                     left_at = NULL
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );

            await client.query(
                `UPDATE message_calls
                 SET status = 'accepted',
                     accepted_at = COALESCE(accepted_at, NOW())
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId]
            );

            await client.query(
                `UPDATE message_call_reads
                 SET seen_at = COALESCE(seen_at, NOW())
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
        } else if (action === 'missed') {
            if (call.status !== 'ringing') {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    code: 'CALL_NOT_RINGING',
                    message: 'This call is no longer ringing.'
                });
            }

            const expiryCheck = await client.query(
                `SELECT ring_expires_at <= NOW() AS expired,
                        GREATEST(
                            150,
                            CEIL(EXTRACT(EPOCH FROM (ring_expires_at - NOW())) * 1000)
                        )::integer AS retry_after_ms
                 FROM message_calls
                 WHERE call_id = $1::uuid`,
                [callId]
            );
            const expiry = expiryCheck.rows[0];
            if (!expiry?.expired) {
                await client.query('ROLLBACK');
                const retryAfterMs = Number(expiry?.retry_after_ms) || 1000;
                res.set('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
                return res.status(202).json({
                    success: false,
                    code: 'CALL_NOT_EXPIRED',
                    message: 'This call has not finished ringing.',
                    data: {
                        retry_after_ms: retryAfterMs,
                        state_version: call.state_version
                    }
                });
            }

            await client.query(
                `UPDATE message_calls
                 SET status = 'missed',
                     ended_at = COALESCE(ended_at, NOW()),
                     ended_by_uid = COALESCE(ended_by_uid, $2)
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId, req.firebaseUid]
            );

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'missed',
                     left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid
                   AND status = 'ringing'`,
                [callId]
            );

            await client.query(
                `UPDATE message_call_reads
                 SET seen_at = COALESCE(seen_at, NOW())
                 WHERE call_id = $1::uuid
                   AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
        } else if (action === 'decline') {
            if (participant.status !== 'ringing' ||
                !['ringing', 'accepted'].includes(call.status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_NOT_ACTIVE',
                    message: 'This call invitation is no longer available.'
                });
            }

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'declined', left_at = NOW()
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );

            const remainingInvitees = await client.query(
                `SELECT COUNT(*)::integer AS count
                 FROM message_call_participants
                 WHERE call_id = $1::uuid AND status = 'ringing'`,
                [callId]
            );

            if (call.status === 'ringing' && remainingInvitees.rows[0].count === 0) {
                await client.query(
                    `UPDATE message_calls
                     SET status = 'declined',
                         ended_at = COALESCE(ended_at, NOW()),
                         ended_by_uid = $2
                     WHERE call_id = $1::uuid AND status = 'ringing'`,
                    [callId, req.firebaseUid]
                );
            }

            await client.query(
                `UPDATE message_call_reads
                 SET seen_at = COALESCE(seen_at, NOW())
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
        } else if (action === 'cancel') {
            if (call.caller_uid !== req.firebaseUid ||
                !['ringing', 'accepted'].includes(call.status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_CANNOT_BE_CANCELLED',
                    message: 'Only the caller can cancel an active call.'
                });
            }

            await client.query(
                `UPDATE message_calls
                 SET status = 'ended',
                     ended_at = COALESCE(ended_at, NOW()),
                     ended_by_uid = $2
                 WHERE call_id = $1::uuid`,
                [callId, req.firebaseUid]
            );

            await client.query(
                `UPDATE message_call_participants
                 SET status = CASE
                         WHEN status = 'ringing' THEN 'missed'
                         ELSE 'left'
                     END,
                     left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid
                   AND status IN ('ringing', 'accepted')`,
                [callId]
            );
        } else if (action === 'end') {
            if (participant.status !== 'accepted' ||
                !['ringing', 'accepted'].includes(call.status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_CANNOT_BE_ENDED',
                    message: 'You are not an active participant in this call.'
                });
            }

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'left', left_at = NOW()
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );

            const remainingAccepted = await client.query(
                `SELECT COUNT(*)::integer AS count
                 FROM message_call_participants
                 WHERE call_id = $1::uuid AND status = 'accepted'`,
                [callId]
            );

            if (remainingAccepted.rows[0].count === 0) {
                await client.query(
                    `UPDATE message_calls
                     SET status = 'ended',
                         ended_at = COALESCE(ended_at, NOW()),
                         ended_by_uid = $2
                     WHERE call_id = $1::uuid
                       AND status IN ('ringing', 'accepted')`,
                    [callId, req.firebaseUid]
                );

                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'missed', left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid AND status = 'ringing'`,
                    [callId]
                );
            }
        }

        const updatedResult = await client.query(
            `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                    conversation.conversation_type,
                    call.caller_uid, call.caller_name, call.callee_uid, call.callee_name,
                    call.call_type, call.status, call.state_version, call.created_at,
                    call.accepted_at, call.ended_at, call.ended_by_uid, call.ring_expires_at
             FROM message_calls call
             JOIN message_conversations conversation
               ON conversation.conversation_id = call.conversation_id
             WHERE call.call_id = $1::uuid`,
            [callId]
        );

        const participantsResult = await client.query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [callId]
        );

        await client.query('COMMIT');

        const updatedCall = {
            ...updatedResult.rows[0],
            participants: participantsResult.rows
        };

        await emitCallState(callId);

        if (action === 'accept') {
            await emitCallSignalToParticipants(
                updatedCall,
                'call:accept',
                updatedCall,
                { acceptedByUid: req.firebaseUid }
            );
        } else if (action === 'decline') {
            emitCallSignalToUser(
                call.caller_uid,
                'call:decline',
                updatedCall,
                { declinedByUid: req.firebaseUid }
            );
        } else if (action === 'cancel') {
            await emitCallSignalToParticipants(
                updatedCall,
                'call:cancel',
                updatedCall,
                { cancelledByUid: req.firebaseUid }
            );
        } else if (action === 'end') {
            await emitCallSignalToParticipants(
                updatedCall,
                'call:end',
                updatedCall,
                { endedByUid: req.firebaseUid }
            );
        }

        return res.json({
            success: true,
            data: {
                call: toPublicCall(updatedCall),
                participants: participantsResult.rows
            }
        });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Update message call');
    } finally {
        client?.release();
    }
};

module.exports = {
    getCallHistory,
    markCallHistoryRead,
    getUserCallHistory,
    getActiveCalls,
    startCall,
    updateCall,
    inviteCallParticipants,
    joinInvitedCall,
    declineInvitedCall,
    leaveCall,
    sweepExpiredMessageCalls
};
