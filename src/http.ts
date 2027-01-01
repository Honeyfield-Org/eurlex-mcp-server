import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  toWebRequest,
} from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  isInitializeRequest,
  isLegacyRequest,
} from '@modelcontextprotocol/server';
import express, { type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import { SESSION_TTL_MS } from './constants.js';
import { createServer } from './server.js';

// Both SDK layers can report errors before the HTTP status is known. Keep
// the cause local to the request so client rejections stay out of server logs.
const diagnostics = new AsyncLocalStorage<{ cause?: Error }>();
function onerror(error: Error): void {
  const current = diagnostics.getStore();
  if (current) current.cause = error;
}

// Express's default development error page includes parser input and file paths.
const handleBodyError: express.ErrorRequestHandler = (
  error: { status?: number; type?: string },
  _req,
  res,
  next,
) => {
  if (!error.status || error.status < 400 || error.status >= 500) {
    next(error);
    return;
  }
  res.status(error.status).json({
    jsonrpc: '2.0',
    error:
      error.type === 'entity.parse.failed'
        ? { code: -32700, message: 'Parse error' }
        : { code: -32600, message: 'Invalid HTTP request' },
    id: null,
  });
};

/**
 * Parses a comma-separated env var into a trimmed, non-empty list of entries.
 * Returns undefined when the env var is unset or contains no usable entries.
 */
function parseHostList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.length > 0 ? entries : undefined;
}

export function createApp(): {
  app: express.Express;
  transports: Map<string, NodeStreamableHTTPServerTransport>;
  lastSeen: Map<string, number>;
} {
  const app = express();
  const proxies = parseHostList(process.env.MCP_TRUSTED_PROXIES);
  if (proxies) {
    // Express also accepts shorthand addresses. Only trust explicit IPs and CIDRs.
    for (const proxy of proxies) {
      const [address, prefix, extra] = proxy.split('/');
      const family = isIP(address);
      if (
        !family ||
        extra !== undefined ||
        (prefix !== undefined &&
          (!/^[1-9]\d*$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)))
      ) {
        throw new Error('MCP_TRUSTED_PROXIES requires IP addresses or CIDRs with nonzero prefixes');
      }
    }
    app.set('trust proxy', proxies);
  }

  // DNS rebinding protection is strictly opt-in via MCP_ALLOWED_HOSTS: this server
  // is deployed publicly (mcp.honeyfield.at) with no auth, and defaulting protection
  // on would break existing deployments whose env doesn't set it yet.
  const allowedHosts = parseHostList(process.env.MCP_ALLOWED_HOSTS);
  const allowedOrigins = parseHostList(process.env.MCP_ALLOWED_ORIGINS);
  if (!allowedHosts) {
    console.warn('MCP_ALLOWED_HOSTS not set — DNS rebinding protection disabled');
  }

  const transports = new Map<string, NodeStreamableHTTPServerTransport>();
  const lastSeen = new Map<string, number>();

  // The SDK's Express helpers compare hostnames only. Keep our exact Host
  // (including port) and Origin (including scheme) checks before both paths.
  if (allowedHosts) {
    app.use('/mcp', (req, res, next) => {
      const { host, origin } = req.headers;
      const invalidHost = !host || !allowedHosts.includes(host);
      if (
        invalidHost ||
        (origin !== undefined && allowedOrigins && !allowedOrigins.includes(origin))
      ) {
        res.status(403).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: invalidHost ? 'Invalid Host header' : 'Invalid Origin header',
          },
          id: null,
        });
        return;
      }
      next();
    });
  }

  app.use(
    '/mcp',
    rateLimit({
      windowMs: 60_000,
      max: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => {
        const sid = req.get('mcp-session-id');
        return sid && transports.has(sid) ? sid : ipKeyGenerator(req.ip ?? 'unknown');
      },
      message: { error: 'Too many requests. Please try again later.' },
    }),
  );
  app.use(express.json());
  app.use(handleBodyError);

  // A modern request has its own client envelope, including server/discover.
  // Leave malformed modern requests to the SDK for protocol-correct errors.
  // Auto mode waits for a result. SSE sends keepalives during slow Cellar reads.
  const modern = toNodeHandler(
    createMcpHandler(createServer, { legacy: 'reject', responseMode: 'sse', onerror }),
    { onerror },
  );
  app.post('/mcp', async (req, res, next) => {
    let probe;
    try {
      probe = await toWebRequest(req, req.body);
    } catch {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Invalid HTTP request' },
        id: null,
      });
      return;
    }
    try {
      if (await isLegacyRequest(probe, req.body)) next();
      else {
        const diagnostic: { cause?: Error } = {};
        await diagnostics.run(diagnostic, () => modern(req, res, req.body));
        if (res.statusCode >= 500) {
          console.error('MCP HTTP request failed:', res.statusCode, diagnostic.cause);
        }
      }
    } catch (error) {
      next(error);
    }
  });

  // Sweep stale sessions (unref'd so it doesn't prevent exit)
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [sid, ts] of lastSeen) {
      if (now - ts > SESSION_TTL_MS) {
        const t = transports.get(sid);
        if (t) {
          t.close?.();
          transports.delete(sid);
        }
        lastSeen.delete(sid);
      }
    }
  }, 60_000);
  sweep.unref();

  // Health check
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'eurlex-mcp-server',
      activeSessions: transports.size,
    });
  });

  // POST /mcp — create or reuse session
  app.post('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (sessionId) {
      const transport = transports.get(sessionId);
      if (transport) {
        lastSeen.set(sessionId, Date.now());
        await transport.handleRequest(req, res, req.body);
        return;
      }
      // Unknown or expired id (previous container after a deploy, or swept after
      // SESSION_TTL_MS). The MCP Streamable HTTP spec requires 404 here so the client
      // starts a new session with a fresh initialize request. An initialize request
      // that still carries a stale id is simply accepted as that new session.
      if (!isInitializeRequest(req.body)) {
        res.status(404).json({
          error:
            'Unknown or expired session ID — start a new session with an initialize request and no Mcp-Session-Id header',
        });
        return;
      }
    } else if (!isInitializeRequest(req.body)) {
      res.status(400).json({ error: 'First request must be an initialize request' });
      return;
    }

    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: (): string => randomUUID(),
      onsessioninitialized: (sid: string): void => {
        transports.set(sid, transport);
        lastSeen.set(sid, Date.now());
      },
    });

    transport.onclose = (): void => {
      const sid = transport.sessionId;
      if (sid) {
        transports.delete(sid);
        lastSeen.delete(sid);
      }
    };

    const server = createServer();
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  // GET /mcp — SSE on existing session
  app.get('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId) {
      res.status(400).json({ error: 'Missing session ID' });
      return;
    }
    const transport = transports.get(sessionId);
    if (!transport) {
      res.status(404).json({ error: 'Unknown or expired session ID' });
      return;
    }
    await transport.handleRequest(req, res);
  });

  // DELETE /mcp — session cleanup
  app.delete('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId) {
      res.status(400).json({ error: 'Missing session ID' });
      return;
    }
    const transport = transports.get(sessionId);
    if (!transport) {
      res.status(404).json({ error: 'Unknown or expired session ID' });
      return;
    }
    await transport.handleRequest(req, res);
  });

  return { app, transports, lastSeen };
}

// ---------------------------------------------------------------------------
// Auto-start (guarded — does not run during tests)
// ---------------------------------------------------------------------------

if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  const { app } = createApp();
  const PORT = process.env.PORT ?? 3001;
  app.listen(Number(PORT), () => {
    console.log(`eurlex-mcp-server listening on http://localhost:${PORT}`);
  });
}
