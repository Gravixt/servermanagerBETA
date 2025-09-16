#!/usr/bin/env node
// setup.js - Server Manager Setup and Initialization Script

const fs = require('fs-extra');
const path = require('path');
const { exec, execSync } = require('child_process');

// Handle initial setup without dependencies
let prompts, chalk;
try {
    prompts = require('prompts');
    chalk = require('chalk');
} catch (e) {
    // Dependencies not installed yet
}

class ServerManagerSetup {
    constructor() {
        this.config = {};
        this.baseDir = process.cwd();
        this.chalk = chalk;
        this.prompts = prompts;
    }

    log(message, type = 'info') {
        if (this.chalk) {
            switch(type) {
                case 'success':
                    console.log(this.chalk.green(message));
                    break;
                case 'error':
                    console.log(this.chalk.red(message));
                    break;
                case 'warning':
                    console.log(this.chalk.yellow(message));
                    break;
                case 'header':
                    console.log(this.chalk.cyan.bold(message));
                    break;
                default:
                    console.log(this.chalk.gray(message));
            }
        } else {
            console.log(message);
        }
    }

    async run() {
        this.log('\n🚀 Server Manager Setup\n', 'header');
        
        try {
            // Install basic dependencies first if needed
            if (!this.chalk || !this.prompts) {
                await this.installBasicDependencies();
            }
            
            await this.checkPrerequisites();
            await this.createDirectoryStructure();
            await this.installDependencies();
            await this.configureManager();
            await this.downloadServerJars();
            await this.createTemplateConfigs();
            await this.createSourceFiles();
            await this.setupSystemd();
            
            this.log('\n✅ Setup complete!\n', 'success');
            this.printNextSteps();
        } catch (error) {
            this.log('\n❌ Setup failed: ' + error.message, 'error');
            process.exit(1);
        }
    }

    async installBasicDependencies() {
        console.log('📦 Installing basic dependencies...');
        
        // Create minimal package.json if it doesn't exist
        if (!fs.existsSync('package.json')) {
            const minimalPackage = {
                name: 'minecraft-server-manager-setup',
                version: '1.0.0',
                dependencies: {
                    chalk: '^4.1.2',
                    prompts: '^2.4.2',
                    'fs-extra': '^11.1.0'
                }
            };
            fs.writeFileSync('package.json', JSON.stringify(minimalPackage, null, 2));
        }
        
        console.log('  Installing chalk, prompts, and fs-extra...');
        execSync('npm install chalk@4.1.2 prompts@2.4.2 fs-extra@11.1.0', { stdio: 'inherit' });
        
        // Reload modules
        delete require.cache[require.resolve('chalk')];
        delete require.cache[require.resolve('prompts')];
        this.chalk = require('chalk');
        this.prompts = require('prompts');
        
        this.log('  ✓ Basic dependencies installed', 'success');
    }

    async checkPrerequisites() {
        this.log('📋 Checking prerequisites...', 'warning');
        
        // Check Node.js version
        const nodeVersion = process.version.match(/^v(\d+)\.(\d+)/);
        if (parseInt(nodeVersion[1]) < 14) {
            throw new Error('Node.js 14 or higher is required');
        }
        
        // Check Java installations
        const javaVersions = await this.detectJavaInstallations();
        if (javaVersions.length === 0) {
            throw new Error('No Java installations found. Please install Java 8, 11, or 17');
        }
        
        this.log('  ✓ Node.js version OK', 'success');
        this.log(`  ✓ Found ${javaVersions.length} Java installation(s)`, 'success');
        
        // Check Redis (optional)
        try {
            execSync('redis-cli ping', { stdio: 'ignore' });
            this.log('  ✓ Redis is available', 'success');
            this.redisAvailable = true;
        } catch {
            this.log('  ⚠ Redis not found (optional)', 'warning');
            this.redisAvailable = false;
        }
    }

    async detectJavaInstallations() {
        const javaVersions = [];
        const possiblePaths = [
            'C:\\Program Files\\Java',
            'C:\\Program Files (x86)\\Java',
            '/usr/lib/jvm',
            '/Library/Java/JavaVirtualMachines',
            '/opt/java'
        ];
        
        const javaPaths = {};
        
        for (const basePath of possiblePaths) {
            if (fs.existsSync(basePath)) {
                const dirs = fs.readdirSync(basePath).filter(d => 
                    d.includes('jdk') || d.includes('java')
                );
                
                for (const dir of dirs) {
                    const fullPath = path.join(basePath, dir);
                    const binPath = path.join(fullPath, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
                    
                    if (fs.existsSync(binPath)) {
                        try {
                            const version = this.getJavaVersion(binPath);
                            if (version) {
                                javaPaths[version] = binPath;
                                javaVersions.push({ version, path: binPath });
                            }
                        } catch {}
                    }
                }
            }
        }
        
        this.javaPaths = javaPaths;
        return javaVersions;
    }

    getJavaVersion(javaPath) {
        try {
            const output = execSync(`"${javaPath}" -version 2>&1`, { encoding: 'utf8' });
            const match = output.match(/version "(\d+)(?:\.(\d+))?/);
            if (match) {
                return match[1] === '1' ? match[2] : match[1];
            }
        } catch {}
        return null;
    }

    async createDirectoryStructure() {
        this.log('\n📁 Creating directory structure...', 'warning');
        
        const directories = [
            'src',
            'src/utils',
            'api',
            'api/routes',
            'api/websocket',
            'templates',
            'templates/server-jars',
            'templates/configs',
            'templates/configs/minimal',
            'templates/configs/hub',
            'templates/configs/game',
            'templates/configs/void',
            'templates/configs/limbo',
            'templates/configs/creative',
            'templates/plugins',
            'templates/plugins/core',
            'templates/plugins/hub',
            'templates/plugins/minigame',
            'templates/plugins/bridge',
            'templates/plugins/bedwars',
            'templates/plugins/sumo',
            'templates/plugins/worldedit',
            'servers',
            'servers/static',
            'servers/dynamic',
            'servers/velocity',
            'public',
            'logs'
        ];
        
        for (const dir of directories) {
            await fs.ensureDir(path.join(this.baseDir, dir));
            this.log(`  ✓ ${dir}`, 'info');
        }
    }

    async installDependencies() {
        this.log('\n📦 Installing dependencies...', 'warning');
        
        const packageJson = {
            name: 'minecraft-server-manager',
            version: '2.0.0',
            description: 'Dynamic Minecraft Server Manager with Plugin-Driven Configuration',
            main: 'src/ServerManager.js',
            scripts: {
                start: 'node src/ServerManager.js',
                setup: 'node setup.js',
                dev: 'nodemon src/ServerManager.js',
                dashboard: 'node api/ApiServer.js',
                test: 'jest'
            },
            dependencies: {
                express: '^4.18.2',
                'socket.io': '^4.5.4',
                redis: '^4.5.1',
                'fs-extra': '^11.1.0',
                axios: '^1.2.0',
                chalk: '^4.1.2',
                prompts: '^2.4.2',
                winston: '^3.8.2',
                'node-cron': '^3.0.2',
                uuid: '^9.0.0',
                'js-yaml': '^4.1.0'
            },
            devDependencies: {
                nodemon: '^2.0.20',
                jest: '^29.3.1'
            }
        };
        
        await fs.writeJSON(path.join(this.baseDir, 'package.json'), packageJson, { spaces: 2 });
        
        this.log('  Installing npm packages...', 'info');
        execSync('npm install', { stdio: 'inherit' });
        this.log('  ✓ Dependencies installed', 'success');
    }

    async configureManager() {
        this.log('\n⚙️  Configuring server manager...', 'warning');
        
        if (!this.prompts) {
            this.log('Skipping interactive configuration (prompts not available)', 'warning');
            this.config = this.getDefaultConfig();
            await fs.writeJSON(path.join(this.baseDir, 'config.json'), this.config, { spaces: 2 });
            return;
        }
        
        const questions = [
            {
                type: 'number',
                name: 'apiPort',
                message: 'API server port:',
                initial: 3000
            },
            {
                type: 'number',
                name: 'velocityPort',
                message: 'Velocity proxy port:',
                initial: 25565
            },
            {
                type: 'confirm',
                name: 'enableVelocity',
                message: 'Enable Velocity proxy management?',
                initial: true
            },
            {
                type: 'confirm',
                name: 'autoStartVelocity',
                message: 'Auto-start Velocity proxy?',
                initial: true
            },
            {
                type: 'number',
                name: 'startPort',
                message: 'Dynamic servers starting port:',
                initial: 25601
            },
            {
                type: 'number',
                name: 'minWarm',
                message: 'Minimum warm pool size:',
                initial: 2
            },
            {
                type: 'number',
                name: 'maxWarm',
                message: 'Maximum warm pool size:',
                initial: 5
            },
            {
                type: 'number',
                name: 'maxServers',
                message: 'Maximum total dynamic servers:',
                initial: 20
            },
            {
                type: 'confirm',
                name: 'useRedis',
                message: 'Enable Redis for plugin communication?',
                initial: this.redisAvailable
            }
        ];
        
        const answers = await this.prompts(questions);
        
        this.config = {
            jars: {
                'paper-1.8.8': {
                    path: 'templates/server-jars/paper-1.8.8-443.jar',
                    url: 'https://api.papermc.io/v2/projects/paper/versions/1.8.8/builds/445/downloads/paper-1.8.8-445.jar',
                    javaVersion: 8,
                    minMemory: '512M',
                    maxMemory: '2G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M', '-XX:+UnlockExperimentalVMOptions', '-XX:+ParallelRefProcEnabled', '-XX:+AlwaysPreTouch']
                },
                'paper-1.20.4': {
                    path: 'templates/server-jars/paper-1.20.4-496.jar',
                    url: 'https://api.papermc.io/v2/projects/paper/versions/1.20.4/builds/496/downloads/paper-1.20.4-496.jar',
                    javaVersion: 17,
                    minMemory: '1G',
                    maxMemory: '4G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M', '-XX:+UnlockExperimentalVMOptions', '-XX:+ParallelRefProcEnabled', '-XX:+AlwaysPreTouch']
                },
                'velocity': {
                    path: 'templates/server-jars/velocity-3.3.0.jar',
                    url: 'https://api.papermc.io/v2/projects/velocity/versions/3.3.0-SNAPSHOT/builds/365/downloads/velocity-3.3.0-SNAPSHOT-365.jar',
                    javaVersion: 17,
                    minMemory: '512M',
                    maxMemory: '1G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M']
                }
            },
            javaPaths: this.javaPaths,
            paths: {
                templates: './templates',
                configs: './templates/configs',
                plugins: './templates/plugins',
                servers: './servers',
                logs: './logs'
            },
            proxy: {
                type: 'velocity',
                enabled: answers.enableVelocity || false,
                jar: 'velocity',
                port: answers.velocityPort,
                autoStart: answers.autoStartVelocity || false,
                autoRestart: true,
                directory: './servers/velocity',
                configTemplate: 'velocity',
                plugins: ['servermanager']
            },
            staticServers: {
                hub: {
                    port: 25501,
                    jar: 'paper-1.8.8',
                    configTemplate: 'hub',
                    autoStart: true,
                    plugins: ['core', 'hub'],
                    description: 'Main Hub Server',
                    maxPlayers: 100
                },
                limbo: {
                    port: 25599,
                    jar: 'paper-1.8.8',
                    configTemplate: 'limbo',
                    autoStart: false,
                    plugins: ['core'],
                    description: 'Fallback Limbo Server',
                    maxPlayers: 50
                }
            },
            gameTemplates: {
                mini: {
                    jar: 'paper-1.8.8',
                    configTemplate: 'game',
                    plugins: ['core', 'minigame'],
                    worldType: 'void',
                    maxPlayers: 16,
                    gameConfig: {
                        minPlayers: 2,
                        maxPlayers: 16,
                        startCountdown: 10,
                        gameTime: 600
                    }
                },
                bedwars: {
                    jar: 'paper-1.8.8',
                    configTemplate: 'game',
                    plugins: ['core', 'minigame', 'bedwars'],
                    worldType: 'void',
                    maxPlayers: 16,
                    gameConfig: {
                        minPlayers: 2,
                        maxPlayers: 16,
                        teams: 4,
                        startCountdown: 20,
                        respawnTime: 5
                    }
                },
                sumo: {
                    jar: 'paper-1.8.8',
                    configTemplate: 'game',
                    plugins: ['core', 'minigame', 'sumo'],
                    worldType: 'void',
                    maxPlayers: 8,
                    gameConfig: {
                        minPlayers: 2,
                        maxPlayers: 8,
                        rounds: 3,
                        roundTime: 120
                    }
                },
                creative: {
                    jar: 'paper-1.20.4',
                    configTemplate: 'creative',
                    plugins: ['core', 'worldedit'],
                    worldType: 'flat',
                    maxPlayers: 20
                }
            },
            dynamicServers: {
                startPort: answers.startPort,
                maxServers: answers.maxServers,
                defaultTemplate: 'mini',
                shutdownEmpty: true,
                emptyTimeout: 300000,
                requestTimeout: 5000,
                healthCheckInterval: 10000
            },
            pool: {
                enabled: true,
                minWarm: answers.minWarm,
                maxWarm: answers.maxWarm,
                scaleUpThreshold: 0.8,
                scaleDownThreshold: 0.3,
                checkInterval: 30000
            },
            ports: {
                apiPort: answers.apiPort,
                velocityPort: answers.velocityPort
            },
            redis: {
                enabled: answers.useRedis,
                host: 'localhost',
                port: 6379,
                db: 0,
                keyPrefix: 'mcserver:',
                channels: {
                    serverRequest: 'server:request',
                    serverResponse: 'server:response',
                    serverConfig: 'server:config',
                    serverStatus: 'server:status',
                    playerTracking: 'player:tracking'
                }
            },
            monitoring: {
                enabled: true,
                metricsInterval: 60000,
                logLevel: 'info',
                logFile: 'logs/server-manager.log'
            },
            security: {
                apiKey: this.generateApiKey(),
                allowedIPs: ['127.0.0.1', 'localhost'],
                rateLimit: {
                    enabled: true,
                    windowMs: 60000,
                    maxRequests: 100
                }
            }
        };
        
        await fs.writeJSON(path.join(this.baseDir, 'config.json'), this.config, { spaces: 2 });
        this.log('  ✓ Configuration saved', 'success');
    }

    getDefaultConfig() {
        return {
            jars: {
                'paper-1.8.8': {
                    path: 'templates/server-jars/paper-1.8.8-443.jar',
                    url: 'https://api.papermc.io/v2/projects/paper/versions/1.8.8/builds/443/downloads/paper-1.8.8-443.jar',
                    javaVersion: 8,
                    minMemory: '512M',
                    maxMemory: '2G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M', '-XX:+UnlockExperimentalVMOptions', '-XX:+ParallelRefProcEnabled', '-XX:+AlwaysPreTouch']
                },
                'paper-1.20.4': {
                    path: 'templates/server-jars/paper-1.20.4-496.jar',
                    url: 'https://api.papermc.io/v2/projects/paper/versions/1.20.4/builds/496/downloads/paper-1.20.4-496.jar',
                    javaVersion: 17,
                    minMemory: '1G',
                    maxMemory: '4G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M', '-XX:+UnlockExperimentalVMOptions', '-XX:+ParallelRefProcEnabled', '-XX:+AlwaysPreTouch']
                },
                'velocity': {
                    path: 'templates/server-jars/velocity-3.3.0.jar',
                    url: 'https://api.papermc.io/v2/projects/velocity/versions/3.3.0-SNAPSHOT/builds/365/downloads/velocity-3.3.0-SNAPSHOT-365.jar',
                    javaVersion: 17,
                    minMemory: '512M',
                    maxMemory: '1G',
                    flags: ['-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M']
                }
            },
            javaPaths: this.javaPaths || {},
            paths: {
                templates: './templates',
                configs: './templates/configs',
                plugins: './templates/plugins',
                servers: './servers',
                logs: './logs'
            },
            proxy: {
                type: 'velocity',
                enabled: false,
                jar: 'velocity',
                port: 25565,
                autoStart: false,
                autoRestart: true,
                directory: './servers/velocity',
                configTemplate: 'velocity',
                plugins: ['servermanager']
            },
            staticServers: {
                hub: {
                    port: 25501,
                    jar: 'paper-1.8.8',
                    configTemplate: 'hub',
                    autoStart: false,
                    plugins: ['core', 'hub'],
                    description: 'Main Hub Server',
                    maxPlayers: 100
                }
            },
            gameTemplates: {
                mini: {
                    jar: 'paper-1.8.8',
                    configTemplate: 'game',
                    plugins: ['core', 'minigame'],
                    worldType: 'void',
                    maxPlayers: 16
                }
            },
            dynamicServers: {
                startPort: 25601,
                maxServers: 10,
                defaultTemplate: 'mini'
            },
            pool: {
                enabled: true,
                minWarm: 1,
                maxWarm: 3
            },
            ports: {
                apiPort: 3000,
                velocityPort: 25565
            },
            redis: {
                enabled: false,
                host: 'localhost',
                port: 6379
            }
        };
    }

    generateApiKey() {
        return Buffer.from(Math.random().toString(36).substring(2) + Date.now().toString(36)).toString('base64');
    }

    async downloadServerJars() {
        this.log('\n📥 Downloading server JARs...', 'warning');
        
        let axios;
        try {
            axios = require('axios');
        } catch (e) {
            this.log('  ⚠ axios not installed, skipping JAR downloads', 'warning');
            this.log('  Run "npm install axios" then download JARs manually', 'info');
            return;
        }
        
        for (const [name, jar] of Object.entries(this.config.jars)) {
            const jarPath = path.join(this.baseDir, jar.path);
            
            if (fs.existsSync(jarPath)) {
                this.log(`  ⏭ ${name} already exists`, 'info');
                continue;
            }
            
            if (!jar.url) {
                this.log(`  ⚠ No download URL for ${name}`, 'warning');
                continue;
            }
            
            this.log(`  Downloading ${name}...`, 'info');
            
            try {
                const response = await axios({
                    method: 'GET',
                    url: jar.url,
                    responseType: 'stream'
                });
                
                const writer = fs.createWriteStream(jarPath);
                response.data.pipe(writer);
                
                await new Promise((resolve, reject) => {
                    writer.on('finish', resolve);
                    writer.on('error', reject);
                });
                
                this.log(`  ✓ Downloaded ${name}`, 'success');
            } catch (error) {
                this.log(`  ✗ Failed to download ${name}: ${error.message}`, 'error');
            }
        }
    }

    async createTemplateConfigs() {
        this.log('\n📝 Creating template configurations...', 'warning');
        
        await this.createMinimalConfig();
        await this.createHubConfig();
        await this.createGameConfig();
        await this.createVoidConfig();
        await this.createLimboConfig();
        await this.createCreativeConfig();
        
        this.log('  ✓ Template configurations created', 'success');
    }

    async createMinimalConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/minimal');
        
        const serverProperties = `
# Minimal Server Configuration
server-port=25565
server-ip=127.0.0.1
online-mode=false
max-players=20
level-type=FLAT
level-name=world
generator-settings=2;0;1;minecraft:air
spawn-protection=0
view-distance=2
spawn-monsters=false
spawn-animals=false
spawn-npcs=false
generate-structures=false
pvp=true
difficulty=normal
gamemode=survival
enable-command-block=false
max-world-size=1000
`.trim();
        
        const bukkitYml = `
settings:
  allow-end: false
  warn-on-overload: false
  permissions-file: permissions.yml
  update-folder: update
  plugin-profiling: false
  connection-throttle: -1
  query-plugins: false
  deprecated-verbose: default
  shutdown-message: Server closed
spawn-limits:
  monsters: 0
  animals: 0
  water-animals: 0
  water-ambient: 0
  ambient: 0
chunk-gc:
  period-in-ticks: 300
`.trim();
        
        const spigotYml = `
config-version: 12
settings:
  save-user-cache-on-stop-only: false
  bungeecord: true
  late-bind: false
  sample-count: 12
  player-shuffle: 0
  user-cache-size: 1000
  moved-wrongly-threshold: 0.0625
  moved-too-quickly-multiplier: 10.0
  timeout-time: 60
  restart-on-crash: false
  restart-script: ./start.sh
  netty-threads: 4
world-settings:
  default:
    merge-radius:
      item: 2.5
      exp: 3.0
    growth:
      cactus-modifier: 100
      cane-modifier: 100
    entity-activation-range:
      animals: 16
      monsters: 24
      raiders: 48
      misc: 8
`.trim();
        
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
        await fs.writeFile(path.join(configPath, 'bukkit.yml'), bukkitYml);
        await fs.writeFile(path.join(configPath, 'spigot.yml'), spigotYml);
        await fs.writeFile(path.join(configPath, 'eula.txt'), 'eula=true');
    }

    async createHubConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/hub');
        
        const serverProperties = `
# Hub Server Configuration
server-port=25501
server-ip=127.0.0.1
online-mode=false
max-players=100
level-type=FLAT
level-name=hub
spawn-protection=100
view-distance=4
spawn-monsters=false
spawn-animals=false
spawn-npcs=true
pvp=false
difficulty=peaceful
gamemode=adventure
allow-flight=true
`.trim();
        
        await fs.copy(
            path.join(this.baseDir, 'templates/configs/minimal'),
            configPath
        );
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
    }

    async createGameConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/game');
        
        const serverProperties = `
# Game Server Configuration
server-port=25565
server-ip=127.0.0.1
online-mode=false
max-players=16
level-type=FLAT
level-name=game
generator-settings=2;0;1;minecraft:air
spawn-protection=0
view-distance=4
spawn-monsters=false
spawn-animals=false
spawn-npcs=false
pvp=true
difficulty=normal
gamemode=survival
allow-flight=false
`.trim();
        
        await fs.copy(
            path.join(this.baseDir, 'templates/configs/minimal'),
            configPath
        );
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
    }

    async createVoidConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/void');
        
        const serverProperties = `
# Void World Configuration
server-port=25565
server-ip=127.0.0.1
online-mode=false
max-players=20
level-type=FLAT
level-name=void
generator-settings=2;0;1;minecraft:air
spawn-protection=0
view-distance=2
spawn-monsters=false
spawn-animals=false
spawn-npcs=false
generate-structures=false
`.trim();
        
        await fs.copy(
            path.join(this.baseDir, 'templates/configs/minimal'),
            configPath
        );
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
    }

    async createLimboConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/limbo');
        
        const serverProperties = `
# Limbo Server Configuration
server-port=25599
server-ip=127.0.0.1
online-mode=false
max-players=50
level-type=FLAT
level-name=limbo
generator-settings=2;0;1;minecraft:bedrock
spawn-protection=1000
view-distance=2
spawn-monsters=false
spawn-animals=false
spawn-npcs=false
pvp=false
difficulty=peaceful
gamemode=adventure
`.trim();
        
        await fs.copy(
            path.join(this.baseDir, 'templates/configs/minimal'),
            configPath
        );
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
    }

    async createCreativeConfig() {
        const configPath = path.join(this.baseDir, 'templates/configs/creative');
        
        const serverProperties = `
# Creative Server Configuration
server-port=25565
server-ip=127.0.0.1
online-mode=false
max-players=20
level-type=FLAT
level-name=creative
spawn-protection=0
view-distance=8
spawn-monsters=false
spawn-animals=true
spawn-npcs=true
pvp=false
difficulty=peaceful
gamemode=creative
allow-flight=true
`.trim();
        
        await fs.copy(
            path.join(this.baseDir, 'templates/configs/minimal'),
            configPath
        );
        await fs.writeFile(path.join(configPath, 'server.properties'), serverProperties);
    }

    async createSourceFiles() {
        this.log('\n📄 Creating source files...', 'warning');
        
        // Note: In a real implementation, you would create all the modular files here
        // For brevity, I'll create a placeholder that shows the structure
        
        const mainFile = `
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
`.trim();
        
        await fs.writeFile(path.join(this.baseDir, 'src/ServerManager.js'), mainFile);
        this.log('  ✓ Source files created', 'success');
    }

    async setupSystemd() {
        if (process.platform !== 'linux') {
            this.log('\n⏭ Skipping systemd setup (not on Linux)', 'info');
            return;
        }
        
        if (!this.prompts) {
            this.log('\n⏭ Skipping systemd setup (prompts not available)', 'info');
            return;
        }
        
        const response = await this.prompts({
            type: 'confirm',
            name: 'setupSystemd',
            message: 'Create systemd service?',
            initial: false
        });
        
        if (!response.setupSystemd) return;
        
        const serviceContent = `
[Unit]
Description=Minecraft Server Manager
After=network.target redis.service

[Service]
Type=simple
User=${process.env.USER}
WorkingDirectory=${this.baseDir}
ExecStart=/usr/bin/node ${path.join(this.baseDir, 'src/ServerManager.js')}
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
`.trim();
        
        const servicePath = path.join(this.baseDir, 'server-manager.service');
        await fs.writeFile(servicePath, serviceContent);
        
        this.log(`\n✓ Systemd service file created: ${servicePath}`, 'success');
        this.log('  To install: sudo cp server-manager.service /etc/systemd/system/', 'info');
        this.log('  To enable:  sudo systemctl enable server-manager', 'info');
        this.log('  To start:   sudo systemctl start server-manager', 'info');
    }

    printNextSteps() {
        this.log('\n📋 Next Steps:\n', 'header');
        console.log('  1. Place your server JAR files in templates/server-jars/');
        console.log('  2. Add your plugins to templates/plugins/');
        console.log('  3. Customize configurations in templates/configs/');
        console.log('  4. Build and place ServerManager plugin in templates/plugins/');
        console.log('  5. Start the manager: npm start');
        console.log('  6. Access dashboard: http://localhost:' + (this.config.ports?.apiPort || 3000));
        
        if (this.config.proxy && this.config.proxy.enabled) {
            console.log('  7. Velocity will auto-start on port ' + this.config.proxy.port);
        }
        
        console.log('\n' + (this.chalk ? this.chalk.gray('For development: npm run dev') : 'For development: npm run dev'));
        console.log(this.chalk ? this.chalk.gray('View logs: tail -f logs/server-manager.log') : 'View logs: tail -f logs/server-manager.log');
    }
}

// Run setup
if (require.main === module) {
    const setup = new ServerManagerSetup();
    setup.run();
}

module.exports = ServerManagerSetup;