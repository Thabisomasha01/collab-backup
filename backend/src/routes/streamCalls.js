const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { StreamClient } = require('@stream-io/node-sdk');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');
const { createCallRateLimitOptions, callRateLimitKey } = require('../config/callRateLimit');

const router = express.Router();
const streamTokenRateLimit = rateLimit({
    ...createCallRateLimitOptions('stream-token:'),
    windowMs: 5 * 60 * 1000,
    limit: 12,
    keyGenerator: callRateLimitKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({
        success: false,
        code: 'STREAM_TOKEN_RATE_LIMITED',
        message: 'Too many call token requests. Please wait a few minutes and try again.'
    })
});

function getStreamClient() {
    const apiKey = String(process.env.STREAM_API_KEY || '').trim();
    const secret = String(process.env.STREAM_API_SECRET || '').trim();
    if (!apiKey || !secret) {
        throw new Error('Missing STREAM_API_KEY or STREAM_API_SECRET');
    }
    return { apiKey, client: new StreamClient(apiKey, secret) };
}

router.post('/token', requireFirebaseAuth, streamTokenRateLimit, (req, res) => {
    try {
        const { apiKey, client } = getStreamClient();
        const uid = req.firebaseUid;
        const token = client.generateUserToken({
            user_id: uid,
            validity_in_seconds: 3600
        });

        const firebaseUser = req.firebaseUser || {};
        return res.json({
            apiKey,
            token,
            user: {
                id: uid,
                name: firebaseUser.name || req.firebaseEmail || uid
            }
        });
    } catch (error) {
        console.error('Stream token error:', error.message);
        return res.status(500).json({
            success: false,
            code: 'STREAM_TOKEN_FAILED',
            error: 'Failed to create call token'
        });
    }
});

module.exports = router;
