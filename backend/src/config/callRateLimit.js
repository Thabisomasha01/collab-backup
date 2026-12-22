const { RedisStore } = require('rate-limit-redis');
const { getRedisPublisher } = require('./redis');

const createCallRateLimitOptions = prefix => {
    if (!String(process.env.REDIS_URL || '').trim()) return {};

    return {
        store: new RedisStore({
            prefix,
            sendCommand: (...command) => {
                const client = getRedisPublisher();
                if (!client?.isOpen) throw new Error('Redis rate-limit store is unavailable.');
                return client.sendCommand(command);
            }
        })
    };
};

const callRateLimitKey = req => `uid:${req.firebaseUid}`;

module.exports = { createCallRateLimitOptions, callRateLimitKey };