const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { issueLiveKitToken } = require('../controllers/livekitController');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');
const { createCallRateLimitOptions, callRateLimitKey } = require('../config/callRateLimit');

const router = express.Router();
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

router.post('/token', express.json({ limit: '1mb' }), requireFirebaseAuth, liveKitTokenRateLimit, issueLiveKitToken);

module.exports = router;