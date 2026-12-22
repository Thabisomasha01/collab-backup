const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const app = require('./app');
const {
    connectDB,
    closeDB,
    isDatabaseConnected,
    isDatabaseConfigured
} = require('./src/config/db');
const { initializeFirebaseAdmin } = require('./src/config/firebaseAdmin');
const { runMigrations } = require('./src/config/runMigrations');
const { createServer } = require('node:http');
const { attachMessageSocket, sweepStalePresence } = require('./src/realtime/messageSocket');
const { closeRedisClients } = require('./src/config/redis');
const { sweepExpiredMessageCalls } = require('./src/controllers/messageCallController');
const { sweepTaskDeadlines } = require('./src/services/taskDeadlineService');
const { syncAllConnectedGoogleCalendars } = require('./src/services/googleCalendarService');

const PORT = Number(process.env.PORT) || 3000;
let migrationsReady = false;
let initPromise = null;

const initServices = async () => {
    if (initPromise) return initPromise;

    initPromise = (async () => {
        initializeFirebaseAdmin();
        try {
            await connectDB();
            if (isDatabaseConnected()) {
                await runMigrations();
                migrationsReady = true;
            }
        } catch (error) {
            console.error('PostgreSQL initialization error:', error.message || error);
        }
    })();

    return initPromise;
};

if (!process.env.VERCEL) {
    const runTaskDeadlineSweep = async () => {
        try {
            await sweepTaskDeadlines();
        } catch (error) {
            console.error('Task deadline sweep failed:', error.message || error);
        }
    };

    let googleSyncSweepRunning = false;
    let messageCallSweepRunning = false;
    const runMessageCallSweep = async () => {
        if (messageCallSweepRunning || !isDatabaseConnected() || !migrationsReady) return;
        messageCallSweepRunning = true;
        try {
            await sweepExpiredMessageCalls();
        } catch (error) {
            console.error('Message call expiry sweep failed:', error.message || error);
        } finally {
            messageCallSweepRunning = false;
        }
    };

    const runGoogleCalendarSweep = async () => {
        if (googleSyncSweepRunning || !isDatabaseConnected() || !migrationsReady) return;
        googleSyncSweepRunning = true;
        try {
            await syncAllConnectedGoogleCalendars();
        } catch (error) {
            console.error('Google Calendar background sync failed:', error.message || error);
        } finally {
            googleSyncSweepRunning = false;
        }
    };

    const retryDatabaseConnection = async () => {
        try {
            if (!isDatabaseConnected()) await connectDB();
            if (!migrationsReady) {
                await runMigrations();
                migrationsReady = true;
            }
        } catch (error) {
            console.error('PostgreSQL recovery failed:', error.message || error);
        }
    };

    let presenceSweepRunning = false;
    const runPresenceSweep = async () => {
        if (presenceSweepRunning || !isDatabaseConnected() || !migrationsReady) return;
        presenceSweepRunning = true;
        try {
            await sweepStalePresence();
        } catch (error) {
            console.error('Message presence sweep failed:', error.message || error);
        } finally {
            presenceSweepRunning = false;
        }
    };

    const startServer = async () => {
        console.log('🚀 Starting backend...');

        const server = createServer(app);
        const io = await attachMessageSocket(server);
        server.listen(PORT, '0.0.0.0', () => {
            console.log(`Server running on port ${PORT}`);
        });

        // Initialize Firebase, Neon PostgreSQL, and migrations in the background
        initServices().then(() => {
            if (migrationsReady) {
                runTaskDeadlineSweep();
                runMessageCallSweep();
                runPresenceSweep();
                runGoogleCalendarSweep();
            }
        });

        const deadlineSweepTimer = isDatabaseConfigured()
            ? setInterval(async () => {
                if (!isDatabaseConnected() || !migrationsReady) {
                    await retryDatabaseConnection();
                }
                if (isDatabaseConnected() && migrationsReady) {
                    await runTaskDeadlineSweep();
                }
            }, 60 * 1000)
            : null;

        const googleCalendarSyncTimer = isDatabaseConfigured()
            ? setInterval(runGoogleCalendarSweep, 5 * 60 * 1000)
            : null;
        const messageCallSweepTimer = isDatabaseConfigured()
            ? setInterval(runMessageCallSweep, 5 * 1000)
            : null;
        const messagePresenceSweepTimer = isDatabaseConfigured()
            ? setInterval(runPresenceSweep, 30 * 1000)
            : null;

        const shutdown = async (signal) => {
            console.log(`${signal} received. Shutting down...`);
            if (deadlineSweepTimer) clearInterval(deadlineSweepTimer);
            if (googleCalendarSyncTimer) clearInterval(googleCalendarSyncTimer);
            if (messageCallSweepTimer) clearInterval(messageCallSweepTimer);
            if (messagePresenceSweepTimer) clearInterval(messagePresenceSweepTimer);
            io.close(async () => {
                try {
                    await closeRedisClients();
                    await closeDB();
                    process.exit(0);
                } catch (error) {
                    process.exit(1);
                }
            });
        };

        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('SIGINT', () => shutdown('SIGINT'));
    };

    startServer().catch(error => {
        console.error('Unable to start backend:', error.message || error);
        process.exitCode = 1;
    });
}

module.exports = app;
