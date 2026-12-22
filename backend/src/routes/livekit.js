const express = require('express');
const { issueLiveKitToken, handleLiveKitWebhook } = require('../controllers/livekitController');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');

const router = express.Router();

router.post(
	'/webhook',
	express.raw({ type: ['application/webhook+json', 'application/json'], limit: '1mb' }),
	handleLiveKitWebhook
);
router.post('/token', express.json({ limit: '1mb' }), requireFirebaseAuth, issueLiveKitToken);

module.exports = router;