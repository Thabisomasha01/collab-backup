const express = require('express');
const { issueLiveKitToken } = require('../controllers/livekitController');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');

const router = express.Router();

router.post('/token', requireFirebaseAuth, issueLiveKitToken);

module.exports = router;