const { Events, ActivityType } = require('discord.js');

module.exports = {
    name: Events.ClientReady,
    once: true,
    async execute(client) {
        console.warn(`Ready! Logged in as ${client.user.tag}`);

        client.user.setPresence({
            activities: [{
                name: 'Arknights: Endfield',
                type: ActivityType.Playing,
            }],
            status: 'online',
        });

        try {
            const { assertSqliteWritable } = require('../database/db');
            const User = require('../models/User');
            const Server = require('../models/Server');
            const scheduler = require('../utils/scheduler');

            try {
                assertSqliteWritable();
            } catch (permError) {
                console.error(`[Database] ${permError.message}`);
            }

            await User.sync();
            await Server.sync();
            console.warn('Database synced');

            await scheduler.initScheduler(client);
        } catch (error) {
            console.error('Failed to initialize:', error);
        }
    },
};
