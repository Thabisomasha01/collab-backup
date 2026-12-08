const express = require('express');
const { requireFirebaseAuth } = require('../middleware/requireFirebaseAuth');
const {
    createAuthorizationUrl,
    consumeOAuthState,
    finishAuthorization,
    getGoogleCalendarStatus,
    disconnectGoogleCalendar,
    syncGoogleCalendar
} = require('../services/googleCalendarService');

const router = express.Router();
const frontendUrl = () => {
    try {
        return new URL(process.env.FRONTEND_URL || 'http://localhost:3000').origin;
    } catch {
        return 'http://localhost:3000';
    }
};

router.get('/status', requireFirebaseAuth, async (req, res) => {
    try {
        return res.status(200).json({ success: true, data: await getGoogleCalendarStatus(req.firebaseUid) });
    } catch (error) {
        console.error('Google Calendar status failed:', error.message);
        return res.status(500).json({ success: false, code: 'GOOGLE_CALENDAR_STATUS_FAILED', message: 'Google Calendar connection status could not be loaded.' });
    }
});

router.get('/connect', requireFirebaseAuth, async (req, res) => {
    try {
        return res.status(200).json({ success: true, data: { authorizationUrl: await createAuthorizationUrl(req.firebaseUid) } });
    } catch (error) {
        console.error('Google Calendar authorization setup failed:', error.message);
        return res.status(503).json({ success: false, code: 'GOOGLE_CALENDAR_NOT_CONFIGURED', message: 'Google Calendar connection is not available right now.' });
    }
});

router.get('/callback', async (req, res) => {
    const redirect = new URL(frontendUrl());
    const state = String(req.query.state || '');
    try {
        const firebaseUid = await consumeOAuthState(state);
        if (!firebaseUid) {
            redirect.searchParams.set('googleCalendar', 'invalid-state');
            return res.redirect(302, redirect.toString());
        }
        if (req.query.error) {
            redirect.searchParams.set('googleCalendar', 'denied');
            return res.redirect(302, redirect.toString());
        }
        const code = String(req.query.code || '');
        if (!code) {
            redirect.searchParams.set('googleCalendar', 'failed');
            return res.redirect(302, redirect.toString());
        }
        await finishAuthorization(code, firebaseUid);
        redirect.searchParams.set('googleCalendar', 'connected');
        return res.redirect(302, redirect.toString());
    } catch (error) {
        console.error('Google Calendar OAuth callback failed:', error.message);
        redirect.searchParams.set('googleCalendar', 'failed');
        return res.redirect(302, redirect.toString());
    }
});

router.post('/sync', requireFirebaseAuth, async (req, res) => {
    try {
        const stats = await syncGoogleCalendar(req.firebaseUid);
        return res.status(200).json({ success: true, data: { stats } });
    } catch (error) {
        const status = Number(error.status) || 500;
        if (status >= 500) console.error('Google Calendar sync failed:', error.message);
        return res.status(status).json({
            success: false,
            code: status === 409 ? 'GOOGLE_CALENDAR_NOT_CONNECTED' : 'GOOGLE_CALENDAR_SYNC_FAILED',
            message: status === 409 ? error.message : 'Google Calendar synchronization failed. Reconnect Google Calendar if this continues.'
        });
    }
});

router.delete('/disconnect', requireFirebaseAuth, async (req, res) => {
    try {
        await disconnectGoogleCalendar(req.firebaseUid);
        return res.status(200).json({ success: true, data: { connected: false } });
    } catch (error) {
        console.error('Google Calendar disconnect failed:', error.message);
        return res.status(500).json({ success: false, code: 'GOOGLE_CALENDAR_DISCONNECT_FAILED', message: 'Google Calendar could not be disconnected.' });
    }
});

module.exports = router;
