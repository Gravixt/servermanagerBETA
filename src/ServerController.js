// src/ServerController.js - Server Lifecycle Management

const { spawn } = require('child_process');
const fs = require('fs-extra');
const path = require('path');
const EventEmitter = require('events');
const { v4: uuidv4 } = require('uuid');
const Logger = require('./utils/Logger');
const NetworkManager = require('./NetworkManager');
const PluginBridge = require('./PluginBridge');

class ServerController extends EventEmitter {
    constructor(configManager, redisManager) {
        super();
        this.config = configManager;
        this.redis = redisManager;
        this.servers = new Map();
        this.staticServers = new Map();
        this.proxy = null;
        this.network = new NetworkManager(configManager);
        this.pluginBridge = new PluginBridge(this, redisManager);
        this.logger = new Logger('ServerController');
        this.nextId = 1;
    }

    async initialize() {
        this.logger.info('Initializing server controller...');
        
        // Setup plugin bridge
        await this.pluginBridge.initialize();
        
        // Auto-start static servers
        await this.startStaticServers();
        
        // Start proxy if configured
        const proxyConfig = this.config.get('proxy');
        if (proxyConfig && proxyConfig.enabled && proxyConfig.autoStart) {
            // Wait a bit for servers to start first
            setTimeout(() => {
                this.startProxy().catch(err => {
                    this.logger.error(`Failed to start proxy: ${err.message}`);
                });
            }, 5000);
        }
        
        // Setup cleanup handlers
        this.setupCleanupHandlers();
        
        this.logger.info('Server controller initialized');
    }

    async startStaticServers() {
        const staticServers = this.config.get('staticServers', {});
        
        for (const [name, serverConfig] of Object.entries(staticServers)) {
            if (serverConfig.autoStart) {
                try {
                    await this.startStaticServer(name);
                } catch (error) {
                    this.logger.error(`Failed to start static server ${name}: ${error.message}`);
                }
            }
        }
    }

    async startStaticServer(name) {
        if (this.staticServers.has(name)) {
            throw new Error(`Static server ${name} is already running`);
        }

        const serverConfig = this.config.getStaticServerConfig(name);
        if (!serverConfig) {
            throw new Error(`Static server ${name} not configured`);
        }

        this.logger.info(`Starting static server: ${name}`);
        
        const server = await this.createServer({
            id: name,
            type: 'static',
            ...serverConfig
        });
        
        this.staticServers.set(name, server);
        
        await this.startServer(server);
        
        this.emit('staticServerStarted', server);
        
        return server;
    }

    async stopStaticServer(name) {
        const server = this.staticServers.get(name);
        if (!server) {
            throw new Error(`Static server ${name} not found`);
        }

        await this.stopServer(server);
        
        this.staticServers.delete(name);
        
        this.emit('staticServerStopped', name);
    }

    async startDynamicServer(options = {}) {
        const {
            gameType = this.config.get('dynamicServers.defaultTemplate'),
            requestId = uuidv4(),
            playerCount = null,
            customConfig = {}
        } = options;

        const serverId = this.generateServerId(gameType);
        const port = await this.network.allocatePort();
        
        if (!port) {
            throw new Error('No available ports');
        }

        const gameTemplate = this.config.getGameTemplate(gameType);
        if (!gameTemplate) {
            throw new Error(`Game template ${gameType} not found`);
        }

        this.logger.info(`Starting dynamic server: ${serverId} on port ${port}`);
        
        const server = await this.createServer({
            id: serverId,
            type: 'dynamic',
            gameType,
            port,
            requestId,
            ...gameTemplate,
            ...customConfig
        });
        
        this.servers.set(serverId, server);
        
        await this.startServer(server);
        
        this.emit('dynamicServerStarted', server);
        
        // Notify plugins about new server
        await this.pluginBridge.notifyServerReady(server);
        
        return server;
    }

    async stopDynamicServer(serverId) {
        const server = this.servers.get(serverId);
        if (!server) {
            throw new Error(`Server ${serverId} not found`);
        }

        await this.stopServer(server);
        
        this.servers.delete(serverId);
        
        // Release port
        await this.network.releasePort(server.port);
        
        // Clean up server directory
        if (server.cleanupOnStop !== false) {
            await this.cleanupServerDirectory(server);
        }
        
        this.emit('dynamicServerStopped', serverId);
    }

    async createServer(options) {
        const {
            id,
            type,
            gameType,
            port,
            jar,
            configTemplate = 'minimal',
            plugins = [],
            worldType = 'void',
            maxPlayers = 20,
            requestId
        } = options;

        const jarConfig = this.config.getJarConfig(jar);
        if (!jarConfig) {
            throw new Error(`JAR configuration not found: ${jar}`);
        }

        const serverDir = this.getServerDirectory(id, type);
        await fs.ensureDir(serverDir);

        // Generate configuration
        const config = await this.config.generateServerConfig(id, {
            template: configTemplate,
            gameType,
            plugins,
            port,
            settings: {
                'max-players': maxPlayers,
                'level-type': worldType === 'void' ? 'FLAT' : 'DEFAULT'
            }
        });

        // Write configuration files
        await this.config.writeServerConfig(serverDir, config);

        // Copy plugins
        await this.copyPlugins(serverDir, plugins);

        const server = {
            id,
            type,
            gameType,
            port,
            jarConfig,
            directory: serverDir,
            process: null,
            pid: null,
            status: 'created',
            players: [],
            console: [],
            maxConsoleLines: 500,
            startedAt: null,
            requestId,
            configTemplate,
            plugins,
            worldType,
            maxPlayers,
            metadata: {},
            healthChecks: {
                failed: 0,
                lastCheck: null
            }
        };

        return server;
    }

    async startServer(server) {
        const jarPath = path.resolve(server.jarConfig.path);
        
        if (!await fs.pathExists(jarPath)) {
            throw new Error(`JAR file not found: ${jarPath}`);
        }

        const javaPath = this.config.getJavaPath(server.jarConfig.javaVersion);
        
        const args = this.buildJavaArgs(server.jarConfig, jarPath);
        
        this.logger.info(`Starting server ${server.id} with Java ${server.jarConfig.javaVersion}`);
        
        const serverProcess = spawn(javaPath, args, {
            cwd: server.directory,
            shell: false
        });

        server.process = serverProcess;
        server.pid = serverProcess.pid;
        server.status = 'starting';
        server.startedAt = Date.now();

        this.setupProcessHandlers(server, serverProcess);

        // Wait for server to be ready
        const ready = await this.waitForReady(server);
        
        if (!ready) {
            throw new Error(`Server ${server.id} failed to start`);
        }

        server.status = 'running';
        
        // Start health checks
        this.startHealthChecks(server);
        
        return server;
    }

    async stopServer(server) {
        this.logger.info(`Stopping server ${server.id}`);
        
        // Stop health checks
        if (server.healthCheckInterval) {
            clearInterval(server.healthCheckInterval);
        }

        server.status = 'stopping';
        
        if (server.process && !server.process.killed) {
            // Try graceful shutdown
            server.process.stdin.write('stop\n');
            
            // Wait for graceful shutdown
            await new Promise(resolve => {
                let timeout = setTimeout(() => {
                    if (!server.process.killed) {
                        this.logger.warn(`Force killing server ${server.id}`);
                        server.process.kill('SIGKILL');
                    }
                    resolve();
                }, 10000); // 10 second timeout
                
                server.process.once('exit', () => {
                    clearTimeout(timeout);
                    resolve();
                });
            });
        }

        server.status = 'stopped';
        server.process = null;
        server.pid = null;
    }

    buildJavaArgs(jarConfig, jarPath) {
        const args = [
            `-Xmx${jarConfig.maxMemory || '2G'}`,
            `-Xms${jarConfig.minMemory || '512M'}`
        ];

        if (jarConfig.flags) {
            args.push(...jarConfig.flags);
        }

        args.push('-jar', jarPath, 'nogui');
        
        return args;
    }

    setupProcessHandlers(server, process) {
        process.stdout.on('data', (data) => {
            const lines = data.toString().split('\n').filter(line => line.trim());
            
            for (const line of lines) {
                this.handleConsoleOutput(server, line);
            }
        });

        process.stderr.on('data', (data) => {
            this.logger.error(`[${server.id}] ${data}`);
            this.handleConsoleOutput(server, `[ERROR] ${data}`);
        });

        process.on('exit', (code) => {
            this.logger.info(`[${server.id}] Process exited with code ${code}`);
            this.handleServerExit(server, code);
        });

        process.on('error', (error) => {
            this.logger.error(`[${server.id}] Process error: ${error.message}`);
            this.handleServerError(server, error);
        });
    }

    handleConsoleOutput(server, line) {
        // Add to console buffer
        server.console.push({
            timestamp: Date.now(),
            line
        });

        // Trim console buffer
        if (server.console.length > server.maxConsoleLines) {
            server.console.shift();
        }

        // Emit console event
        this.emit('console', {
            serverId: server.id,
            line
        });

        // Parse important messages
        this.parseConsoleMessage(server, line);
    }

    parseConsoleMessage(server, line) {
        // Server ready detection - look for "Done" message
        if (line.includes('Done (') && line.includes('s)!')) {
            this.logger.info(`Server ${server.id} is ready`);
            server.status = 'ready';
            this.emit('serverReady', server);
            
            // Notify Redis that server is ready
            if (this.redis && this.redis.connected) {
                this.redis.notifyServerRegistered(server);
            }
        }

        // Player join/quit detection - handle different log formats
        if (line.includes('joined the game') || line.includes('UUID of player')) {
            let playerName = null;
            // Try different patterns
            const patterns = [
                /(\w+) joined the game/,
                /UUID of player (\w+) is/,
                /\[Server\] (\w+) joined the game/
            ];
            
            for (const pattern of patterns) {
                const match = line.match(pattern);
                if (match) {
                    playerName = match[1];
                    break;
                }
            }
            
            if (playerName) {
                this.handlePlayerJoin(server, playerName);
            }
        }

        if (line.includes('left the game') || line.includes('lost connection')) {
            let playerName = null;
            const patterns = [
                /(\w+) left the game/,
                /(\w+) lost connection/,
                /\[Server\] (\w+) left the game/
            ];
            
            for (const pattern of patterns) {
                const match = line.match(pattern);
                if (match) {
                    playerName = match[1];
                    break;
                }
            }
            
            if (playerName) {
                this.handlePlayerQuit(server, playerName);
            }
        }

        // Error detection
        if (line.toLowerCase().includes('error') || line.includes('Exception')) {
            this.logger.error(`Error in server ${server.id}: ${line}`);
            this.emit('serverError', {
                serverId: server.id,
                error: line
            });
        }
    }

    handlePlayerJoin(server, playerName) {
        if (!server.players.includes(playerName)) {
            server.players.push(playerName);
        }

        this.emit('playerJoin', {
            serverId: server.id,
            player: playerName
        });

        // Notify via Redis
        if (this.redis) {
            this.redis.publish('player:join', {
                server: server.id,
                player: playerName,
                timestamp: Date.now()
            });
        }
    }

    handlePlayerQuit(server, playerName) {
        server.players = server.players.filter(p => p !== playerName);

        this.emit('playerQuit', {
            serverId: server.id,
            player: playerName
        });

        // Notify via Redis
        if (this.redis) {
            this.redis.publish('player:quit', {
                server: server.id,
                player: playerName,
                timestamp: Date.now()
            });
        }

        // Check if server should be stopped (dynamic only)
        if (server.type === 'dynamic' && server.players.length === 0) {
            this.scheduleEmptyServerShutdown(server);
        }
    }

    scheduleEmptyServerShutdown(server) {
        const timeout = this.config.get('dynamicServers.emptyTimeout', 300000); // 5 minutes
        
        if (!this.config.get('dynamicServers.shutdownEmpty', true)) {
            return;
        }

        if (server.emptyTimeout) {
            clearTimeout(server.emptyTimeout);
        }

        server.emptyTimeout = setTimeout(() => {
            if (server.players.length === 0) {
                this.logger.info(`Stopping empty server ${server.id}`);
                this.stopDynamicServer(server.id).catch(err => {
                    this.logger.error(`Failed to stop empty server: ${err.message}`);
                });
            }
        }, timeout);
    }

    async waitForReady(server, timeout = 30000) {
        const startTime = Date.now();
        
        while (Date.now() - startTime < timeout) {
            // Check if server marked itself as ready
            if (server.status === 'ready') {
                return true;
            }

            // Check if process died
            if (!server.process || server.process.killed) {
                return false;
            }

            await new Promise(resolve => setTimeout(resolve, 1000));
        }

        // If we haven't seen "Done" message but server is running, assume it's ready
        if (server.process && !server.process.killed) {
            this.logger.warn(`Server ${server.id} timeout but process running, marking as ready`);
            server.status = 'ready';
            return true;
        }

        return false;
    }

    startHealthChecks(server) {
        const interval = this.config.get('dynamicServers.healthCheckInterval', 10000);
        
        server.healthCheckInterval = setInterval(async () => {
            const healthy = await this.checkServerHealth(server);
            
            if (!healthy) {
                server.healthChecks.failed++;
                
                if (server.healthChecks.failed >= 3) {
                    this.logger.error(`Server ${server.id} failed health checks, restarting...`);
                    await this.restartServer(server);
                }
            } else {
                server.healthChecks.failed = 0;
            }
            
            server.healthChecks.lastCheck = Date.now();
        }, interval);
    }

    async checkServerHealth(server) {
        // Check process
        if (!server.process || server.process.killed) {
            return false;
        }

        // Check port
        const portResponding = await this.network.checkPort(server.port);
        if (!portResponding) {
            return false;
        }

        // TODO: Add more health checks (memory usage, TPS, etc.)
        
        return true;
    }

    async restartServer(server) {
        this.logger.info(`Restarting server ${server.id}`);
        
        // Store metadata
        const metadata = {
            players: [...server.players],
            gameType: server.gameType,
            customConfig: server.customConfig
        };

        // Stop server
        await this.stopServer(server);
        
        // Wait a moment
        await new Promise(resolve => setTimeout(resolve, 2000));
        
        // Start server
        await this.startServer(server);
        
        // Restore metadata
        server.metadata = metadata;
        
        this.emit('serverRestarted', server);
    }

    handleServerExit(server, code) {
        server.status = 'stopped';
        server.process = null;
        server.pid = null;

        if (code !== 0) {
            this.logger.error(`Server ${server.id} crashed with code ${code}`);
            this.emit('serverCrash', {
                serverId: server.id,
                code
            });

            // Auto-restart static servers
            if (server.type === 'static') {
                this.logger.info(`Auto-restarting static server ${server.id}`);
                setTimeout(() => {
                    this.startStaticServer(server.id).catch(err => {
                        this.logger.error(`Failed to restart ${server.id}: ${err.message}`);
                    });
                }, 5000);
            }
        }
    }

    handleServerError(server, error) {
        this.logger.error(`Server ${server.id} error: ${error.message}`);
        this.emit('serverError', {
            serverId: server.id,
            error: error.message
        });
    }

    async copyPlugins(serverDir, pluginList) {
        const pluginsDir = path.join(serverDir, 'plugins');
        await fs.ensureDir(pluginsDir);

        for (const plugin of pluginList) {
            const pluginPath = path.join(this.config.get('paths.plugins'), plugin);
            
            if (await fs.pathExists(pluginPath)) {
                const stat = await fs.stat(pluginPath);
                
                if (stat.isDirectory()) {
                    // Copy entire plugin directory
                    await fs.copy(pluginPath, path.join(pluginsDir, plugin));
                } else {
                    // Copy single plugin file
                    await fs.copy(pluginPath, path.join(pluginsDir, path.basename(pluginPath)));
                }
            } else {
                this.logger.warn(`Plugin not found: ${plugin}`);
            }
        }
    }

    async cleanupServerDirectory(server) {
        try {
            await fs.remove(server.directory);
            this.logger.info(`Cleaned up directory for server ${server.id}`);
        } catch (error) {
            this.logger.error(`Failed to cleanup server directory: ${error.message}`);
        }
    }

    generateServerId(gameType) {
        const id = `${gameType}-${this.nextId}`;
        this.nextId++;
        return id;
    }

    getServerDirectory(id, type) {
        const baseDir = this.config.get('paths.servers');
        const subDir = type === 'static' ? 'static' : 'dynamic';
        return path.join(baseDir, subDir, id);
    }

    setupCleanupHandlers() {
        const cleanup = async () => {
            this.logger.info('Shutting down all servers...');
            
            // Stop proxy first
            if (this.proxy) {
                await this.stopProxy().catch(err => {
                    this.logger.error(`Failed to stop proxy: ${err.message}`);
                });
            }
            
            // Stop all dynamic servers
            for (const serverId of this.servers.keys()) {
                await this.stopDynamicServer(serverId).catch(err => {
                    this.logger.error(`Failed to stop ${serverId}: ${err.message}`);
                });
            }
            
            // Stop all static servers
            for (const serverId of this.staticServers.keys()) {
                await this.stopStaticServer(serverId).catch(err => {
                    this.logger.error(`Failed to stop ${serverId}: ${err.message}`);
                });
            }
            
            process.exit(0);
        };
        
        process.on('SIGINT', cleanup);
        process.on('SIGTERM', cleanup);
    }

    // Public API methods
    
    getServer(serverId) {
        return this.servers.get(serverId) || this.staticServers.get(serverId);
    }
    
    getAllServers() {
        return {
            static: Array.from(this.staticServers.values()),
            dynamic: Array.from(this.servers.values())
        };
    }
    
    getServerInfo(serverId) {
        const server = this.getServer(serverId);
        if (!server) return null;
        
        return {
            id: server.id,
            type: server.type,
            gameType: server.gameType,
            port: server.port,
            status: server.status,
            players: server.players,
            playerCount: server.players.length,
            maxPlayers: server.maxPlayers,
            uptime: server.startedAt ? Date.now() - server.startedAt : 0,
            pid: server.pid,
            jarVersion: server.jarConfig ? path.basename(server.jarConfig.path) : 'unknown',
            metadata: server.metadata
        };
    }
    
    async sendCommand(serverId, command) {
        const server = this.getServer(serverId);
        if (!server || !server.process) {
            throw new Error(`Server ${serverId} not running`);
        }
        
        server.process.stdin.write(command + '\n');
        this.logger.info(`Sent command to ${serverId}: ${command}`);
    }
    
    getConsole(serverId, lines = 100) {
        const server = this.getServer(serverId);
        if (!server) return [];
        
        return server.console.slice(-lines);
    }
    
    // Velocity Proxy Management
    
    async startProxy() {
        const proxyConfig = this.config.get('proxy');
        if (!proxyConfig || !proxyConfig.enabled) {
            this.logger.info('Proxy is disabled in configuration');
            return;
        }

        if (this.proxy) {
            this.logger.warn('Proxy is already running');
            return;
        }

        this.logger.info(`Starting ${proxyConfig.type} proxy...`);
        
        const jarConfig = this.config.getJarConfig(proxyConfig.jar);
        if (!jarConfig) {
            throw new Error(`JAR configuration not found: ${proxyConfig.jar}`);
        }

        const proxyDir = path.resolve(proxyConfig.directory || './servers/velocity');
        await fs.ensureDir(proxyDir);
        
        // Copy velocity config if it doesn't exist
        const velocityConfigPath = path.join(proxyDir, 'velocity.toml');
        if (!await fs.pathExists(velocityConfigPath)) {
            await this.createVelocityConfig(proxyDir, proxyConfig.port);
        }
        
        // Copy plugins
        const pluginsDir = path.join(proxyDir, 'plugins');
        await fs.ensureDir(pluginsDir);
        
        // Copy ServerManager plugin JAR if it exists
        const serverManagerJar = path.join(this.config.get('paths.plugins'), 'ServerManager-1.0-SNAPSHOT.jar');
        if (await fs.pathExists(serverManagerJar)) {
            await fs.copy(serverManagerJar, path.join(pluginsDir, 'ServerManager.jar'));
        }
        
        // Start Velocity
        const jarPath = path.resolve(jarConfig.path);
        const javaPath = this.config.getJavaPath(jarConfig.javaVersion);
        
        const args = [
            `-Xmx${jarConfig.maxMemory || '1G'}`,
            `-Xms${jarConfig.minMemory || '512M'}`,
            ...(jarConfig.flags || []),
            '-jar',
            jarPath
        ];
        
        const velocityProcess = spawn(javaPath, args, {
            cwd: proxyDir,
            shell: false
        });
        
        this.proxy = {
            type: proxyConfig.type,
            process: velocityProcess,
            pid: velocityProcess.pid,
            status: 'starting',
            port: proxyConfig.port,
            directory: proxyDir,
            console: [],
            startedAt: Date.now()
        };
        
        // Handle console output
        velocityProcess.stdout.on('data', (data) => {
            const lines = data.toString().split('\n').filter(line => line.trim());
            for (const line of lines) {
                this.handleProxyConsoleOutput(line);
            }
        });
        
        velocityProcess.stderr.on('data', (data) => {
            const lines = data.toString().split('\n').filter(line => line.trim());
            for (const line of lines) {
                this.logger.error(`[Velocity Error] ${line}`);
                this.handleProxyConsoleOutput(`[ERROR] ${line}`);
            }
        });
        
        velocityProcess.on('exit', (code) => {
            this.logger.info(`Velocity proxy exited with code ${code}`);
            this.proxy = null;
            
            // Auto-restart if configured
            const proxyConfig = this.config.get('proxy');
            if (proxyConfig && proxyConfig.autoRestart && code !== 0) {
                setTimeout(() => {
                    this.logger.info('Auto-restarting Velocity proxy...');
                    this.startProxy().catch(err => {
                        this.logger.error(`Failed to restart proxy: ${err.message}`);
                    });
                }, 5000);
            }
        });
        
        this.logger.info('Velocity proxy started successfully');
    }

    async createVelocityConfig(proxyDir, port) {
        const velocityConfig = `# Velocity configuration
config-version = "2.6"
bind = "0.0.0.0:${port}"
motd = "&3A Velocity Server"
show-max-players = 500
online-mode = false
prevent-client-proxy-connections = false
player-info-forwarding-mode = "none"
forwarding-secret-file = "forwarding.secret"
announce-forge = false

[servers]
# Servers will be registered dynamically by the plugin
try = []

[forced-hosts]
# Add any forced hosts here

[advanced]
compression-threshold = 256
compression-level = -1
login-ratelimit = 3000
connection-timeout = 5000
read-timeout = 30000
haproxy-protocol = false
tcp-fast-open = false
bungee-plugin-message-channel = true
show-ping-requests = false
failover-on-unexpected-server-disconnect = true
announce-proxy-commands = true
log-command-executions = false
log-player-connections = true

[query]
enabled = false
port = 25565
map = "Velocity"
show-plugins = false`;
        
        await fs.writeFile(path.join(proxyDir, 'velocity.toml'), velocityConfig);
    }

    handleProxyConsoleOutput(line) {
        if (!this.proxy) return;
        
        // Store in console buffer
        this.proxy.console.push({
            timestamp: Date.now(),
            line
        });
        
        // Trim console buffer
        if (this.proxy.console.length > 500) {
            this.proxy.console.shift();
        }
        
        // Emit console event
        this.emit('proxyConsole', {
            line
        });
        
        // Check for ready status
        if (line.includes('Done (') && line.includes('s)!')) {
            this.proxy.status = 'ready';
            this.logger.info('Velocity proxy is ready');
            this.emit('proxyReady');
        }
        
        // Log ALL messages for debugging
        this.logger.info(`[Velocity] ${line}`);

        // Log important messages
        if (line.includes('[INFO]')) {
            this.logger.debug(`[Velocity] ${line}`);
        }
    }

    async stopProxy() {
        if (!this.proxy || !this.proxy.process) {
            this.logger.warn('No proxy is running');
            return;
        }
        
        this.logger.info('Stopping Velocity proxy...');
        
        this.proxy.process.stdin.write('end\n');
        
        await new Promise(resolve => {
            let timeout = setTimeout(() => {
                if (this.proxy && this.proxy.process && !this.proxy.process.killed) {
                    this.logger.warn('Force killing Velocity proxy...');
                    this.proxy.process.kill('SIGKILL');
                }
                resolve();
            }, 10000);
            
            if (this.proxy && this.proxy.process) {
                this.proxy.process.once('exit', () => {
                    clearTimeout(timeout);
                    resolve();
                });
            } else {
                clearTimeout(timeout);
                resolve();
            }
        });
        
        this.proxy = null;
        this.logger.info('Velocity proxy stopped');
    }
    
    getProxyInfo() {
        if (!this.proxy) return null;
        
        return {
            type: this.proxy.type,
            status: this.proxy.status,
            port: this.proxy.port,
            pid: this.proxy.pid,
            uptime: Date.now() - this.proxy.startedAt
        };
    }
    
    getProxyConsole(lines = 100) {
        if (!this.proxy) return [];
        return this.proxy.console.slice(-lines);
    }
    
    async sendProxyCommand(command) {
        if (!this.proxy || !this.proxy.process) {
            throw new Error('Proxy not running');
        }
        
        this.proxy.process.stdin.write(command + '\n');
        this.logger.info(`Sent command to proxy: ${command}`);
    }
}

module.exports = ServerController;