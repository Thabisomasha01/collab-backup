const { Server } = require('socket.io');
const { pool, query } = require('../config/db');
const { getFirebaseAdmin } = require('../config/firebaseAdmin');
const { getMessageCallIceServers } = require('../services/messageCallIceConfig');
const { isOriginAllowed } = require('../config/cors');
const { CALL_RING_DURATION_SECONDS } = require('../config/messageCallConfig');

let io;
const socketsByUid = new Map();
const roomPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const userRoom = uid => `user:${uid}`;
const conversationRoom = id => `conversation:${id}`;
const callRoom = id => `call:${id}`;
const hasConnectedCallParticipants = callId =>
    Boolean(io?.sockets.adapter.rooms.get(callRoom(callId))?.size);

const normalizeCallSignal = signal => {
    if (!signal || typeof signal !== 'object' || Array.isArray(signal)) return null;
    if (signal.type === 'offer' || signal.type === 'answer') {
        if (typeof signal.sdp !== 'string' || signal.sdp.length > 32768) return null;
        return { type: signal.type, sdp: signal.sdp };
    }
    if (signal.candidate && typeof signal.candidate === 'object') {
        const candidate = signal.candidate;
        if (typeof candidate.candidate !== 'string' || candidate.candidate.length > 4096 ||
            (candidate.sdpMid != null && (typeof candidate.sdpMid !== 'string' || candidate.sdpMid.length > 128)) ||
            (candidate.sdpMLineIndex != null &&
                (!Number.isInteger(candidate.sdpMLineIndex) || candidate.sdpMLineIndex < 0 ||
                    candidate.sdpMLineIndex > 255)) ||
            (candidate.usernameFragment != null &&
                (typeof candidate.usernameFragment !== 'string' || candidate.usernameFragment.length > 256))) {
            return null;
        }
        return {
            type: 'candidate',
            candidate: {
                candidate: candidate.candidate,
                sdpMid: candidate.sdpMid ?? null,
                sdpMLineIndex: candidate.sdpMLineIndex ?? null,
                ...(candidate.usernameFragment == null
                    ? {} : { usernameFragment: candidate.usernameFragment })
            }
        };
    }
    return null;
};

const hasActiveSockets = (uid, exceptSocketId = null) => {
    const active = socketsByUid.get(uid);
    if (!active?.size) return false;
    if (!exceptSocketId) return true;
    for (const socketId of active) {
        if (socketId !== exceptSocketId) return true;
    }
    return false;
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
    if (!isOnline && options.onlyIfNoSockets && hasActiveSockets(uid, options.exceptSocketId || null)) {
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
    if (row.previous_online === row.is_online) return;
    const presenceTimestamp = row.last_seen_at
        ? new Date(row.last_seen_at).toISOString()
        : new Date().toISOString();
    await broadcastPresenceUpdate(uid, row.is_online, presenceTimestamp);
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
        if (hasActiveSockets(uid)) {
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

const emitToCallParticipants = (call, event, payload) => {
    if (!call) return;
    const emit = (participants, conversationType = call.conversation_type) => {
        const participantUids = new Set([
            call.caller_uid,
            call.callee_uid,
            ...(Array.isArray(participants) ? participants.map(participant => participant.firebase_uid || participant.firebaseUid) : [])
        ].filter(Boolean));
        const eventPayload = payload?.call
            ? {
                ...payload,
                call: {
                    ...payload.call,
                    conversation_type: conversationType || payload.call.conversation_type,
                    participants
                }
            }
            : payload;
        participantUids.forEach(uid => emitToUser(uid, event, eventPayload));
    };

    if (!call.call_id) {
        emit(call.participants || [], call.conversation_type);
        return;
    }
    query(
        `SELECT participant.firebase_uid, participant.display_name, participant.status,
                participant.invited_at, participant.accepted_at, participant.left_at,
                conversation.conversation_type
         FROM message_call_participants participant
         JOIN message_calls call ON call.call_id = participant.call_id
         JOIN message_conversations conversation ON conversation.conversation_id = call.conversation_id
         WHERE participant.call_id = $1::uuid
         ORDER BY participant.invited_at, participant.display_name`,
        [call.call_id]
    ).then(result => {
        const conversationType = result.rows[0]?.conversation_type;
        const participants = result.rows.map(({ conversation_type: _type, ...participant }) => participant);
        emit(participants, conversationType);
    }).catch(error => {
        console.error('Unable to load call participants for realtime delivery:', {
            callId: call.call_id,
            event,
            message: error.message
        });
        emit(call.participants || [], call.conversation_type);
    });
};

const endUnansweredCallsForCaller = async uid => {
    const calls = await query(
        `UPDATE message_calls
         SET status = CASE WHEN ring_expires_at <= NOW() THEN 'missed' ELSE 'ended' END,
             ended_at = NOW(), ended_by_uid = $1
         WHERE caller_uid = $1 AND status = 'ringing'
         RETURNING call_id, conversation_id::text AS conversation_id,
                   caller_uid, caller_name, callee_uid, callee_name,
                   call_type, status, created_at, accepted_at, ended_at,
                   ended_by_uid, ring_expires_at`,
        [uid]
    );
    for (const call of calls.rows) {
        await query(
            `UPDATE message_call_participants
             SET status = CASE WHEN firebase_uid = $2 THEN $3 ELSE 'missed' END,
                 left_at = CASE
                     WHEN firebase_uid = $2 AND $3 = 'accepted' THEN left_at
                     ELSE COALESCE(left_at, NOW())
                 END
             WHERE call_id = $1::uuid AND status IN ('ringing', 'accepted')`,
            [call.call_id, uid, call.status === 'missed' ? 'accepted' : 'left']
        );
        const participants = await query(
            `SELECT firebase_uid, display_name, status, invited_at, accepted_at, left_at
             FROM message_call_participants
             WHERE call_id = $1::uuid
             ORDER BY invited_at, display_name`,
            [call.call_id]
        );
        const callWithParticipants = { ...call, participants: participants.rows };
        emitToCallParticipants(callWithParticipants, 'call:updated', {
            call: callWithParticipants
        });
        participants.rows.forEach(participant => emitToUser(
            participant.firebase_uid,
            'call:participant-updated',
            {
                call_id: call.call_id,
                call_status: call.status,
                participants: participants.rows
            }
        ));
    }
};

const leaveAcceptedCallsForDisconnectedUser = async uid => {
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
                        call.ring_expires_at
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
            emitToCallParticipants({ ...endedCall, participants }, 'call:updated', {
                call: { ...endedCall, participants }
            });
        } else {
            participants
                .filter(participant => participant.firebase_uid !== uid && participant.status === 'accepted')
                .forEach(participant => emitToUser(participant.firebase_uid, 'call:leave', {
                    callId,
                    firebaseUid: uid
                }));
        }
        participants.forEach(participant => emitToUser(
            participant.firebase_uid,
            'call:participant-updated',
            { call_id: callId, call_status: endedCall ? 'ended' : 'accepted', participants }
        ));
    }
};

const reconcileUserConversationAccess = async (uid, conversationIds) => {
    if (!io || !conversationIds.length) return;
    for (const conversationId of conversationIds) {
        if (await isConversationMember(conversationId, uid)) continue;
        for (const socketId of socketsByUid.get(uid) || []) {
            const socket = io.sockets.sockets.get(socketId);
            if (!socket?.rooms.has(conversationRoom(conversationId))) continue;
            await socket.leave(conversationRoom(conversationId));
        }
        emitToUser(uid, 'conversation:removed', { conversation_id: conversationId });
    }
};

const attachMessageSocket = server => {
    io = new Server(server, {
        cors: {
            origin(origin, callback) {
                if (isOriginAllowed(origin)) return callback(null, true);
                return callback(new Error('Origin is not allowed.'));
            },
            methods: ['GET', 'POST'],
            allowedHeaders: ['Authorization', 'Content-Type']
        },
        maxHttpBufferSize: 1e6
    });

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
        let callSignalWindowStartedAt = Date.now();
        let callSignalCount = 0;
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
                            ring_expires_at
                     FROM message_calls
                     WHERE conversation_id = $1::uuid AND status IN ('ringing', 'accepted')
                       AND CASE WHEN status = 'ringing'
                           THEN ring_expires_at ELSE expires_at END > NOW()
                       AND (caller_uid = $2 OR callee_uid = $2)
                     ORDER BY created_at DESC`,
                    [conversationId, uid]
                );
                const iceServers = activeCalls.rowCount
                    ? await getMessageCallIceServers(uid)
                    : null;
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
                        peer_uid: row.caller_uid === uid ? row.callee_uid : row.caller_uid,
                        ice_servers: iceServers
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
                            call.call_type, call.status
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
                const participants = await query(
                    `SELECT firebase_uid, display_name, status, invited_at, accepted_at
                     FROM message_call_participants
                     WHERE call_id = $1::uuid
                     ORDER BY invited_at, display_name`,
                    [callId]
                );
                acknowledgeResult({
                    success: true,
                    conversationId: call.conversation_id,
                    callType: call.call_type,
                    participants: participants.rows,
                    iceServers: await getMessageCallIceServers(uid)
                });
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

        socket.on('call:signal', async (payload = {}, acknowledge) => {
            const acknowledgeResult = typeof acknowledge === 'function' ? acknowledge : () => {};
            const { conversationId, callId, targetUid } = payload;
            const signal = normalizeCallSignal(payload.signal);
            if (typeof conversationId !== 'string' || !roomPattern.test(conversationId) ||
                typeof callId !== 'string' || !roomPattern.test(callId) ||
                typeof targetUid !== 'string' || targetUid.length > 128 || !signal ||
                !socket.rooms.has(callRoom(callId))) {
                acknowledgeResult({ success: false, message: 'Invalid call signaling payload.' });
                return;
            }
            if (Date.now() - callSignalWindowStartedAt >= 60_000) {
                callSignalWindowStartedAt = Date.now();
                callSignalCount = 0;
            }
            callSignalCount += 1;
            if (callSignalCount > 120) {
                acknowledgeResult({ success: false, message: 'Call signaling rate limit exceeded.' });
                return;
            }
            try {
                const callResult = await query(
                                        `SELECT call.conversation_id::text AS conversation_id,
                                                        call.status,
                                                        sender.status AS sender_status,
                                                        recipient.status AS recipient_status
                     FROM message_calls call
                                         JOIN message_call_participants sender
                                             ON sender.call_id = call.call_id AND sender.firebase_uid = $3
                                         JOIN message_call_participants recipient
                                             ON recipient.call_id = call.call_id AND recipient.firebase_uid = $4
                     WHERE call.call_id = $1::uuid
                       AND call.conversation_id = $2::uuid
                                             AND call.status IN ('ringing', 'accepted')
                                             AND (call.status <> 'ringing' OR call.ring_expires_at > NOW())`,
                                        [callId, conversationId, uid, targetUid]
                );
                const call = callResult.rows[0];
                                if (!call || uid === targetUid || call.status !== 'accepted' ||
                                        call.sender_status !== 'accepted' || call.recipient_status !== 'accepted') {
                    acknowledgeResult({ success: false, message: 'Call signaling access denied.' });
                    return;
                }
                emitToUser(targetUid, 'call:signal', {
                    conversation_id: conversationId,
                    call_id: callId,
                    from_uid: uid,
                    signal
                });
                acknowledgeResult({ success: true });
            } catch (error) {
                console.error('Unable to authorize WebRTC call signaling:', {
                    conversationId, callId, message: error.message
                });
                acknowledgeResult({ success: false, message: 'Call signaling failed.' });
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
            if (activeSockets?.size) return;
            socketsByUid.delete(uid);
            const disconnectGraceTimer = setTimeout(async () => {
                if (socketsByUid.get(uid)?.size) return;
                try {
                    await endUnansweredCallsForCaller(uid);
                } catch (error) {
                    console.error('Unable to end unanswered calls after caller disconnect:', {
                        uid,
                        message: error.message
                    });
                }
                try {
                    await leaveAcceptedCallsForDisconnectedUser(uid);
                } catch (error) {
                    console.error('Unable to leave accepted calls after participant disconnect:', {
                        uid,
                        message: error.message
                    });
                }
            }, 1500);
            disconnectGraceTimer.unref?.();
            try {
                await setPresence(uid, false);
            } catch (error) {
                console.error('Unable to set message presence offline:', error.message);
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
                            call.callee_name, call.call_type, call.status,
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
                pendingCallInvites.rows.forEach(call => {
                    socket.emit('call:updated', {
                        call: {
                            ...call,
                            callee_uid: call.invited_uid,
                            added_participant: call.invited_uid !== call.callee_uid,
                            participant_status: call.participant_status,
                            participant_invited_at: call.participant_invited_at
                        }
                    });
                });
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
    emitToUser,
    hasActiveSockets,
    hasConnectedCallParticipants,
    reconcileUserConversationAccess,
    setPresence,
    sweepStalePresence
};
