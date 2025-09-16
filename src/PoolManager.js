// src/PoolManager.js - Dynamic Pool Management

const EventEmitter = require('events');
const Logger = require('./utils/Logger');

class PoolManager extends EventEmitter {
    constructor(serverController, configManager) {
        super();
        this.controller = serverController;
        this.config = configManager;
        this.logger = new Logger('PoolManager');
        
        this.warmPool = new Set();
        this.reservedServers = new Map();
        this.metrics = {
            totalRequests: 0,
            fulfilledRequests: 0,
            poolHits: 0,
            poolMisses: 0,
            averageWaitTime: 0
        };
        
        this.checkInterval = null;
        this.isRunning = false;
    }

    async start() {
        if (this.isRunning) {
            this.logger.warn('Pool manager already running');
            return;
        }

        if (!this.config.get('pool.enabled', true)) {
            this.logger.info('Pool management is disabled');
            return;
        }

        this.isRunning = true;
        this.logger.info('Starting pool manager');

        // Initial pool creation
        await this.scaleToMin();

        // Start monitoring
        this.startMonitoring();

        // Setup event listeners
        this.setupEventListeners();

        this.logger.info('Pool manager started');
    }

    async stop() {
        if (!this.isRunning) return;

        this.isRunning = false;
        this.logger.info('Stopping pool manager');

        // Stop monitoring
        if (this.checkInterval) {
            clearInterval(this.checkInterval);
            this.checkInterval = null;
        }

        // Shutdown warm pool
        await this.drainPool();

        this.logger.info('Pool manager stopped');
    }

    setupEventListeners() {
        // Listen for server requests
        this.controller.on('serverRequested', async (request) => {
            await this.handleServerRequest(request);
        });

        // Listen for server releases
        this.controller.on('serverReleased', async (serverId) => {
            await this.handleServerRelease(serverId);
        });

        // Listen for server crashes
        this.controller.on('serverCrash', async ({ serverId }) => {
            await this.handleServerCrash(serverId);
        });
    }

    startMonitoring() {
        const interval = this.config.get('pool.checkInterval', 30000);
        
        this.checkInterval = setInterval(async () => {
            await this.checkPoolHealth();
        }, interval);
    }

    async checkPoolHealth() {
        try {
            const currentSize = this.warmPool.size;
            const minSize = this.config.get('pool.minWarm', 2);
            const maxSize = this.config.get('pool.maxWarm', 5);
            
            // Calculate demand
            const demand = await this.calculateDemand();
            
            // Scale based on demand
            if (demand > this.config.get('pool.scaleUpThreshold', 0.8)) {
                await this.scaleUp();
            } else if (demand < this.config.get('pool.scaleDownThreshold', 0.3)) {
                await this.scaleDown();
            } else if (currentSize < minSize) {
                await this.scaleToMin();
            }
            
            // Clean up unhealthy servers
            await this.removeUnhealthyServers();
            
            // Record metrics
            await this.recordMetrics();
            
        } catch (error) {
            this.logger.error(`Pool health check failed: ${error.message}`);
        }
    }

    async calculateDemand() {
        const totalServers = this.controller.servers.size;
        const maxServers = this.config.get('dynamicServers.maxServers', 20);
        
        if (maxServers === 0) return 0;
        
        const utilization = totalServers / maxServers;
        
        // Factor in reserved servers
        const reservedCount = this.reservedServers.size;
        const warmCount = this.warmPool.size;
        const availableWarm = warmCount - reservedCount;
        
        // If we have no available warm servers, demand is high
        if (availableWarm <= 0) {
            return 1.0;
        }
        
        // Calculate based on recent request patterns
        const recentRequests = this.getRecentRequestRate();
        const capacity = availableWarm * 60; // Assume 60 requests/min per server
        
        const requestDemand = capacity > 0 ? recentRequests / capacity : 1.0;
        
        // Combine utilization and request demand
        return Math.min(1.0, (utilization + requestDemand) / 2);
    }

    getRecentRequestRate() {
        // TODO: Implement request rate tracking
        // For now, return a placeholder
        return 10; // requests per minute
    }

    async scaleUp() {
        const current = this.warmPool.size;
        const max = this.config.get('pool.maxWarm', 5);
        const increment = Math.ceil((max - current) * 0.5); // Scale up by 50%
        
        if (current >= max) {
            this.logger.debug('Pool at maximum size');
            return;
        }
        
        const target = Math.min(max, current + increment);
        this.logger.info(`Scaling up pool from ${current} to ${target}`);
        
        const promises = [];
        for (let i = current; i < target; i++) {
            promises.push(this.addServerToPool());
        }
        
        await Promise.allSettled(promises);
    }

    async scaleDown() {
        const current = this.warmPool.size;
        const min = this.config.get('pool.minWarm', 2);
        const decrement = Math.ceil((current - min) * 0.3); // Scale down by 30%
        
        if (current <= min) {
            this.logger.debug('Pool at minimum size');
            return;
        }
        
        const target = Math.max(min, current - decrement);
        this.logger.info(`Scaling down pool from ${current} to ${target}`);
        
        const toRemove = current - target;
        const servers = Array.from(this.warmPool).slice(0, toRemove);
        
        for (const serverId of servers) {
            if (!this.reservedServers.has(serverId)) {
                await this.removeServerFromPool(serverId);
            }
        }
    }

    async scaleToMin() {
        const current = this.warmPool.size;
        const min = this.config.get('pool.minWarm', 2);
        
        if (current >= min) return;
        
        this.logger.info(`Scaling pool to minimum size: ${min}`);
        
        const needed = min - current;
        const promises = [];
        
        for (let i = 0; i < needed; i++) {
            promises.push(this.addServerToPool());
        }
        
        await Promise.allSettled(promises);
    }

    async addServerToPool() {
        try {
            const gameType = this.config.get('dynamicServers.defaultTemplate', 'bridge');
            
            const server = await this.controller.startDynamicServer({
                gameType,
                isWarmPool: true
            });
            
            if (server) {
                this.warmPool.add(server.id);
                this.logger.info(`Added server ${server.id} to warm pool`);
                this.emit('serverAddedToPool', server);
                return server;
            }
        } catch (error) {
            this.logger.error(`Failed to add server to pool: ${error.message}`);
        }
        
        return null;
    }

    async removeServerFromPool(serverId) {
        if (!this.warmPool.has(serverId)) return;
        
        try {
            await this.controller.stopDynamicServer(serverId);
            this.warmPool.delete(serverId);
            this.logger.info(`Removed server ${serverId} from warm pool`);
            this.emit('serverRemovedFromPool', serverId);
        } catch (error) {
            this.logger.error(`Failed to remove server from pool: ${error.message}`);
        }
    }

    async handleServerRequest(request) {
        const startTime = Date.now();
        this.metrics.totalRequests++;
        
        const {
            gameType,
            requester,
            priority = 'normal',
            requirements = {}
        } = request;
        
        this.logger.info(`Server requested: ${gameType} by ${requester}`);
        
        // Try to fulfill from warm pool
        const warmServer = await this.getWarmServer(gameType);
        
        if (warmServer) {
            this.metrics.poolHits++;
            const waitTime = Date.now() - startTime;
            this.updateAverageWaitTime(waitTime);
            
            await this.assignServer(warmServer, request);
            this.metrics.fulfilledRequests++;
            
            // Replenish pool
            this.addServerToPool().catch(err => {
                this.logger.error(`Failed to replenish pool: ${err.message}`);
            });
            
            return warmServer;
        }
        
        // No warm server available, create new one
        this.metrics.poolMisses++;
        
        try {
            const server = await this.controller.startDynamicServer({
                gameType,
                requestId: request.id,
                customConfig: requirements
            });
            
            if (server) {
                const waitTime = Date.now() - startTime;
                this.updateAverageWaitTime(waitTime);
                this.metrics.fulfilledRequests++;
                
                this.emit('serverAssigned', {
                    server,
                    request,
                    waitTime
                });
                
                return server;
            }
        } catch (error) {
            this.logger.error(`Failed to create server for request: ${error.message}`);
        }
        
        this.emit('requestFailed', request);
        return null;
    }

    async getWarmServer(gameType) {
        // Find a matching warm server
        for (const serverId of this.warmPool) {
            if (this.reservedServers.has(serverId)) continue;
            
            const server = this.controller.getServer(serverId);
            
            if (server && 
                server.status === 'ready' && 
                (server.gameType === gameType || !server.gameType)) {
                
                // Reserve the server
                this.reservedServers.set(serverId, Date.now());
                
                // Remove from warm pool
                this.warmPool.delete(serverId);
                
                return server;
            }
        }
        
        return null;
    }

    async assignServer(server, request) {
        // Configure server for specific game type if needed
        if (request.gameType && server.gameType !== request.gameType) {
            await this.reconfigureServer(server, request.gameType);
        }
        
        // Update server metadata
        server.metadata = {
            ...server.metadata,
            assignedTo: request.requester,
            assignedAt: Date.now(),
            requestId: request.id
        };
        
        this.emit('serverAssigned', {
            server,
            request,
            fromPool: true
        });
        
        this.logger.info(`Assigned server ${server.id} to ${request.requester}`);
    }

    async reconfigureServer(server, gameType) {
        this.logger.info(`Reconfiguring server ${server.id} for ${gameType}`);
        
        // Send reconfiguration command to server
        await this.controller.sendCommand(server.id, `changegame ${gameType}`);
        
        // Update server properties
        server.gameType = gameType;
        
        // Load appropriate plugins
        const template = this.config.getGameTemplate(gameType);
        if (template && template.plugins) {
            // TODO: Implement dynamic plugin loading
            this.logger.warn('Dynamic plugin loading not yet implemented');
        }
    }

    async handleServerRelease(serverId) {
        this.reservedServers.delete(serverId);
        
        const server = this.controller.getServer(serverId);
        if (!server || server.type !== 'dynamic') return;
        
        // Check if server should be returned to pool or stopped
        const shouldReturnToPool = 
            this.warmPool.size < this.config.get('pool.maxWarm', 5) &&
            server.status === 'ready' &&
            server.players.length === 0;
        
        if (shouldReturnToPool) {
            // Reset server
            await this.resetServer(server);
            
            // Add back to warm pool
            this.warmPool.add(serverId);
            this.logger.info(`Returned server ${serverId} to warm pool`);
        } else {
            // Stop the server
            await this.controller.stopDynamicServer(serverId);
        }
    }

    async resetServer(server) {
        this.logger.debug(`Resetting server ${server.id}`);
        
        // Clear metadata
        server.metadata = {};
        
        // Reset world if needed
        if (this.config.get('pool.resetWorlds', true)) {
            await this.controller.sendCommand(server.id, 'resetworld');
        }
        
        // Clear player data
        server.players = [];
    }

    async handleServerCrash(serverId) {
        // Remove from warm pool if present
        this.warmPool.delete(serverId);
        this.reservedServers.delete(serverId);
        
        // Replace crashed warm server
        if (this.warmPool.size < this.config.get('pool.minWarm', 2)) {
            this.addServerToPool().catch(err => {
                this.logger.error(`Failed to replace crashed server: ${err.message}`);
            });
        }
    }

    async removeUnhealthyServers() {
        const unhealthy = [];
        
        for (const serverId of this.warmPool) {
            const server = this.controller.getServer(serverId);
            
            if (!server) {
                unhealthy.push(serverId);
            } else if (server.status === 'stopped' || server.status === 'failed') {
                unhealthy.push(serverId);
            } else if (server.healthChecks && server.healthChecks.failed > 5) {
                // Increased threshold from 2 to 5
                unhealthy.push(serverId);
            }
            // Don't remove servers just because they're 'starting' or 'created'
        }
        
        for (const serverId of unhealthy) {
            this.logger.warn(`Removing unhealthy server ${serverId} from pool`);
            await this.removeServerFromPool(serverId);
        }
    }

    async drainPool() {
        this.logger.info('Draining warm pool');
        
        const servers = Array.from(this.warmPool);
        
        for (const serverId of servers) {
            await this.removeServerFromPool(serverId);
        }
        
        this.warmPool.clear();
        this.reservedServers.clear();
    }

    updateAverageWaitTime(waitTime) {
        const alpha = 0.2; // Exponential moving average factor
        this.metrics.averageWaitTime = 
            alpha * waitTime + (1 - alpha) * this.metrics.averageWaitTime;
    }

    async recordMetrics() {
        const metrics = {
            poolSize: this.warmPool.size,
            reservedServers: this.reservedServers.size,
            totalRequests: this.metrics.totalRequests,
            poolHitRate: this.metrics.totalRequests > 0 
                ? this.metrics.poolHits / this.metrics.totalRequests 
                : 0,
            averageWaitTime: this.metrics.averageWaitTime
        };
        
        this.emit('metrics', metrics);
        
        // Log metrics periodically
        this.logger.debug(`Pool metrics: ${JSON.stringify(metrics)}`);
    }

    getStatus() {
        return {
            isRunning: this.isRunning,
            warmPoolSize: this.warmPool.size,
            reservedServers: this.reservedServers.size,
            warmServers: Array.from(this.warmPool),
            metrics: this.metrics,
            config: {
                minWarm: this.config.get('pool.minWarm'),
                maxWarm: this.config.get('pool.maxWarm'),
                enabled: this.config.get('pool.enabled')
            }
        };
    }
}

module.exports = PoolManager;