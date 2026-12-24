const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { pool, query } = require('../config/db');
const { connectRedisClients } = require('../config/redis');
const { getFirebaseAdmin } = require('../config/firebaseAdmin');
const { isOriginAllowed } = require('../config/cors');
const {
    CALL_RING_DURATION_SECONDS,
    CALL_DISCONNECT_GRACE_SECONDS
} = require('../config/messageCallConfig');

let io;
const socketsByUid = new Map();
const roomPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const userRoom = uid => `user:${uid}`;
const conversationRoom = id => `conversation:${id}`;
const callRoom = id => `call:${id}`;
const hasConnectedCallParticipants = async callId => {
    if (!io || !callId) return false;
    const sockets = await io.in(callRoom(callId)).fetchSockets();
    return sockets.length > 0;
};

const hasActiveSockets = async (uid, exceptSocketId = null) => {
    if (!io || !uid) return false;
    const sockets = await io.in(userRoom(uid)).fetchSockets();
    return sockets.some(socket => socket.id !== exceptSocketId);
};

const broadcastPresenceUpdate = async (uid, isOnline, timestampValue = new Date().toISOString()) => {
    const presence = {
        firebaseUid: uid,
        firebase_uid: uid,
        isOnline: Boolean(isOnline),
        is_online: Boolean(isOnline),
        lastSeenAt: timestampValue,
        last_seen_at: timestampValue
    };
    try {
        io?.to(userRoom(uid)).emit('presence:updated', presence);
        const conversations = await query(
            `SELECT conversation_id::text AS conversation_id
             FROM message_conversation_members WHERE firebase_uid = $1`,
            [uid]
        );
        for (const row of conversations.rows) {
            if (await isConversationMember(row.conversation_id, uid)) {
                await emitToConversation(row.conversation_id, 'presence:updated', presence);
            }
        }
    } catch (error) {
        console.error('Message presence was saved, but realtime broadcast failed:', error);
    }
};

const setPresence = async (uid, isOnline, options = {}) => {
    if (!uid) return;
    if (!isOnline && options.onlyIfNoSockets && await hasActiveSockets(uid, options.exceptSocketId || null)) {
        return;
    }
    const result = await query(
        `WITH prev AS (
             SELECT is_online FROM message_presence WHERE firebase_uid = $1
         ), upserted AS (
             INSERT INTO message_presence (firebase_uid, is_online, last_seen_at, updated_at)
             VALUES ($1, $2, NOW(), NOW())
             ON CONFLICT (firebase_uid) DO UPDATE
             SET is_online = EXCLUDED.is_online,
                 last_seen_at = NOW(),
                 updated_at = NOW()
             RETURNING firebase_uid, is_online, last_seen_at
         )
         SELECT upserted.firebase_uid, upserted.is_online, upserted.last_seen_at,
                prev.is_online AS previous_online
         FROM upserted
         LEFT JOIN prev ON TRUE`,
        [uid, isOnline]
    );
    const row = result.rows[0];
    if (!row) return;
    const presenceTimestamp = row.last_seen_at
        ? new Date(row.last_seen_at).toISOString()
        : new Date().toISOString();

    if (row.previous_online !== row.is_online || Boolean(options.forceBroadcast)) {
        await broadcastPresenceUpdate(uid, row.is_online, presenceTimestamp);
    }
};

const sweepStalePresence = async () => {
    const staleRows = await query(
        `SELECT firebase_uid
         FROM message_presence
         WHERE is_online = TRUE
           AND updated_at < NOW() - INTERVAL '75 seconds'
         LIMIT 200`
    );
    for (const { firebase_uid: uid } of staleRows.rows) {
        if (await hasActiveSockets(uid)) {
            await setPresence(uid, true);
            continue;
        }
        await setPresence(uid, false);
    }
};

const isConversationMember = async (conversationId, uid) => {
    const result = await query(
        `SELECT 1
         FROM message_conversations mc
         JOIN message_conversation_members m
           ON m.conversation_id = mc.conversation_id AND m.firebase_uid = $2
         JOIN projects p ON p.project_id = mc.project_id
         WHERE mc.conversation_id = $1::uuid
           AND (
             (mc.conversation_type <> 'direct' AND (
               p.creator_firebase_uid = $2 OR EXISTS (
                 SELECT 1 FROM project_invitations pi
                 WHERE pi.project_id = p.project_id
                   AND pi.invited_firebase_uid = $2 AND pi.status = 'accepted'
               )
             ))
             OR
             (mc.conversation_type = 'direct'
               AND (SELECT COUNT(*) FROM message_conversation_members count_members
                    WHERE count_members.conversation_id = mc.conversation_id) = 2
               AND EXISTS (
                 SELECT 1
                 FROM message_conversation_members peer
                 WHERE peer.conversation_id = mc.conversation_id
                   AND peer.firebase_uid <> $2
                   AND EXISTS (
                     SELECT 1 FROM projects shared
                     WHERE (
                       shared.creator_firebase_uid = $2 OR EXISTS (
                         SELECT 1 FROM project_invitations current_invitation
                         WHERE current_invitation.project_id = shared.project_id
                           AND current_invitation.invited_firebase_uid = $2
                           AND current_invitation.status = 'accepted'
                       )
                     )
                     AND (
                       shared.creator_firebase_uid = peer.firebase_uid OR EXISTS (
                         SELECT 1 FROM project_invitations peer_invitation
                         WHERE peer_invitation.project_id = shared.project_id
                           AND peer_invitation.invited_firebase_uid = peer.firebase_uid
                           AND peer_invitation.status = 'accepted'
                       )
                     )
                   )
               )
             )
           )
           AND NOT EXISTS (
               SELECT 1 FROM message_conversation_user_state s
               WHERE s.conversation_id = mc.conversation_id
                 AND s.firebase_uid = $2 AND s.hidden_at IS NOT NULL
           )`,
        [conversationId, uid]
    );
    return result.rowCount > 0;
};

const emitToConversation = async (conversationId, event, payload, exceptSocketId = null) => {
    if (!io) return;
    try {
        const members = await query(
            `SELECT firebase_uid FROM message_conversation_members
             WHERE conversation_id = $1::uuid`,
            [conversationId]
        );
        const room = conversationRoom(conversationId);
        for (const { firebase_uid: uid } of members.rows) {
            if (!await isConversationMember(conversationId, uid)) continue;
            for (const socketId of socketsByUid.get(uid) || []) {
                if (socketId !== exceptSocketId &&
                    io.sockets.sockets.get(socketId)?.rooms.has(room)) {
                    io.to(socketId).emit(event, payload);
                }
            }
        }
    } catch (error) {
        console.error('Unable to authorize realtime conversation delivery:', {
            conversationId,
            event,
            message: error.message
        });
    }
};

const emitToConversationInbox = async (conversationId, event, payload, excludedUid = null) => {
    if (!io) return;
    try {
        const members = await query(
            `SELECT firebase_uid FROM message_conversation_members
             WHERE conversation_id = $1::uuid`,
            [conversationId]
        );
        const room = conversationRoom(conversationId);
        for (const { firebase_uid: uid } of members.rows) {
            if (uid === excludedUid || !await isConversationMember(conversationId, uid)) continue;
            io.to(userRoom(uid)).except(room).emit(event, payload);
        }
    } catch (error) {
        console.error('Unable to broadcast message inbox update:', {
            conversationId,
            event,
            message: error.message
        });
    }
};

const emitToUser = (uid, event, payload) => io?.to(userRoom(uid)).emit(event, payload);

const loadCallSnapshot = async callId => {
    if (!callId) return null;
    const callResult = await query(
        `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                conversation.conversation_type, call.caller_uid, call.caller_name,
                call.callee_uid, call.callee_name, call.call_type, call.status,
                call.created_at, call.accepted_at, call.ended_at, call.ended_by_uid,
                call.ring_expires_at, call.state_version
         FROM message_calls call
         JOIN message_conversations conversation
           ON conversation.conversation_id = call.conversation_id
         WHERE call.call_id = $1::uuid`,
        [callId]
    );
    if (!callResult.rows[0]) return null;

    const participantsResult = await query(
        `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
         FROM message_call_participants
         WHERE call_id = $1::uuid
         ORDER BY invited_at, display_name`,
        [callId]
    );

    return {
        ...callResult.rows[0],
        participants: participantsResult.rows
    };
};

const emitCallSnapshot = (call, event, payload = {}) => {
    const participants = call.participants || [];
    const callPayload = {
        ...call,
        ...(payload.call || {}),
        conversation_type: call.conversation_type || payload.call?.conversation_type,
        state_version: call.state_version ?? payload.state_version,
        participants
    };
    const stateVersion = callPayload.state_version;
    const eventPayload = {
        ...payload,
        call: callPayload,
        state_version: stateVersion
    };
    const participantUids = new Set([
        callPayload.caller_uid,
        callPayload.callee_uid,
        ...participants.map(participant => participant.firebase_uid || participant.firebaseUid)
    ].filter(Boolean));

    participantUids.forEach(uid => emitToUser(uid, event, eventPayload));
};

const emitToCallParticipants = (call, event, payload) => {
    if (!call) return null;
    emitCallSnapshot(call, event, payload);
    return call;
};

const callSignalPayload = (call, extra = {}) => {
    const roomName = call.call_id || call.callId || call.roomName;
    return {
        roomName,
        callId: roomName,
        callerId: call.caller_uid || call.initiator_uid || call.initiatorUid,
        callerName: call.caller_name || call.initiator_name || call.initiatorName,
        callType: call.call_type || call.callType,
        conversationId: call.conversation_id || call.conversationId,
        state_version: call.state_version,
        ...extra,
        call
    };
};

const emitCallSignalToUser = (uid, event, call, extra = {}) => {
    if (!uid || !call) return;
    emitToUser(uid, event, callSignalPayload(call, extra));
};

const emitCallSignalToParticipants = (call, event, extra = {}) => {
    if (!call) return;
    return emitToCallParticipants(call, event, callSignalPayload(call, extra));
};

const emitCallState = async (callId, eventName = 'call:updated') => {
    if (!callId) return null;
    const callResult = await query(
        `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                conversation.conversation_type, call.caller_uid, call.caller_name,
                call.callee_uid, call.callee_name, call.call_type, call.status,
                call.created_at, call.accepted_at, call.ended_at, call.ended_by_uid,
                call.ring_expires_at, call.room_name, call.state_version
         FROM message_calls call
         JOIN message_conversations conversation
           ON conversation.conversation_id = call.conversation_id
         WHERE call.call_id = $1::uuid`,
        [callId]
    );
    if (!callResult.rows[0]) return null;

    const participantsResult = await query(
        `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
         FROM message_call_participants
         WHERE call_id = $1::uuid
         ORDER BY invited_at, display_name`,
        [callId]
    );
    const snapshot = { ...callResult.rows[0], participants: participantsResult.rows };
    const payload = { call: snapshot };
    console.info('[call-state]', {
        callId: snapshot.call_id,
        event: eventName,
        status: snapshot.status,
        ring_expires_at: snapshot.ring_expires_at
    });
    const participantUids = new Set([
        snapshot.caller_uid,
        snapshot.callee_uid,
        ...snapshot.participants.map(participant => participant.firebase_uid)
    ].filter(Boolean));
    participantUids.forEach(uid => emitToUser(uid, eventName, payload));

    return snapshot;
};


const leaveAcceptedCallsForDisconnectedUser = async uid => {
    if (await hasActiveSockets(uid)) return;
    const activeCalls = await query(
        `SELECT call.call_id::text AS call_id
         FROM message_calls call
         JOIN message_call_participants participant
           ON participant.call_id = call.call_id
         WHERE participant.firebase_uid = $1
           AND participant.status = 'accepted'
           AND call.status = 'accepted'`,
        [uid]
    );

    for (const { call_id: callId } of activeCalls.rows) {
        const client = await pool.connect();
        let endedCall = null;
        let participants = [];
        try {
            await client.query('BEGIN');
            const callResult = await client.query(
                `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                        conversation.conversation_type, call.caller_uid, call.caller_name,
                        call.callee_uid, call.callee_name, call.call_type, call.status,
                        call.created_at, call.accepted_at, call.ended_at, call.ended_by_uid,
                        call.ring_expires_at, call.state_version
                 FROM message_calls call
                 JOIN message_conversations conversation
                   ON conversation.conversation_id = call.conversation_id
                 WHERE call.call_id = $1::uuid
                 FOR UPDATE OF call`,
                [callId]
            );
            const call = callResult.rows[0];
            if (!call || call.status !== 'accepted') {
                await client.query('ROLLBACK');
                continue;
            }

            const participantResult = await client.query(
                `SELECT status
                 FROM message_call_participants
                 WHERE call_id = $1::uuid AND firebase_uid = $2
                 FOR UPDATE`,
                [callId, uid]
            );
            if (participantResult.rows[0]?.status !== 'accepted') {
                await client.query('ROLLBACK');
                continue;
            }

            await client.query(
                `UPDATE message_call_participants
                 SET status = 'left', left_at = COALESCE(left_at, NOW())
                 WHERE call_id = $1::uuid AND firebase_uid = $2`,
                [callId, uid]
            );
            const remaining = await client.query(
                `SELECT COUNT(*)::integer AS count
                 FROM message_call_participants
                 WHERE call_id = $1::uuid AND status = 'accepted'`,
                [callId]
            );
            if (call.conversation_type === 'direct' || remaining.rows[0].count <= 1) {
                const ended = await client.query(
                    `UPDATE message_calls
                     SET status = 'ended', ended_at = NOW(), ended_by_uid = $2
                     WHERE call_id = $1::uuid AND status = 'accepted'
                     RETURNING call_id`,
                    [callId, uid]
                );
                if (ended.rowCount) {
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
                    endedCall = { ...call, status: 'ended', ended_at: new Date().toISOString(), ended_by_uid: uid };
                }
            }

            const participantRows = await client.query(
                `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
                 FROM message_call_participants
                 WHERE call_id = $1::uuid
                 ORDER BY invited_at, display_name`,
                [callId]
            );
            participants = participantRows.rows;
            const stateVersionResult = await client.query(
                'SELECT state_version FROM message_calls WHERE call_id = $1::uuid',
                [callId]
            );
            call.state_version = stateVersionResult.rows[0]?.state_version;
            if (endedCall) endedCall.state_version = call.state_version;
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(rollbackError => {
                console.error('Disconnected call participant rollback failed:', {
                    callId,
                    message: rollbackError.message
                });
            });
            throw error;
        } finally {
            client.release();
        }

        if (endedCall) {
            await emitCallState(callId);
        } else {
            participants
                .filter(participant => participant.firebase_uid !== uid && participant.status === 'accepted')
                .forEach(participant => emitToUser(participant.firebase_uid, 'call:leave', {
                    callId,
                    firebaseUid: uid,
                    state_version: call.state_version
                }));
        }
        if (!endedCall) await emitCallState(callId);
    }
};

const reconcileUserConversationAccess = async (uid, conversationIds) => {
    if (!io || !conversationIds.length) return;
    for (const conversationId of conversationIds) {
        if (await isConversationMember(conversationId, uid)) continue;
        const sockets = await io.in(userRoom(uid)).fetchSockets();
        for (const socket of sockets) {
            await socket.leave(conversationRoom(conversationId));
        }
        emitToUser(uid, 'conversation:removed', { conversation_id: conversationId });
    }
};

const attachMessageSocket = async server => {
    const redisUrl = String(process.env.REDIS_URL || '').trim();
    const redisClients = redisUrl ? await connectRedisClients() : null;
    io = new Server(server, {
        cors: {
            origin(origin, callback) {
                if (isOriginAllowed(origin)) return callback(null, true);
                return callback(new Error('Origin is not allowed.'));
            },
            methods: ['GET', 'POST'],
            allowedHeaders: ['Authorization', 'Content-Type']
        },
        allowRequest(request, callback) {
            callback(null, isOriginAllowed(request.headers.origin));
        },
        maxHttpBufferSize: 1e6
    });
    if (redisClients) {
        io.adapter(createAdapter(redisClients.publisher, redisClients.subscriber));
    }

    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token;
            if (typeof token !== 'string' || !token) {
                return next(new Error('Authentication required.'));
            }
            const decoded = await getFirebaseAdmin().auth().verifyIdToken(token);
            socket.data.firebaseUid = decoded.uid;
            socket.data.tokenExpiresAt = decoded.exp * 1000;
            next();
        } catch (error) {
            console.error('Message socket authentication failed:', error.message);
            next(new Error('Authentication failed.'));
        }
    });

    io.on('connection', socket => {
        const uid = socket.data.firebaseUid;
        const authExpiryTimer = setTimeout(
            () => socket.disconnect(true),
            Math.max(0, socket.data.tokenExpiresAt - Date.now())
        );
        const userSockets = socketsByUid.get(uid) || new Set();
        userSockets.add(socket.id);
        socketsByUid.set(uid, userSockets);
        socket.join(userRoom(uid));

        socket.on('conversation:join', async (conversationId, acknowledge) => {
            const acknowledgeResult = typeof acknowledge === 'function' ? acknowledge : () => {};
            if (typeof conversationId !== 'string' || !roomPattern.test(conversationId)) {
                acknowledgeResult({ success: false, message: 'Invalid conversation.' });
                return;
            }
            try {
                if (!await isConversationMember(conversationId, uid)) {
                    acknowledgeResult({ success: false, message: 'Conversation access denied.' });
                    return;
                }
                await socket.join(conversationRoom(conversationId));
                const activeCalls = await query(
                    `SELECT call_id, conversation_id::text, caller_uid, caller_name,
                            callee_uid, callee_name, call_type, status, created_at,
                            ring_expires_at, state_version
                     FROM message_calls
                     WHERE conversation_id = $1::uuid
                       AND (
                           status = 'accepted'
                           OR (
                               status = 'ringing'
                               AND ring_expires_at > NOW()
                           )
                       )
                       AND (caller_uid = $2 OR callee_uid = $2)
                     ORDER BY created_at DESC`,
                    [conversationId, uid]
                );
                const pendingMessages = await query(
                    `INSERT INTO message_deliveries (message_id, firebase_uid)
                     SELECT m.message_id, $2
                     FROM messages m
                     LEFT JOIN message_hidden_for h
                       ON h.message_id = m.message_id AND h.firebase_uid = $2
                     WHERE m.conversation_id = $1::uuid
                       AND m.sender_firebase_uid <> $2 AND m.deleted_at IS NULL
                       AND h.message_id IS NULL
                     ON CONFLICT DO NOTHING
                     RETURNING message_id`,
                    [conversationId, uid]
                );
                if (pendingMessages.rowCount) {
                    emitToConversation(conversationId, 'message:delivered', {
                        conversation_id: conversationId,
                        firebase_uid: uid,
                        message_ids: pendingMessages.rows.map(row => row.message_id)
                    });
                }
                acknowledgeResult({
                    success: true,
                    activeCalls: activeCalls.rows.map(row => ({
                        ...row,
                        created_at: row.created_at.toISOString(),
                        ring_expires_at: row.ring_expires_at instanceof Date
                            ? row.ring_expires_at.toISOString()
                            : null,
                        peer_uid: row.caller_uid === uid ? row.callee_uid : row.caller_uid
                    }))
                });
            } catch (error) {
                console.error('Unable to join message conversation:', error.message);
                acknowledgeResult({ success: false, message: 'Unable to join conversation.' });
            }
        });

        socket.on('conversation:leave', conversationId => {
            if (typeof conversationId === 'string' && roomPattern.test(conversationId)) {
                socket.leave(conversationRoom(conversationId));
            }
        });

        socket.on('call:join', async (callId, acknowledge) => {
            const acknowledgeResult = typeof acknowledge === 'function' ? acknowledge : () => {};
            if (typeof callId !== 'string' || !roomPattern.test(callId)) {
                acknowledgeResult({ success: false, message: 'Invalid call.' });
                return;
            }
            try {
                const callResult = await query(
                        `SELECT call.conversation_id::text AS conversation_id,
                            call.call_type, call.status, call.state_version
                     FROM message_calls call
                     JOIN message_call_participants participant
                       ON participant.call_id = call.call_id
                     WHERE call.call_id = $1::uuid
                       AND participant.firebase_uid = $2
                       AND participant.status = 'accepted'
                       AND call.status IN ('ringing', 'accepted')
                       AND (call.status <> 'ringing' OR call.ring_expires_at > NOW())`,
                    [callId, uid]
                );
                const call = callResult.rows[0];
                if (!call) {
                    acknowledgeResult({ success: false, message: 'You are not an accepted participant in this call.' });
                    return;
                }
                await socket.join(callRoom(callId));
                acknowledgeResult({ success: true, state_version: call.state_version });
            } catch (error) {
                console.error('Unable to join call room:', {
                    callId,
                    uid,
                    message: error.message
                });
                acknowledgeResult({ success: false, message: 'Unable to join call.' });
            }
        });

        socket.on('call:leave', callId => {
            if (typeof callId === 'string' && roomPattern.test(callId)) {
                socket.leave(callRoom(callId));
            }
        });

        socket.on('call:busy', async (payload = {}) => {
            const callId = payload.callId || payload.roomName;
            if (typeof callId !== 'string' || !roomPattern.test(callId)) return;
            try {
                const result = await query(
                    `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                            call.conversation_type, call.caller_uid, call.caller_name,
                            call.callee_uid, call.callee_name, call.call_type, call.status,
                            call.ring_expires_at, call.state_version
                     FROM message_calls call
                     JOIN message_call_participants participant
                       ON participant.call_id = call.call_id
                     WHERE call.call_id = $1::uuid
                       AND participant.firebase_uid = $2
                       AND participant.status = 'ringing'
                       AND call.status IN ('ringing', 'accepted')
                       AND (call.status <> 'ringing' OR call.ring_expires_at > NOW())`,
                    [callId, uid]
                );
                const call = result.rows[0];
                if (!call) return;
                emitCallSignalToUser(call.caller_uid, 'call:busy', call, {
                    busyParticipantId: uid
                });
            } catch (error) {
                console.error('Unable to deliver call busy signal:', {
                    callId,
                    uid,
                    message: error.message
                });
            }
        });

        socket.on('typing:update', async ({ conversationId, isTyping } = {}) => {
            if (typeof conversationId !== 'string' || !roomPattern.test(conversationId) ||
                typeof isTyping !== 'boolean') return;
            try {
                if (await isConversationMember(conversationId, uid)) {
                    emitToConversation(conversationId, 'typing:updated', {
                        conversation_id: conversationId,
                        firebase_uid: uid,
                        is_typing: isTyping
                    }, socket.id);
                }
            } catch (error) {
                console.error('Unable to verify typing event access:', error.message);
            }
        });

        socket.on('disconnect', async () => {
            clearTimeout(authExpiryTimer);

            const activeSockets = socketsByUid.get(uid);

            activeSockets?.delete(socket.id);

            // Another browser tab or device is still connected.
            if (activeSockets?.size) {
                return;
            }

            socketsByUid.delete(uid);

            if (await hasActiveSockets(uid)) return;

            // Do not end unanswered calls when the caller disconnects.
            // The call's ring_expires_at and normal expiry sweep
            // are responsible for ending unanswered calls.

            const disconnectGraceTimer = setTimeout(async () => {
                // The user reconnected during the grace period.
                if (await hasActiveSockets(uid)) {
                    return;
                }

                try {
                    await leaveAcceptedCallsForDisconnectedUser(uid);
                } catch (error) {
                    console.error(
                        'Unable to process disconnected call participant:',
                        {
                            uid,
                            message: error.message
                        }
                    );
                }

                try {
                    await setPresence(uid, false, { onlyIfNoSockets: true });
                } catch (error) {
                    console.error(
                        'Unable to set message presence offline:',
                        {
                            uid,
                            message: error.message
                        }
                    );
                }
            }, CALL_DISCONNECT_GRACE_SECONDS * 1000);

            disconnectGraceTimer.unref?.();

            try {
                await setPresence(uid, false, { onlyIfNoSockets: true });
            } catch (error) {
                console.error(
                    'Unable to set message presence offline:',
                    error.message
                );
            }
        });

        void (async () => {
            try {
                await setPresence(uid, true);
                if (socket.disconnected) {
                    if (!socketsByUid.get(uid)?.size) await setPresence(uid, false);
                    return;
                }
            } catch (error) {
                console.error('Unable to set message presence online:', error.message);
                socket.disconnect(true);
                return;
            }

            try {
                const pendingCallInvites = await query(
                    `SELECT call.call_id, call.conversation_id::text AS conversation_id,
                            conversation.conversation_type,
                            call.caller_uid, call.caller_name, call.callee_uid,
                            call.callee_name, call.call_type, call.status, call.state_version,
                            call.ring_expires_at,
                            participant.firebase_uid AS invited_uid,
                            participant.status AS participant_status,
                            participant.invited_at AS participant_invited_at
                     FROM message_call_participants participant
                     JOIN message_calls call ON call.call_id = participant.call_id
                                         JOIN message_conversations conversation
                                             ON conversation.conversation_id = call.conversation_id
                     WHERE participant.firebase_uid = $1
                       AND participant.status = 'ringing'
                       AND call.status IN ('ringing', 'accepted')
                       AND (
                           (call.status = 'ringing' AND call.ring_expires_at > NOW())
                           OR (
                               call.status = 'accepted'
                               AND participant.invited_at
                                   + ($2 * INTERVAL '1 second') > NOW()
                           )
                       )
                     ORDER BY participant.invited_at DESC
                     LIMIT 10`,
                    [uid, CALL_RING_DURATION_SECONDS]
                );
                for (const call of pendingCallInvites.rows) {
                    const snapshot = await loadCallSnapshot(call.call_id);
                    if (!snapshot) continue;
                    const inviteCall = {
                        ...snapshot,
                        callee_uid: call.invited_uid,
                        added_participant: call.invited_uid !== call.callee_uid,
                        participant_status: call.participant_status,
                        participant_invited_at: call.participant_invited_at
                    };
                    socket.emit('call:invite', callSignalPayload(inviteCall));
                }
            } catch (error) {
                console.error('Unable to restore pending call invitations:', {
                    uid,
                    message: error.message
                });
            }
        })();
    });

    return io;
};

module.exports = {
    attachMessageSocket,
    emitToConversation,
    emitToConversationInbox,
    emitToCallParticipants,
    emitCallSignalToUser,
    emitCallSignalToParticipants,
    emitCallState,
    loadCallSnapshot,
    emitToUser,
    hasActiveSockets,
    hasConnectedCallParticipants,
    reconcileUserConversationAccess,
    setPresence,
    sweepStalePresence
};
