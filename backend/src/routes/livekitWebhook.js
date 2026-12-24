const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { WebhookReceiver } = require('livekit-server-sdk');
const { getLiveKitConfig } = require('../config/livekit');
const { createCallRateLimitOptions } = require('../config/callRateLimit');
const { handleLiveKitWebhook } = require('../controllers/livekitController');

const router = express.Router();
const webhookRateLimit = rateLimit({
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

const verifyLiveKitWebhook = async (req, res, next) => {
    const liveKit = getLiveKitConfig();
    if (!liveKit.configured) {
        return res.status(503).json({
            success: false,
            code: 'LIVEKIT_NOT_CONFIGURED',
            message: 'Calling is temporarily unavailable.'
        });
    }

    const authorization = req.get('Authorization');
    if (!Buffer.isBuffer(req.body) || !authorization) {
        return res.status(401).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_UNAUTHORIZED',
            message: 'A valid LiveKit webhook signature is required.'
        });
    }

    try {
        const receiver = new WebhookReceiver(liveKit.apiKey, liveKit.apiSecret);
        req.liveKitWebhookEvent = await receiver.receive(req.body.toString('utf8'), authorization);
        return next();
    } catch (_error) {
        return res.status(401).json({
            success: false,
            code: 'LIVEKIT_WEBHOOK_UNAUTHORIZED',
            message: 'The LiveKit webhook signature or body is invalid.'
        });
    }
};

router.post(
    '/webhook',
    webhookRateLimit,
    express.raw({ type: 'application/webhook+json', limit: '1mb' }),
    verifyLiveKitWebhook,
    handleLiveKitWebhook
);

module.exports = router;