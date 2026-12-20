import { z } from 'zod';
import dotenv from 'dotenv';
import { BlockList, isIP } from 'node:net';
import { SERVER_VERSION } from '../version.js';

// Load .env once at module initialization. quiet: dotenv otherwise prints a
// banner to stdout, which on stdio corrupts the MCP protocol stream.
// DOTENV_CONFIG_PATH (dotenv's own convention) names a file outside the
// working directory, e.g. keys the MCP client's environment does not carry.
// Variables already in the environment take precedence over the file.
dotenv.config({ quiet: true, ...(process.env.DOTENV_CONFIG_PATH && { path: process.env.DOTENV_CONFIG_PATH }) });

// Addresses EXA_HTTP_BIND may name: the server is reached through a local tunnel only
const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

// "127.0.0.1:8788" or "[::1]:8788": an address, bracketed when IPv6, then a port
const bindPattern = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/;

/** Host and port of an EXA_HTTP_BIND value, or undefined */
function parseBind(value: string): { host: string; port: number } | undefined {
  const match = bindPattern.exec(value);
  const host = match?.[1] ?? match?.[2];
  const port = Number(match?.[3]);
  return host && isIP(host) && port <= 65535 ? { host, port } : undefined;
}

/**
 * Environment configuration schema with strict validation
 */
const configSchema = z.object({
  // Required API configuration
  exa: z.object({
    apiKey: z.string().min(1, 'EXA_API_KEY is required'),
    baseUrl: z.string().url().default('https://api.exa.ai'),
    timeout: z.coerce.number().int().min(1000).max(60000).default(25000),
    retries: z.coerce.number().int().min(0).max(10).default(3)
  }),
  
  // Server configuration
  server: z.object({
    name: z.string().default('exa-search-server'),
    version: z.string().default(SERVER_VERSION)
  }),
  
  // Logging configuration
  logging: z.object({
    level: z.enum(['ERROR', 'WARN', 'INFO', 'DEBUG']).default(
      process.env.NODE_ENV === 'production' ? 'ERROR' : 'DEBUG'
    ),
    redactLogs: z.preprocess(
      (val) => val === 'false' ? false : true,
      z.boolean().default(true)
    )
  }),
  
  // Environment settings
  environment: z.object({
    nodeEnv: z.enum(['development', 'test', 'production']).default('development')
  }),
  
  // Tool defaults
  tools: z.object({
    defaultNumResults: z.coerce.number().int().min(1).max(50).default(3),
    defaultMaxCharacters: z.coerce.number().int().min(100).max(10000).default(3000)
  }),
  
  // Cache configuration
  cache: z.object({
    enabled: z.preprocess(
      (val) => val === 'false' ? false : true,
      z.boolean().default(true)
    ),
    maxSize: z.coerce.number().int().min(10).max(1000).default(100),
    ttlMinutes: z.coerce.number().int().min(1).max(60).default(5)
  }),

  // Voyage AI (optional: only the rerank/relevantTo options use it)
  voyage: z.object({
    apiKey: z.string().min(1).optional(),
    baseUrl: z.string().url().default('https://api.voyageai.com/v1'),
    rerankModel: z.string().min(1).default('rerank-3-lite'),
    timeout: z.coerce.number().int().min(1000).max(120000).default(30000)
  }).default({}),

  // TypeSafe Jev prompt-injection screen for web_fetch (off unless enabled)
  jevScreen: z.object({
    mode: z.enum(['off', 'shadow', 'warn']).default('off'),
    apiKey: z.string().min(1).optional(),
    baseUrl: z.string().url().default('https://api.typesafe.ai/v1'),
    model: z.string().min(1).default('jev-latest'),
    threshold: z.coerce.number().min(0).max(1).default(0.35),
    auditLog: z.string().min(1).optional(),
    timeout: z.coerce.number().int().min(1000).max(120000).default(30000)
  }).default({}).refine(
    s => s.mode === 'off' || s.apiKey !== undefined,
    { message: 'TYPESAFE_API_KEY is required when JEV_SCREEN is shadow or warn', path: ['apiKey'] }
  ),

  // Transport: stdio, or Streamable HTTP behind a token
  http: z.object({
    transport: z.enum(['stdio', 'http'], {
      errorMap: () => ({ message: 'EXA_TRANSPORT must be stdio or http' })
    }).default('stdio'),
    bind: z.string().default('127.0.0.1:8788').transform((value, ctx) => {
      const bind = parseBind(value);
      if (bind && loopback.check(bind.host, isIP(bind.host) === 6 ? 'ipv6' : 'ipv4')) return bind;
      ctx.addIssue({ code: 'custom', message: 'EXA_HTTP_BIND must be a loopback IP and port' });
      return z.NEVER;
    }),
    token: z.string().trim().min(32, 'EXA_HTTP_TOKEN must be at least 32 characters').superRefine((value, ctx) => {
      const at = value.search(/[^!-~]/) + 1;
      if (at) ctx.addIssue({ code: 'custom', message: `EXA_HTTP_TOKEN must be visible ASCII only; character ${at} is not` });
    }).optional(),
    allowedHosts: z.string().optional().transform((value, ctx) => {
      const hosts = value?.split(',').map(h => h.trim().toLowerCase().replace(/:443$/, '')) ?? [];
      if (!hosts.every(h => /^([\w.-]+|\[[\da-f:.]+\])(:[1-9]\d*)?$/.test(h) && Number(/:(\d+)$/.exec(h)?.[1] ?? 1) <= 65535)) {
        ctx.addIssue({ code: 'custom', message: 'EXA_HTTP_ALLOWED_HOSTS entries must be a host with an optional port' });
      }
      return hosts;
    })
  }).default({}).refine(
    h => h.transport !== 'http' || h.token !== undefined,
    { message: 'EXA_HTTP_TOKEN is required when EXA_TRANSPORT is http', path: ['token'] }
  )
}).strict();

/**
 * Raw environment variable mapping for validation
 */
function createRawConfig() {
  return {
    exa: {
      apiKey: process.env.EXA_API_KEY,
      baseUrl: process.env.EXA_BASE_URL,
      timeout: process.env.EXA_TIMEOUT,
      retries: process.env.EXA_RETRIES
    },
    server: {
      name: process.env.SERVER_NAME,
      version: process.env.SERVER_VERSION
    },
    logging: {
      level: process.env.LOG_LEVEL?.toUpperCase(),
      redactLogs: process.env.REDACT_LOGS
    },
    environment: {
      nodeEnv: process.env.NODE_ENV
    },
    tools: {
      defaultNumResults: process.env.DEFAULT_NUM_RESULTS,
      defaultMaxCharacters: process.env.DEFAULT_MAX_CHARACTERS
    },
    cache: {
      enabled: process.env.CACHE_ENABLED,
      maxSize: process.env.CACHE_MAX_SIZE,
      ttlMinutes: process.env.CACHE_TTL_MINUTES
    },
    voyage: {
      apiKey: process.env.VOYAGE_API_KEY || undefined,
      baseUrl: process.env.VOYAGE_BASE_URL,
      rerankModel: process.env.VOYAGE_RERANK_MODEL,
      timeout: process.env.VOYAGE_TIMEOUT
    },
    jevScreen: {
      mode: process.env.JEV_SCREEN?.toLowerCase(),
      apiKey: process.env.TYPESAFE_API_KEY || undefined,
      baseUrl: process.env.TYPESAFE_BASE_URL,
      model: process.env.JEV_MODEL,
      threshold: process.env.JEV_SCREEN_THRESHOLD,
      auditLog: process.env.JEV_AUDIT_LOG || undefined,
      timeout: process.env.JEV_TIMEOUT
    },
    http: {
      transport: process.env.EXA_TRANSPORT,
      bind: process.env.EXA_HTTP_BIND,
      token: process.env.EXA_HTTP_TOKEN || undefined,
      allowedHosts: process.env.EXA_HTTP_ALLOWED_HOSTS
    }
  };
}

/**
 * Logging, server and environment settings only, validated with the same
 * schema as getConfig() but without requiring EXA_API_KEY. The logger uses
 * this so that importing it never exits the process (e.g. for --list-tools).
 */
export function getLoggingConfig(): Pick<Config, 'logging' | 'server' | 'environment'> {
  const raw = createRawConfig();
  return {
    logging: configSchema.shape.logging.parse(raw.logging),
    server: configSchema.shape.server.parse(raw.server),
    environment: configSchema.shape.environment.parse(raw.environment)
  };
}

/**
 * Configuration type inferred from schema
 */
export type Config = z.infer<typeof configSchema>;

/**
 * Cached configuration instance
 */
let cachedConfig: Config | null = null;

/**
 * Validates and returns the application configuration
 * Fails fast with detailed error messages on validation failure
 */
export function getConfig(): Config {
  if (cachedConfig) {
    return cachedConfig;
  }
  
  try {
    const rawConfig = createRawConfig();
    const validatedConfig = configSchema.parse(rawConfig);
    
    // Freeze the configuration to prevent runtime modifications
    cachedConfig = Object.freeze(validatedConfig) as Config;
    
    return cachedConfig;
  } catch (error) {
    if (error instanceof z.ZodError) {
      /* eslint-disable no-console */
      console.error('\n❌ Configuration validation failed:');
      console.error('=====================================');
      
      // Group errors by path for better readability
      const errorsByPath = new Map<string, string[]>();
      
      error.errors.forEach(err => {
        const path = err.path.join('.');
        const message = err.message;
        
        if (!errorsByPath.has(path)) {
          errorsByPath.set(path, []);
        }
        errorsByPath.get(path)!.push(message);
      });
      
      // Display grouped errors
      errorsByPath.forEach((messages, path) => {
        console.error(`\n• ${path}:`);
        messages.forEach(msg => console.error(`  - ${msg}`));
      });
      
      console.error('\n📋 Required environment variables:');
      console.error('- EXA_API_KEY: Your Exa AI API key (required)');
      console.error('\n📋 Optional environment variables:');
      console.error('- LOG_LEVEL: ERROR, WARN, INFO, or DEBUG');
      console.error('- REDACT_LOGS: true or false (default: true)');
      console.error('- NODE_ENV: development, test, or production');
      console.error('\n💡 See .env.example for a complete configuration template');
      console.error('=====================================\n');
    } else {
      console.error('❌ Unexpected configuration error:', error);
    }
    /* eslint-enable no-console */
    
    // In test environment, throw the error instead of exiting
    if (process.env.NODE_ENV === 'test') {
      throw error;
    }
    
    process.exit(1);
  }
}

/**
 * Validates configuration without caching (useful for testing)
 */
export function validateConfig(rawConfig?: Record<string, unknown>): Config {
  const configToValidate = rawConfig || createRawConfig();
  return configSchema.parse(configToValidate);
}

/**
 * Clears the cached configuration (useful for testing)
 */
export function clearConfigCache(): void {
  cachedConfig = null;
}

/**
 * Returns a sanitized version of the config for logging (secrets redacted)
 */
export function getSanitizedConfig(): Record<string, unknown> {
  const config = getConfig();
  
  return {
    ...config,
    exa: {
      ...config.exa,
      apiKey: config.exa.apiKey ? '[REDACTED]' : undefined
    },
    voyage: {
      ...config.voyage,
      apiKey: config.voyage.apiKey ? '[REDACTED]' : undefined
    },
    jevScreen: {
      ...config.jevScreen,
      apiKey: config.jevScreen.apiKey ? '[REDACTED]' : undefined
    },
    http: {
      ...config.http,
      token: config.http.token ? '[REDACTED]' : undefined
    }
  };
}
