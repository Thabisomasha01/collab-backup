const roomPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const registerMessageCallSocketHandlers = (socket, uid, {
    query,
    callRoom,
    emitCallSignalToUser
}) => {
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
            console.error('Unable to join call room:', { callId, uid, message: error.message });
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
            if (call) {
                emitCallSignalToUser(call.caller_uid, 'call:busy', call, { busyParticipantId: uid });
            }
        } catch (error) {
            console.error('Unable to deliver call busy signal:', { callId, uid, message: error.message });
        }
    });
};

const restorePendingCallInvites = async (socket, uid, {
    query,
    loadCallSnapshot,
    callSignalPayload,
    callRingDurationSeconds
}) => {
    try {
        const pendingCalls = await query(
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
                       AND participant.invited_at + ($2 * INTERVAL '1 second') > NOW()
                   )
               )
             ORDER BY participant.invited_at DESC
             LIMIT 10`,
            [uid, callRingDurationSeconds]
        );
        for (const call of pendingCalls.rows) {
            const snapshot = await loadCallSnapshot(call.call_id);
            if (!snapshot || socket.disconnected) continue;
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
        console.error('Unable to restore pending call invitations:', { uid, message: error.message });
    }
};

module.exports = { registerMessageCallSocketHandlers, restorePendingCallInvites };