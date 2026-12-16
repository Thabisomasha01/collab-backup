const { randomUUID } = require('node:crypto');
const { pool, query } = require('../config/db');
const {
    emitToCallParticipants,
    emitCallSignalToUser,
    emitCallSignalToParticipants,
    emitToUser,
    hasConnectedCallParticipants
} = require('../realtime/messageSocket');
const { getConversation } = require('./messageController');
const { sendPushNotification } = require('../services/pushNotificationService');
const {
    CALL_RING_DURATION_SECONDS,
    MAX_CALL_PARTICIPANTS
} = require('../config/messageCallConfig');

const callIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const staleCallGracePeriodMs = 60_000;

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

const emitCallParticipantsUpdate = async callId => {
    try {
        const participants = await getCallParticipants(callId);
        const callResult = await query(
            'SELECT status FROM message_calls WHERE call_id = $1::uuid',
            [callId]
        );
        const payload = { call_id: callId, call_status: callResult.rows[0]?.status, participants };
        participants.forEach(participant =>
            emitToUser(participant.firebase_uid, 'call:participant-updated', payload)
        );
    } catch (error) {
        console.error('Unable to broadcast call participant state after lifecycle update.', {
            callId,
            errorName: error.name,
            message: error.message
        });
    }
};

const getMember = async (conversationId, firebaseUid) => {
    const result = await query(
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
    created_at: call.created_at,
    accepted_at: call.accepted_at,
    ended_at: call.ended_at,
    ended_by_uid: call.ended_by_uid,
    ring_expires_at: call.ring_expires_at
});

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

            const callResult = await client.query(
                `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                        conversation.conversation_type, call.caller_uid, call.caller_name,
                        call.callee_uid, call.callee_name, call.call_type, call.status,
                        call.created_at, call.accepted_at, call.ended_at, call.ended_by_uid,
                        call.ring_expires_at
                 FROM message_calls call
                 JOIN message_conversations conversation
                   ON conversation.conversation_id = call.conversation_id
                 WHERE call.call_id = $1::uuid`,
                [expiredCall.call_id]
            );
            const participants = await client.query(
                `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
                 FROM message_call_participants
                 WHERE call_id = $1::uuid
                 ORDER BY invited_at, display_name`,
                [expiredCall.call_id]
            );
            if (callResult.rows[0]) {
                changedCalls.push({
                    ...callResult.rows[0],
                    participants: participants.rows
                });
            }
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

    for (const call of changedCalls) {
        emitToCallParticipants(call, 'call:updated', { call });
        await emitCallParticipantsUpdate(call.call_id);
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
                                        calls.call_type, calls.status, calls.created_at, calls.accepted_at, calls.ended_at,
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
                    calls.call_type, calls.status, calls.created_at, calls.accepted_at,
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
            `SELECT call_id, caller_uid, caller_name, callee_uid, callee_name,
                    call_type, status, created_at
             FROM message_calls
             WHERE conversation_id = $1::uuid AND status IN ('ringing', 'accepted')
               AND CASE WHEN status = 'ringing' THEN ring_expires_at ELSE expires_at END > NOW()
             LIMIT 1`,
            [conversationId]
        );
        if (active.rowCount) {
            const staleCall = active.rows[0];
            const isOldEnough = Date.now() - new Date(staleCall.created_at).getTime() > staleCallGracePeriodMs;
            if (!isOldEnough || hasConnectedCallParticipants(staleCall.call_id)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_ALREADY_ACTIVE',
                    message: 'There is already an active call in this conversation.'
                });
            }
            const staleStatus = staleCall.status === 'ringing' ? 'missed' : 'ended';
            await client.query(
                `UPDATE message_calls
                 SET status = $2, ended_at = NOW(), ended_by_uid = $3
                 WHERE call_id = $1::uuid`,
                [staleCall.call_id, staleStatus, req.firebaseUid]
            );
            await client.query(
                `UPDATE message_call_participants
                 SET status = CASE
                         WHEN status = 'ringing' AND $2 = 'missed' THEN 'missed'
                         ELSE 'left'
                     END,
                     left_at = NOW()
                 WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                [staleCall.call_id, staleStatus]
            );
            staleCall.status = staleStatus;
            staleCall.ended_by_uid = req.firebaseUid;
        }
        const calleeUids = memberUids.filter(uid => uid !== req.firebaseUid);
        const caller = await getMember(conversationId, req.firebaseUid);
        const callees = await Promise.all(calleeUids.map(async firebaseUid => ({
            firebaseUid,
            member: await getMember(conversationId, firebaseUid)
        })));
        if (!caller || !callees.length || callees.some(({ member }) => !member)) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CONVERSATION_MEMBERS_UNAVAILABLE',
                message: 'Conversation members could not be verified.'
            });
        }
        const callId = randomUUID();
        const timing = await client.query(
            `INSERT INTO message_calls (
                call_id, conversation_id, caller_uid, caller_name, callee_uid,
                callee_name, call_type, status, daily_room_name, daily_room_url,
                expires_at, ring_expires_at
             ) VALUES (
                $1::uuid, $2::uuid, $3, $4, $5, $6, $7, 'ringing',
                '', '', 'infinity'::timestamptz,
                NOW() + ($8 * INTERVAL '1 second')
             )
             RETURNING created_at, ring_expires_at`,
            [
                callId, conversationId, req.firebaseUid,
                caller.display_name || caller.email || 'Project member',
                callees[0].firebaseUid,
                callees[0].member.display_name || callees[0].member.email || 'Project member',
                callType,
                CALL_RING_DURATION_SECONDS
            ]
        );
        await client.query(
            `INSERT INTO message_call_participants (
                call_id, firebase_uid, display_name, status, invited_by_uid,
                invited_at, accepted_at
             ) VALUES
                ($1::uuid, $2, $3, 'accepted', $2, NOW(), NOW())`,
            [
                callId,
                req.firebaseUid,
                caller.display_name || caller.email || 'Project member'
            ]
        );
        for (const { firebaseUid, member } of callees) {
            await client.query(
                `INSERT INTO message_call_participants (
                    call_id, firebase_uid, display_name, status, invited_by_uid,
                    invited_at, accepted_at
                 ) VALUES ($1::uuid, $2, $3, 'ringing', $4, NOW(), NULL)`,
                [
                    callId,
                    firebaseUid,
                    member.display_name || member.email || 'Project member',
                    req.firebaseUid
                ]
            );
        }
        await client.query(
            `INSERT INTO message_call_reads (call_id, firebase_uid, seen_at)
             SELECT $1::uuid, member.firebase_uid,
                    CASE WHEN member.firebase_uid = $2 THEN NOW() ELSE NULL END
             FROM message_conversation_members member
             WHERE member.conversation_id = $3::uuid
             ON CONFLICT (call_id, firebase_uid) DO NOTHING`,
            [callId, req.firebaseUid, conversationId]
        );
        await client.query('COMMIT');
        if (active.rowCount) {
            const staleCall = active.rows[0];
            emitToCallParticipants(staleCall, 'call:updated', { call: staleCall });
            await emitCallParticipantsUpdate(staleCall.call_id);
        }
        const { created_at: createdAt, ring_expires_at: ringExpiresAt } = timing.rows[0];
        const call = {
            call_id: callId,
            conversation_id: conversationId,
            conversation_type: conversation.conversation_type,
            project_id: conversation.project_id,
            caller_uid: req.firebaseUid,
            caller_name: caller.display_name || caller.email || 'Project member',
            callee_uid: callees[0].firebaseUid,
            callee_name: callees[0].member.display_name || callees[0].member.email || 'Project member',
            call_type: callType,
            status: 'ringing',
            created_at: createdAt.toISOString(),
            ring_expires_at: ringExpiresAt instanceof Date ? ringExpiresAt.toISOString() : null
        };
        const participants = await getCallParticipants(callId);
        const callWithParticipants = { ...call, participants };
        for (const { firebaseUid, member } of callees) {
            emitCallSignalToUser(firebaseUid, 'call:invite', callWithParticipants);
            queueCallNotification(
                firebaseUid,
                {
                    ...call,
                    callee_uid: firebaseUid,
                    callee_name: member.display_name || member.email || 'Project member'
                },
                `${call.caller_name} is calling`,
                `Incoming ${callType} call`
            );
        }
        if (isGroup) {
            const participantUids = new Set([
                req.firebaseUid,
                ...callees.map(({ firebaseUid }) => firebaseUid)
            ]);
            participantUids.forEach(firebaseUid =>
                emitToUser(firebaseUid, 'call:updated', { call: callWithParticipants })
            );
        } else {
            emitToCallParticipants(callWithParticipants, 'call:updated', { call: callWithParticipants });
        }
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
                    call_type, status, expires_at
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
        await client.query('COMMIT');
        await emitCallParticipantsUpdate(callId);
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
            emitToUser(member.firebase_uid, 'call:updated', {
                call: {
                    ...call,
                    callee_uid: member.firebase_uid,
                    callee_name: member.display_name,
                    status: 'ringing',
                    added_participant: true,
                    participant_status: 'ringing',
                    participant_invited_at: member.invited_at
                }
            });
        }
        return res.status(200).json({ success: true, data: { invited } });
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
                    call.call_type, call.status, call.ended_at, call.ring_expires_at
             FROM message_calls call
             WHERE call.call_id = $1::uuid
               AND call.conversation_id = $2::uuid
             FOR UPDATE`,
            [callId, conversationId]
        );
        const call = callResult.rows[0];
        const ringExpired =
            call?.status === 'ringing' &&
            (!call.ring_expires_at || new Date(call.ring_expires_at).getTime() <= Date.now());
        if (!call || call.ended_at || !['ringing', 'accepted'].includes(call.status) || ringExpired) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'This group call has already ended.'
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
        await client.query('COMMIT');

        const acceptedCall = {
            ...call,
            status: 'accepted',
            participants: participants.rows
        };
        const participantUpdate = {
            call_id: callId,
            call_status: 'accepted',
            participants: participants.rows
        };
        emitToCallParticipants(acceptedCall, 'call:updated', { call: toPublicCall(acceptedCall) });
        participants.rows
            .filter(participant => participant.firebase_uid !== req.firebaseUid && participant.status === 'accepted')
            .forEach(participant => emitCallSignalToUser(
                participant.firebase_uid,
                'call:accept',
                acceptedCall,
                { acceptedByUid: req.firebaseUid }
            ));
        participants.rows.forEach(participant =>
            emitToUser(participant.firebase_uid, 'call:participant-updated', participantUpdate)
        );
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
    try {
        const result = await query(
            `UPDATE message_call_participants
             SET status = 'declined', left_at = NOW()
             WHERE call_id = $1::uuid AND firebase_uid = $2 AND status = 'ringing'
             RETURNING call_id`,
            [callId, req.firebaseUid]
        );
        if (!result.rowCount) {
            return res.status(404).json({
                success: false, code: 'CALL_INVITE_NOT_FOUND',
                message: 'This call invitation is no longer available.'
            });
        }
        await emitCallParticipantsUpdate(callId);
        const invitedCall = await query(
            `SELECT conversation_id::text AS conversation_id, caller_uid, caller_name,
                    call_type, ring_expires_at
             FROM message_calls WHERE call_id = $1::uuid`,
            [callId]
        );
        const call = invitedCall.rows[0];
        emitCallSignalToUser(call.caller_uid, 'call:decline', {
            ...call,
            call_id: callId,
            status: 'declined',
            callee_uid: req.firebaseUid
        }, { declinedByUid: req.firebaseUid });
        emitToUser(req.firebaseUid, 'call:updated', {
            call: {
                ...call,
                call_id: callId,
                callee_uid: req.firebaseUid,
                status: 'declined'
            }
        });
        return res.json({ success: true });
    } catch (error) {
        return responseError(res, error, 'Decline invited call');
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
            `SELECT call.call_id, call.status, conversation.conversation_type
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
        if (call.status !== 'accepted' || participant.status !== 'accepted') {
            await client.query('COMMIT');
            return res.json({ success: true });
        }
        await client.query(
            `UPDATE message_call_participants
             SET status = 'left', left_at = COALESCE(left_at, NOW())
             WHERE call_id = $1::uuid AND firebase_uid = $2`,
            [callId, req.firebaseUid]
        );
        const remaining = await client.query(
            `SELECT COUNT(*)::integer AS count
             FROM message_call_participants
             WHERE call_id = $1::uuid AND status = 'accepted'`,
            [callId]
        );
        let endedCall = null;
        if (call.conversation_type === 'direct' || remaining.rows[0].count <= 1) {
            const ended = await client.query(
                `UPDATE message_calls
                 SET status = 'ended', ended_at = NOW(), ended_by_uid = $2
                 WHERE call_id = $1::uuid AND status = 'accepted'
                 RETURNING call_id, conversation_id::text AS conversation_id,
                           caller_uid, caller_name, callee_uid, callee_name,
                           call_type, status, created_at, accepted_at, ended_at,
                           ended_by_uid, ring_expires_at`,
                [callId, req.firebaseUid]
            );
            if (ended.rows[0]) {
                endedCall = {
                    ...ended.rows[0],
                    conversation_type: call.conversation_type
                };
            }
            await client.query(
                `UPDATE message_call_participants
                 SET status = CASE
                         WHEN status = 'ringing' THEN 'missed'
                         WHEN status = 'accepted' THEN 'left'
                         ELSE status
                     END,
                     left_at = CASE
                         WHEN status IN ('ringing', 'accepted') THEN COALESCE(left_at, NOW())
                         ELSE left_at
                     END
                 WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
                [callId]
            );
        }
        const latestParticipants = await client.query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [callId]
        );
        await client.query('COMMIT');
        if (endedCall) {
            emitToCallParticipants(
                { ...endedCall, participants: latestParticipants.rows },
                'call:updated',
                { call: { ...toPublicCall(endedCall), participants: latestParticipants.rows } }
            );
        } else {
            latestParticipants.rows
                .filter(item => item.firebase_uid !== req.firebaseUid && item.status === 'accepted')
                .forEach(item => emitToUser(item.firebase_uid, 'call:leave', {
                    callId,
                    firebaseUid: req.firebaseUid
                }));
        }
        await emitCallParticipantsUpdate(callId);
        return res.json({ success: true });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, 'Leave call');
    } finally {
        client?.release();
    }
};

const updateCall = async (req, res) => {
    const { conversationId, callId, action } = req.params;
    if (!['accept', 'decline', 'end', 'missed'].includes(action) ||
        !callIdPattern.test(callId || '') || !callIdPattern.test(conversationId || '')) {
        return res.status(400).json({
            success: false, code: 'INVALID_CALL_ACTION',
            message: 'The requested call action is not valid.'
        });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const result = await client.query(
                        `SELECT call.*, conversation.conversation_type
                         FROM message_calls call
                         JOIN message_conversations conversation
                             ON conversation.conversation_id = call.conversation_id
                         WHERE call.conversation_id = $1::uuid AND call.call_id = $2::uuid
                         FOR UPDATE OF call`,
            [conversationId, callId]
        );
        const call = result.rows[0];
        if (!call) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false, code: 'CALL_NOT_FOUND', message: 'This call is no longer available.'
            });
        }
        const participantResult = await client.query(
            `SELECT status, invited_at FROM message_call_participants
             WHERE call_id = $1::uuid AND firebase_uid = $2 FOR UPDATE`,
            [callId, req.firebaseUid]
        );
        const participant = participantResult.rows[0];
        const isCaller = call.caller_uid === req.firebaseUid;
        const isCallee = call.callee_uid === req.firebaseUid;
        if (!participant) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false, code: 'CALL_ACCESS_DENIED',
                message: 'You are not a participant in this call.'
            });
        }
        if (action === 'end' &&
            (['declined', 'missed', 'ended'].includes(call.status) ||
                !['ringing', 'accepted'].includes(participant.status))) {
            await client.query('COMMIT');
            return res.json({ success: true });
        }
        if (action === 'decline' &&
            (['declined', 'missed', 'ended'].includes(call.status) ||
                ['declined', 'missed', 'left'].includes(participant.status))) {
            await client.query('COMMIT');
            return res.json({ success: true });
        }
        if (action === 'missed') {
            if (!isCaller) {
                await client.query('ROLLBACK');
                return res.status(403).json({
                    success: false, code: 'CALL_ACCESS_DENIED',
                    message: 'Only the caller can mark an unanswered call as missed.'
                });
            }
            if (call.status === 'ringing') {
                const expired = await client.query(
                    `SELECT ring_expires_at <= NOW() AS is_expired,
                            GREATEST(0, CEIL(EXTRACT(EPOCH FROM ring_expires_at - NOW()) * 1000))::integer
                                AS retry_after_ms
                     FROM message_calls WHERE call_id = $1::uuid`,
                    [callId]
                );
                if (!expired.rows[0]?.is_expired) {
                    await client.query('COMMIT');
                    return res.json({
                        success: true, code: 'CALL_NOT_EXPIRED',
                        message: 'The call is still ringing.',
                        data: {
                            call: toPublicCall(call),
                            retry_after_ms: expired.rows[0].retry_after_ms
                        }
                    });
                }
                const updated = await client.query(
                    `UPDATE message_calls
                     SET status = 'missed', ended_at = NOW(), ended_by_uid = $2
                     WHERE call_id = $1::uuid
                     RETURNING call_id, conversation_id::text AS conversation_id,
                               caller_uid, caller_name, callee_uid, callee_name,
                               call_type, status, created_at, accepted_at, ended_at,
                               ended_by_uid, ring_expires_at`,
                    [callId, req.firebaseUid]
                );
                await client.query(
                    `UPDATE message_call_participants
                     SET status = CASE WHEN firebase_uid = $2 THEN 'accepted' ELSE 'missed' END,
                         left_at = CASE WHEN firebase_uid = $2 THEN left_at ELSE NOW() END
                     WHERE call_id = $1::uuid AND status = 'ringing'`,
                    [callId, req.firebaseUid]
                );
                await client.query('COMMIT');
                const updatedCall = toPublicCall(updated.rows[0]);
                emitToCallParticipants(updatedCall, 'call:updated', { call: updatedCall });
                await emitCallParticipantsUpdate(callId);
                return res.json({ success: true, data: { call: updatedCall } });
            }
            await client.query('COMMIT');
            return res.json({ success: true, data: { call: toPublicCall(call) } });
        }
        if (['declined', 'missed', 'ended'].includes(call.status)) {
            if (action === 'end' ||
                (action === 'decline' && isCallee && call.status === 'declined')) {
                await client.query('COMMIT');
                return res.json({ success: true });
            }
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE', message: 'This call is no longer active.'
            });
        }
        if (action === 'accept') {
            if (isCaller || !['ringing', 'accepted'].includes(participant.status) ||
                !['ringing', 'accepted'].includes(call.status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false, code: 'CALL_NOT_ACCEPTABLE',
                    message: 'This call can no longer be accepted.'
                });
            }
            const expired = participant.status === 'ringing' &&
                new Date(participant.invited_at).getTime() + CALL_RING_DURATION_SECONDS * 1000 <= Date.now();
            if (expired) {
                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'missed', left_at = COALESCE(left_at, NOW())
                     WHERE call_id = $1::uuid AND firebase_uid = $2 AND status = 'ringing'`,
                    [callId, req.firebaseUid]
                );
                if (call.status === 'ringing') {
                    await client.query(
                        `UPDATE message_calls SET status = 'missed', ended_at = COALESCE(ended_at, NOW())
                         WHERE call_id = $1::uuid AND status = 'ringing'`,
                        [callId]
                    );
                    await client.query(
                        `UPDATE message_call_participants
                         SET status = 'missed', left_at = COALESCE(left_at, NOW())
                         WHERE call_id = $1::uuid AND status = 'ringing'`,
                        [callId]
                    );
                }
                await client.query('COMMIT');
                const updatedCall = {
                    ...call,
                    status: call.status === 'ringing' ? 'missed' : 'accepted',
                    ended_at: call.status === 'ringing' ? new Date().toISOString() : call.ended_at
                };
                emitToCallParticipants(updatedCall, 'call:updated', { call: updatedCall });
                await emitCallParticipantsUpdate(callId);
                return res.status(410).json({
                    success: false, code: 'CALL_EXPIRED',
                    message: 'This call invitation has expired.'
                });
            }
            await client.query(
                `UPDATE message_calls SET status = 'accepted',
                    accepted_at = COALESCE(accepted_at, NOW())
                 WHERE call_id = $1::uuid`,
                [callId]
            );
            await client.query(
                `UPDATE message_call_participants
                 SET status = 'accepted', accepted_at = COALESCE(accepted_at, NOW())
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
            await client.query(
                `UPDATE message_call_reads
                 SET seen_at = COALESCE(seen_at, NOW())
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
            await client.query('COMMIT');
            const updatedCall = { ...call, status: 'accepted' };
            emitToCallParticipants(updatedCall, 'call:updated', { call: updatedCall });
            emitCallSignalToUser(call.caller_uid, 'call:accept', updatedCall, {
                acceptedByUid: req.firebaseUid
            });
            await emitCallParticipantsUpdate(callId);
            const participants = await getCallParticipants(callId);
            res.set('Cache-Control', 'no-store');
            return res.json({
                success: true,
                data: {
                    call: toPublicCall(updatedCall),
                    participants: await getCallParticipants(callId)
                }
            });
        }
        if ((action === 'decline' && (isCaller || participant.status !== 'ringing')) ||
            (action === 'end' && !['ringing', 'accepted'].includes(call.status))) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false, code: 'CALL_NOT_ACTIVE',
                message: 'This call is no longer active.'
            });
        }
        if (action === 'decline') {
            await client.query(
                `UPDATE message_call_participants
                 SET status = 'declined', left_at = NOW()
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, req.firebaseUid]
            );
            const remaining = await client.query(
                `SELECT 1 FROM message_call_participants
                 WHERE call_id = $1::uuid AND status = 'ringing' LIMIT 1`,
                [callId]
            );
            let updatedCall = call;
            if (!remaining.rowCount && call.status === 'ringing') {
                const updated = await client.query(
                    `UPDATE message_calls SET status = 'declined', ended_at = NOW(), ended_by_uid = $2
                     WHERE call_id = $1::uuid
                     RETURNING call_id, conversation_id::text AS conversation_id,
                               caller_uid, caller_name, callee_uid, callee_name,
                               call_type, status, created_at, accepted_at, ended_at,
                               ended_by_uid, ring_expires_at`,
                    [callId, req.firebaseUid]
                );
                updatedCall = updated.rows[0];
            }
            await client.query('COMMIT');
            emitCallSignalToUser(call.caller_uid, 'call:decline', {
                ...call,
                status: !remaining.rowCount && call.status === 'ringing' ? 'declined' : call.status,
                ended_at: !remaining.rowCount && call.status === 'ringing'
                    ? new Date().toISOString()
                    : call.ended_at
            }, { declinedByUid: req.firebaseUid });
            if (!remaining.rowCount && call.status === 'ringing') {
                emitToCallParticipants(updatedCall, 'call:updated', { call: updatedCall });
            }
            await emitCallParticipantsUpdate(callId);
            return res.json({ success: true });
        }
        if (action === 'end' && call.conversation_type !== 'direct' && call.status === 'accepted') {
            const remainingAccepted = await client.query(
                `SELECT COUNT(*)::integer AS count
                 FROM message_call_participants
                 WHERE call_id = $1::uuid AND firebase_uid <> $2
                   AND status = 'accepted'`,
                [callId, req.firebaseUid]
            );
            if (remainingAccepted.rows[0].count > 1) {
                await client.query(
                    `UPDATE message_call_participants
                     SET status = 'left', left_at = NOW()
                     WHERE call_id = $1::uuid AND firebase_uid = $2`,
                    [callId, req.firebaseUid]
                );
                const latestParticipants = await client.query(
                    `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
                     FROM message_call_participants
                     WHERE call_id = $1::uuid
                     ORDER BY invited_at, display_name`,
                    [callId]
                );
                await client.query('COMMIT');
                latestParticipants.rows
                    .filter(item => item.firebase_uid !== req.firebaseUid && item.status === 'accepted')
                    .forEach(item => emitToUser(item.firebase_uid, 'call:leave', {
                        callId,
                        firebaseUid: req.firebaseUid
                    }));
                await emitCallParticipantsUpdate(callId);
                return res.json({ success: true });
            }
        }
        const status = action === 'missed' ? 'missed' : 'ended';
        await client.query(
            `UPDATE message_calls SET status = $2, ended_at = NOW(), ended_by_uid = $3
             WHERE call_id = $1::uuid`,
            [callId, status, req.firebaseUid]
        );
        await client.query(
            `UPDATE message_call_participants
             SET status = CASE
                     WHEN $3 = 'missed' AND firebase_uid = $4 THEN 'accepted'
                     WHEN status = 'ringing' THEN 'missed'
                     ELSE 'left'
                 END,
                 left_at = CASE
                     WHEN $3 = 'missed' AND firebase_uid = $4 THEN left_at
                     ELSE NOW()
                 END
             WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
            [callId, req.firebaseUid, status, call.caller_uid]
        );
        await client.query('COMMIT');
        const updatedCall = toPublicCall({ ...call, status, ended_at: new Date().toISOString(), ended_by_uid: req.firebaseUid });
        emitToCallParticipants(updatedCall, 'call:updated', { call: updatedCall });
        emitCallSignalToParticipants(
            updatedCall,
            call.status === 'ringing' && isCaller ? 'call:cancel' : 'call:end',
            { endedByUid: req.firebaseUid, finalStatus: status }
        );
        await emitCallParticipantsUpdate(callId);
        return res.json({ success: true });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        return responseError(res, error, `${action} message call`);
    } finally {
        client?.release();
    }
};

module.exports = {
    getCallHistory,
    markCallHistoryRead,
    getUserCallHistory,
    startCall,
    updateCall,
    inviteCallParticipants,
    joinInvitedCall,
    declineInvitedCall,
    leaveCall,
    sweepExpiredMessageCalls
};
