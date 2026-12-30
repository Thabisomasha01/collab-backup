const { createClient } = require('redis');

let redisClients = null;

const connectRedisClients = async () => {
    const url = String(process.env.REDIS_URL || '').trim();
    if (!url) return null;
    if (redisClients) return redisClients;

    const publisher = createClient({ url });
    const subscriber = publisher.duplicate();
    publisher.on('error', error => {
        console.error('Redis publisher error:', error.message);
    });
    subscriber.on('error', error => {
        console.error('Redis subscriber error:', error.message);
    });

    try {
        await Promise.all([publisher.connect(), subscriber.connect()]);
        redisClients = { publisher, subscriber };
        return redisClients;
    } catch (error) {
        await Promise.allSettled([
            publisher.isOpen ? publisher.quit() : publisher.disconnect(),
            subscriber.isOpen ? subscriber.quit() : subscriber.disconnect()
        ]);
        console.warn('[AI Studio] Redis not connected — running without Redis adapter:', error.message || error);
        return null;
    }
};

const closeRedisClients = async () => {
    if (!redisClients) return;
    const { publisher, subscriber } = redisClients;
    redisClients = null;
    await Promise.allSettled([
        publisher.isOpen ? publisher.quit() : publisher.disconnect(),
        subscriber.isOpen ? subscriber.quit() : subscriber.disconnect()
    ]);
};

const getRedisPublisher = () => redisClients?.publisher || null;

module.exports = { connectRedisClients, closeRedisClients, getRedisPublisher };