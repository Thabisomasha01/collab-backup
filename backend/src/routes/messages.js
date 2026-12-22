const express = require('express');
const { rateLimit } = require('express-rate-limit');
const {
    getConversations,
    searchJoinableConversations,
    joinConversation,
    createConversation,
    deleteConversationForMe,
    addChannelMembers,
    deleteChannel,
    updateOwnPresence,
    getMessages,
    createMessage,
    catchUpConversation,
    getPendingCatchUpSummary,
    shareCatchUpSummary,
    mutateMessage,
    deleteMessage,
    clearConversationMessages,
    markConversationRead
} = require('../controllers/messageController');
const {
    getCallHistory,
    markCallHistoryRead,
    getUserCallHistory,
    getActiveCalls,
    startCall,
    updateCall,
    inviteCallParticipants,
    joinInvitedCall,
    declineInvitedCall,
    leaveCall
} = require('../controllers/messageCallController');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');
const { createCallRateLimitOptions, callRateLimitKey } = require('../config/callRateLimit');

const router = express.Router();
const callStartRateLimit = rateLimit({
    ...createCallRateLimitOptions('call-start:'),
    windowMs: 5 * 60 * 1000,
    limit: 10,
    keyGenerator: callRateLimitKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({
        success: false,
        code: 'CALL_RATE_LIMITED',
        message: 'Too many calls were started. Please wait a few minutes and try again.'
    })
});
const callInviteRateLimit = rateLimit({
    ...createCallRateLimitOptions('call-invite:'),
    windowMs: 5 * 60 * 1000,
    limit: 8,
    keyGenerator: callRateLimitKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({
        success: false,
        code: 'CALL_INVITE_RATE_LIMITED',
        message: 'Too many call invitations. Please wait a few minutes and try again.'
    })
});
const catchUpRateLimit = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({
        success: false,
        code: 'CATCHUP_RATE_LIMITED',
        message: 'Too many Catch Me Up requests. Please wait a few minutes and try again.'
    })
});
router.use(requireFirebaseAuth);

router.get('/conversations', getConversations);
router.get('/conversations/discover', searchJoinableConversations);
router.post('/conversations', createConversation);
router.post('/presence', updateOwnPresence);
router.post('/conversations/:conversationId/join', joinConversation);
router.post('/conversations/:conversationId/members', addChannelMembers);
router.delete('/conversations/:conversationId/channel', deleteChannel);
router.delete('/conversations/:conversationId', deleteConversationForMe);
router.get('/conversations/:conversationId/messages', getMessages);
router.post('/conversations/:conversationId/catch-up', catchUpRateLimit, catchUpConversation);
router.get('/conversations/:conversationId/catch-up/pending', getPendingCatchUpSummary);
router.post('/conversations/:conversationId/catch-up/share', catchUpRateLimit, shareCatchUpSummary);
router.post('/conversations/:conversationId/messages', createMessage);
router.delete('/conversations/:conversationId/messages/:messageId', deleteMessage);
router.delete('/conversations/:conversationId/messages', clearConversationMessages);
router.post('/conversations/:conversationId/read', markConversationRead);
router.patch('/conversations/:conversationId/messages/:messageId/:action', mutateMessage);
router.get('/conversations/:conversationId/calls', getCallHistory);
router.patch('/conversations/:conversationId/calls/read', markCallHistoryRead);
router.get('/calls/active', getActiveCalls);
router.get('/calls/history', getUserCallHistory);
router.post('/conversations/:conversationId/calls', callStartRateLimit, startCall);
router.post('/conversations/:conversationId/calls/:callId/invite', callInviteRateLimit, inviteCallParticipants);
router.post('/conversations/:conversationId/calls/:callId/join', joinInvitedCall);
router.post('/conversations/:conversationId/calls/:callId/decline-invite', declineInvitedCall);
router.post('/calls/:callId/leave', leaveCall);
router.post('/conversations/:conversationId/calls/:callId/:action', updateCall);

module.exports = router;
