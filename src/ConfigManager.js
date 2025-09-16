// src/ConfigManager.js - Configuration Management Module

const fs = require('fs-extra');
const path = require('path');
const yaml = require('js-yaml');
const EventEmitter = require('events');
const Logger = require('./utils/Logger');

class ConfigManager extends EventEmitter {
    constructor(configPath = 'config.json') {
        super();
        this.configPath = configPath;
        this.config = null;
        this.templates = new Map();
        this.dynamicConfigs = new Map();
        this.logger = new Logger('ConfigManager');
    }

    async load() {
        try {
            this.config = await fs.readJSON(this.configPath);
            await this.loadTemplates();
            this.logger.info('Configuration loaded successfully');
            this.emit('loaded', this.config);
            return this.config;
        } catch (error) {
            this.logger.warn('No config file found, using defaults');
            this.config = this.getDefaultConfig();
            await this.save();
            return this.config;
        }
    }

    async save() {
        await fs.writeJSON(this.configPath, this.config, { spaces: 2 });
        this.logger.info('Configuration saved');
        this.emit('saved', this.config);
    }

    async loadTemplates() {
        const templatesDir = this.config.paths.configs;
        
        if (!await fs.pathExists(templatesDir)) {
            this.logger.warn('Templates directory not found');
            return;
        }

        const templates = await fs.readdir(templatesDir);
        
        for (const template of templates) {
            const templatePath = path.join(templatesDir, template);
            const stat = await fs.stat(templatePath);
            
            if (stat.isDirectory()) {
                const config = await this.loadTemplateConfig(templatePath);
                this.templates.set(template, config);
                this.logger.debug(`Loaded template: ${template}`);
            }
        }
    }

    async loadTemplateConfig(templatePath) {
        const config = {
            path: templatePath,
            files: {}
        };

        const files = await fs.readdir(templatePath);
        
        for (const file of files) {
            const filePath = path.join(templatePath, file);
            const content = await fs.readFile(filePath, 'utf8');
            
            // Store all files as strings - we'll parse them when needed
            config.files[file] = content;
        }

        return config;
    }

    async generateServerConfig(serverId, options = {}) {
        const {
            template = 'minimal',
            gameType = null,
            plugins = [],
            settings = {},
            port = null
        } = options;

        this.logger.info(`Generating config for ${serverId} with template ${template}`);

        // Get base template
        const baseTemplate = this.templates.get(template) || this.templates.get('minimal');
        
        if (!baseTemplate) {
            throw new Error(`Template not found: ${template}`);
        }

        // Clone template
        const config = JSON.parse(JSON.stringify(baseTemplate.files));

        // Apply game-specific settings
        if (gameType && this.config.gameTemplates[gameType]) {
            const gameTemplate = this.config.gameTemplates[gameType];
            config.gameConfig = gameTemplate.gameConfig || {};
            
            // Merge settings
            if (gameTemplate.worldType) {
                this.applyWorldType(config, gameTemplate.worldType);
            }
            
            if (gameTemplate.maxPlayers) {
                this.setProperty(config, 'max-players', gameTemplate.maxPlayers);
            }
        }

        // Apply custom settings
        for (const [key, value] of Object.entries(settings)) {
            this.setProperty(config, key, value);
        }

        // Set port if provided
        if (port) {
            this.setProperty(config, 'server-port', port);
        }

        // Store for retrieval by plugins
        this.dynamicConfigs.set(serverId, config);
        
        return config;
    }

    async requestConfigFromPlugin(serverId, pluginName, requirements) {
        this.logger.info(`Plugin ${pluginName} requesting config for ${serverId}`);
        
        const config = this.dynamicConfigs.get(serverId) || {};
        
        // Apply plugin requirements
        if (requirements.worldType) {
            this.applyWorldType(config, requirements.worldType);
        }
        
        if (requirements.gameMode) {
            this.setProperty(config, 'gamemode', requirements.gameMode);
        }
        
        if (requirements.settings) {
            for (const [key, value] of Object.entries(requirements.settings)) {
                this.setProperty(config, key, value);
            }
        }
        
        // Update stored config
        this.dynamicConfigs.set(serverId, config);
        
        this.emit('configRequested', {
            serverId,
            pluginName,
            config
        });
        
        return config;
    }

    applyWorldType(config, worldType) {
        switch (worldType) {
            case 'void':
                this.setProperty(config, 'level-type', 'FLAT');
                this.setProperty(config, 'generator-settings', '2;0;1;minecraft:air');
                this.setProperty(config, 'spawn-monsters', false);
                this.setProperty(config, 'spawn-animals', false);
                break;
                
            case 'flat':
                this.setProperty(config, 'level-type', 'FLAT');
                this.setProperty(config, 'generator-settings', '');
                break;
                
            case 'normal':
                this.setProperty(config, 'level-type', 'DEFAULT');
                break;
                
            case 'nether':
                this.setProperty(config, 'level-type', 'DEFAULT');
                this.setProperty(config, 'level-name', 'world_nether');
                this.setProperty(config, 'allow-nether', true);
                break;
        }
    }

    setProperty(config, key, value) {
        // Handle server.properties
        if (config['server.properties']) {
            const lines = config['server.properties'].split('\n');
            let found = false;
            
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith(key + '=')) {
                    lines[i] = `${key}=${value}`;
                    found = true;
                    break;
                }
            }
            
            if (!found) {
                lines.push(`${key}=${value}`);
            }
            
            config['server.properties'] = lines.join('\n');
        }
        
        // Handle YAML configs
        const yamlConfigs = ['bukkit.yml', 'spigot.yml', 'paper.yml'];
        
        for (const yamlFile of yamlConfigs) {
            if (config[yamlFile] && typeof config[yamlFile] === 'object') {
                this.setNestedProperty(config[yamlFile], key, value);
            }
        }
    }

    setNestedProperty(obj, path, value) {
        const keys = path.split('.');
        let current = obj;
        
        for (let i = 0; i < keys.length - 1; i++) {
            if (!current[keys[i]]) {
                current[keys[i]] = {};
            }
            current = current[keys[i]];
        }
        
        current[keys[keys.length - 1]] = value;
    }

    async writeServerConfig(serverDir, config) {
        await fs.ensureDir(serverDir);
        
        for (const [file, content] of Object.entries(config)) {
            const filePath = path.join(serverDir, file);
            
            if (typeof content === 'object' && (file.endsWith('.yml') || file.endsWith('.yaml'))) {
                await fs.writeFile(filePath, yaml.dump(content));
            } else if (typeof content === 'object') {
                // If it's an object but not a YAML file, convert to string
                await fs.writeFile(filePath, JSON.stringify(content, null, 2));
            } else {
                await fs.writeFile(filePath, content);
            }
        }
        
        // Always ensure eula.txt exists
        const eulaPath = path.join(serverDir, 'eula.txt');
        if (!await fs.pathExists(eulaPath)) {
            await fs.writeFile(eulaPath, 'eula=true');
        }
    }

    getJarConfig(jarName) {
        return this.config.jars[jarName];
    }

    getStaticServerConfig(name) {
        return this.config.staticServers[name];
    }

    getGameTemplate(gameType) {
        return this.config.gameTemplates[gameType];
    }

    getJavaPath(version) {
        const javaPaths = this.config.javaPaths || {};
        return javaPaths[version] || javaPaths[8] || 'java';
    }

    get(path, defaultValue = null) {
        const keys = path.split('.');
        let value = this.config;
        
        for (const key of keys) {
            if (value && typeof value === 'object' && key in value) {
                value = value[key];
            } else {
                return defaultValue;
            }
        }
        
        return value;
    }

    set(path, value) {
        const keys = path.split('.');
        let target = this.config;
        
        for (let i = 0; i < keys.length - 1; i++) {
            if (!target[keys[i]]) {
                target[keys[i]] = {};
            }
            target = target[keys[i]];
        }
        
        target[keys[keys.length - 1]] = value;
        this.emit('changed', { path, value });
    }

    getDefaultConfig() {
        return {
            jars: {
                'paper-1.8.8': {
                    path: 'templates/server-jars/paper-1.8.8-443.jar',
                    javaVersion: 8,
                    minMemory: '512M',
                    maxMemory: '2G'
                }
            },
            javaPaths: {
                8: 'java',
                11: 'java',
                17: 'java'
            },
            paths: {
                templates: './templates',
                configs: './templates/configs',
                plugins: './templates/plugins',
                servers: './servers',
                logs: './logs'
            },
            staticServers: {},
            gameTemplates: {
                default: {
                    jar: 'paper-1.8.8',
                    configTemplate: 'minimal',
                    plugins: [],
                    worldType: 'void'
                }
            },
            dynamicServers: {
                startPort: 25601,
                maxServers: 10,
                defaultTemplate: 'default'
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
}

module.exports = ConfigManager;