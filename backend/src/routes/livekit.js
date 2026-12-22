const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { issueLiveKitToken, handleLiveKitWebhook } = require('../controllers/livekitController');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');
const { createCallRateLimitOptions, callRateLimitKey } = require('../config/callRateLimit');

const router = express.Router();
const liveKitWebhookRateLimit = rateLimit({
	...createCallRateLimitOptions('livekit-webhook:'),
	windowMs: 60 * 1000,
	limit: 600,
	standardHeaders: 'draft-7',
	legacyHeaders: false,
	handler: (_req, res) => res.status(429).json({
		success: false,
		code: 'LIVEKIT_WEBHOOK_RATE_LIMITED',
		message: 'Too many LiveKit webhook requests.'
	})
});
const liveKitTokenRateLimit = rateLimit({
	...createCallRateLimitOptions('livekit-token:'),
	windowMs: 5 * 60 * 1000,
	limit: 12,
	keyGenerator: callRateLimitKey,
	standardHeaders: 'draft-7',
	legacyHeaders: false,
	handler: (_req, res) => res.status(429).json({
		success: false,
		code: 'LIVEKIT_TOKEN_RATE_LIMITED',
		message: 'Too many call token requests. Please wait and try again.'
	})
});

router.post(
	'/webhook',
	liveKitWebhookRateLimit,
	express.raw({ type: ['application/webhook+json', 'application/json'], limit: '1mb' }),
	handleLiveKitWebhook
);
router.post('/token', express.json({ limit: '1mb' }), requireFirebaseAuth, liveKitTokenRateLimit, issueLiveKitToken);

module.exports = router;