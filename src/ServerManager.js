// src/ServerManager.js - Main entry point
const ConfigManager = require('./ConfigManager');
const ServerController = require('./ServerController');
const RedisManager = require('./RedisManager');
const PoolManager = require('./PoolManager');
const ApiServer = require('../api/ApiServer');
const Logger = require('./utils/Logger');

class ServerManager {
    constructor() {
        this.logger = new Logger('ServerManager');
        this.config = new ConfigManager();
        this.redis = new RedisManager(this.config);
        this.controller = new ServerController(this.config, this.redis);
        this.pool = new PoolManager(this.controller, this.config);
        this.api = new ApiServer(this);
    }

    async start() {
        this.logger.info('Starting Server Manager...');
        
        await this.config.load();
        await this.redis.connect();
        await this.controller.initialize();
        await this.pool.start();
        await this.api.start();
        
        this.logger.info('Server Manager started successfully');
    }
}

if (require.main === module) {
    const manager = new ServerManager();
    manager.start().catch(err => {
        console.error('Failed to start:', err);
        process.exit(1);
    });
}

module.exports = ServerManager;