import express, { Request, Response } from 'express';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { existsSync } from 'fs';
import http from 'http';
import path from 'path';
import { spawn, spawnSync, ChildProcess } from 'child_process';
import { Pool, neonConfig } from '@neondatabase/serverless';
import ws from 'ws';

class IPv4WebSocket extends ws {
  constructor(address: string | URL) {
    super(address, { family: 4 });
  }
}

neonConfig.webSocketConstructor = IPv4WebSocket;

const ROOT = process.cwd();
const PORT = Number(process.env.PORT) || 3000;

for (const envFile of [
  path.resolve(ROOT, 'lugha_tutor', '.env'),
  path.resolve(ROOT, '.env'),
]) {
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
}

const PYTHON_HOST = '127.0.0.1';
const PYTHON_PORT = Number(process.env.PYTHON_PORT) || 8765;
const DJANGO_HOST = '127.0.0.1';
const DJANGO_PORT = Number(process.env.DJANGO_PORT) || 8000;
const BACKEND_STARTUP_TIMEOUT_MS = 30_000;
const BACKEND_HEALTH_REQUEST_TIMEOUT_MS = 5_000;
const configuredAdminUrlPath = (
  process.env.ADMIN_URL_PATH || 'secure-faculty-admin-9f3a'
)
  .trim()
  .replace(/^\/+|\/+$/g, '');
if (!configuredAdminUrlPath) {
  throw new Error('ADMIN_URL_PATH must be a non-root path.');
}
const ADMIN_URL_PREFIX = `/${configuredAdminUrlPath}`;
const SESSION_COOKIE_NAME = 'lugha_session';
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

type AuthenticatedUser = {
  uid: string;
  full_name: string;
  email: string;
  role: string;
  is_admin: boolean;
  auth_session_version: number;
};

function sessionSigningKey(): Buffer {
  const secret = process.env.AUTH_SESSION_SECRET || '';
  const key = Buffer.from(secret, 'utf8');
  if (key.length < 32) {
    throw new Error('AUTH_SESSION_SECRET must contain at least 32 bytes.');
  }
  return key;
}

function sessionTokenFromRequest(req: Request): string | null {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const [name, ...valueParts] = part.trim().split('=');
    if (name === SESSION_COOKIE_NAME) {
      return valueParts.join('=') || null;
    }
  }
  return null;
}

async function authenticatedUser(req: Request): Promise<AuthenticatedUser | null> {
  const token = sessionTokenFromRequest(req);
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 && parts.length !== 4) return null;

  const uid = parts[0];
  if (!uid || !/^[A-Za-z0-9_-]+$/.test(uid)) return null;

  let authVersion = 0;
  let expiresAtText: string;
  let signatureText: string;
  let payload: string;
  if (parts.length === 4) {
    const authVersionText = parts[1];
    expiresAtText = parts[2];
    signatureText = parts[3];
    if (
      !authVersionText ||
      !/^\d+$/.test(authVersionText) ||
      !expiresAtText ||
      !signatureText
    ) {
      return null;
    }
    authVersion = Number(authVersionText);
    if (!Number.isSafeInteger(authVersion)) return null;
    payload = `${uid}.${authVersionText}.${expiresAtText}`;
  } else {
    expiresAtText = parts[1];
    signatureText = parts[2];
    if (!expiresAtText || !signatureText) return null;
    payload = `${uid}.${expiresAtText}`;
  }
  if (!/^\d+$/.test(expiresAtText) || !/^[A-Za-z0-9_-]+$/.test(signatureText)) {
    return null;
  }

  const expiresAt = Number(expiresAtText);
  const now = Math.floor(Date.now() / 1000);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + SESSION_MAX_AGE_SECONDS
  ) {
    return null;
  }

  const expected = createHmac('sha256', sessionSigningKey()).update(payload).digest();
  const provided = Buffer.from(signatureText, 'base64url');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return null;
  }

  const { rows } = await pool.query<AuthenticatedUser>(
    `SELECT uid, full_name, email, role, is_admin, auth_session_version
     FROM users WHERE uid = $1 AND is_active = TRUE`,
    [uid],
  );
  const user = rows[0];
  return user && Number(user.auth_session_version) === authVersion ? user : null;
}

function sameOriginRequest(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    return (
      (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') &&
      parsedOrigin.host.toLowerCase() === (req.get('host') || '').toLowerCase()
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL (Neon Cloud via WebSockets / Port 443)
// ---------------------------------------------------------------------------
if (!process.env.LUGHA_DATABASE_URL) {
  console.error('LUGHA_DATABASE_URL is not set. Add it to your environment / .env file.');
  process.exit(1);
}

export const pool = new Pool({
  connectionString: process.env.LUGHA_DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});

pool.on('error', (err: Error) => {
  console.error('Unexpected PostgreSQL pool error:', err.message);
});

async function verifyDatabase() {
  const { rows } = await pool.query('SELECT NOW() AS now');
  console.log(`PostgreSQL (Neon) connected at ${rows[0].now}`);
}

async function initializeDatabase() {
  const { rows } = await pool.query(`
    SELECT
      to_regclass('users') IS NOT NULL AS users,
      to_regclass('courses') IS NOT NULL AS courses,
      to_regclass('enrollments') IS NOT NULL AS enrollments,
      to_regclass('audio_submissions') IS NOT NULL AS audio_submissions,
      to_regclass('security_audit_logs') IS NOT NULL AS security_audit_logs
  `);
  const requiredTables = [
    'users',
    'courses',
    'enrollments',
    'audio_submissions',
    'security_audit_logs',
  ] as const;
  const missingTables = requiredTables.filter((table) => !rows[0][table]);
  if (missingTables.length > 0) {
    throw new Error(
      `Apply schema.sql before starting the API; missing tables: ${missingTables.join(', ')}`,
    );
  }
  console.log('Canonical PostgreSQL schema verified.');
}

// ---------------------------------------------------------------------------
// Python API backend (app.py) & Django Tutor/Admin backend (lugha_tutor)
// ---------------------------------------------------------------------------
let pythonProcess: ChildProcess | null = null;
let djangoProcess: ChildProcess | null = null;
let shuttingDown = false;
let pythonRestarts = 0;
let djangoRestarts = 0;

function resolvePythonExecutable(): string {
  for (const base of [ROOT, path.resolve(ROOT, 'lugha_tutor')]) {
    const venvPython = path.resolve(
      base,
      '.venv',
      process.platform === 'win32' ? 'Scripts' : 'bin',
      process.platform === 'win32' ? 'python.exe' : 'python',
    );
    if (existsSync(venvPython)) return venvPython;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function collectDjangoStaticFiles(): void {
  const djangoDir = path.resolve(ROOT, 'lugha_tutor');
  if (!existsSync(path.resolve(djangoDir, 'manage.py'))) return;

  const result = spawnSync(
    resolvePythonExecutable(),
    ['manage.py', 'collectstatic', '--noinput'],
    {
      cwd: djangoDir,
      env: {
        ...process.env,
        DATABASE_URL: process.env.DATABASE_URL || process.env.LUGHA_DATABASE_URL,
        PYTHONUNBUFFERED: '1',
      },
      stdio: 'inherit',
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Django collectstatic failed with exit code ${result.status ?? 'unknown'}.`);
  }
}

function startPythonBackend() {
  const scriptPath = path.resolve(ROOT, 'backend', 'app.py');
  if (!existsSync(scriptPath)) {
    console.log('Python backend script not found at path; skipping.');
    return null;
  }

  const child = spawn(resolvePythonExecutable(), [scriptPath], {
    cwd: ROOT,
    env: {
      ...process.env,
      PYTHON_HOST,
      PYTHON_PORT: String(PYTHON_PORT),
      PYTHONUNBUFFERED: '1',
    },
    stdio: 'inherit',
  });

  child.on('exit', (code) => {
    if (shuttingDown) return;
    if (++pythonRestarts > 5) {
      console.error('Python backend keeps failing; giving up.');
      return;
    }
    console.error(`Python backend exited with code ${code}; restart ${pythonRestarts}/5 in 2s...`);
    setTimeout(() => {
      if (shuttingDown) return;
      pythonProcess = startPythonBackend();
    }, 2000);
  });

  return child;
}

function startDjangoBackend() {
  const djangoDir = path.resolve(ROOT, 'lugha_tutor');
  if (!existsSync(path.resolve(djangoDir, 'manage.py'))) {
    console.log('Django tutor project not found; skipping.');
    return null;
  }

  const child = spawn(
    resolvePythonExecutable(),
    [
      '-m',
      'gunicorn',
      'config.wsgi:application',
      '--bind',
      `${DJANGO_HOST}:${DJANGO_PORT}`,
      '--workers',
      '1',
      '--threads',
      '4',
      '--access-logfile',
      '-',
      '--error-logfile',
      '-',
      '--capture-output',
    ],
    {
      cwd: djangoDir,
      env: {
        ...process.env,
        DATABASE_URL: process.env.DATABASE_URL || process.env.LUGHA_DATABASE_URL,
        PYTHONUNBUFFERED: '1',
      },
      stdio: 'inherit',
    },
  );

  child.on('exit', (code) => {
    if (shuttingDown) return;
    if (++djangoRestarts > 5) {
      console.error('Django tutor backend keeps failing; giving up.');
      return;
    }
    console.error(`Django tutor backend exited with code ${code}; restart ${djangoRestarts}/5 in 2s...`);
    setTimeout(() => {
      if (shuttingDown) return;
      djangoProcess = startDjangoBackend();
    }, 2000);
  });

  return child;
}

function waitForPort(
  host: string,
  port: number,
  checkPath: string,
  timeoutMs = BACKEND_STARTUP_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    const check = () => {
      if (settled) return;
      const retryOrReject = () => {
        if (settled) return;
        if (Date.now() >= deadline) {
          settled = true;
          reject(new Error(`Backend health check timed out: http://${host}:${port}${checkPath}`));
          return;
        }
        setTimeout(check, 200);
      };
      const req = http.get({ hostname: host, port, path: checkPath }, (res) => {
        res.resume();
        if (res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400) {
          settled = true;
          resolve();
        } else {
          retryOrReject();
        }
      });
      req.setTimeout(BACKEND_HEALTH_REQUEST_TIMEOUT_MS, () => req.destroy());
      req.on('error', retryOrReject);
    };
    check();
  });
}

function proxyRequest(targetHost: string, targetPort: number, preserveOriginalHost = false) {
  return (req: Request, res: Response) => {
    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      'x-forwarded-host': req.headers.host,
      host:
        preserveOriginalHost && req.headers.host
          ? req.headers.host
          : `${targetHost}:${targetPort}`,
      'x-forwarded-proto': (req.headers['x-forwarded-proto'] as string) || 'https',
    };
    delete headers['x-user-role'];
    delete headers['x-user-email'];

    const proxyReq = http.request(
      {
        hostname: targetHost,
        port: targetPort,
        path: req.originalUrl,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        res.status(proxyRes.statusCode || 502);
        Object.entries(proxyRes.headers).forEach(([key, value]) => {
          if (value !== undefined) {
            res.setHeader(key, value);
          }
        });
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.status(502).json({
          error: 'Upstream backend unavailable',
          detail: err.message,
        });
      }
    });

    req.pipe(proxyReq);
  };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
async function startServer() {
  sessionSigningKey();
  await verifyDatabase();
  await initializeDatabase();

  const cleanup = async () => {
    shuttingDown = true;
    if (pythonProcess && !pythonProcess.killed) pythonProcess.kill('SIGTERM');
    if (djangoProcess && !djangoProcess.killed) djangoProcess.kill('SIGTERM');
    try {
      await pool.end();
    } catch (err) {
      console.error('Error closing PostgreSQL pool:', (err as Error).message);
    }
  };
  try {
    collectDjangoStaticFiles();
    pythonProcess = startPythonBackend();
    djangoProcess = startDjangoBackend();
    if (djangoProcess && !pythonProcess) {
      throw new Error('The Python API backend is required when the Django tutor portal is enabled.');
    }
    await Promise.all([
      ...(pythonProcess
        ? [waitForPort(PYTHON_HOST, PYTHON_PORT, '/api/health')]
        : []),
      ...(djangoProcess
        ? [waitForPort(DJANGO_HOST, DJANGO_PORT, '/accounts/login/')]
        : []),
    ]);
  } catch (err) {
    await cleanup();
    throw err;
  }

  process.on('SIGINT', async () => {
    await cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await cleanup();
    process.exit(0);
  });

  const app = express();

  app.use('/public', express.static(path.resolve(ROOT, 'public')));

  app.get('/api/db-health', async (_req: Request, res: Response) => {
    try {
      const { rows } = await pool.query('SELECT NOW() AS now');
      res.json({ status: 'ok', time: rows[0].now });
    } catch (err) {
      console.error('Database health check failed:', (err as Error).message);
      res.status(503).json({ status: 'error', error: 'Database unavailable.' });
    }
  });

  app.get('/api/courses', async (_req: Request, res: Response) => {
    try {
      const result = await pool.query('SELECT * FROM courses ORDER BY id ASC');
      res.json({ courses: result.rows });
    } catch (err) {
      console.error('Database error fetching courses:', (err as Error).message);
      res.status(500).json({ error: 'Database error fetching courses' });
    }
  });


// Get Q&A messages
  app.get('/api/questions', async (req: Request, res: Response) => {
    try {
      const user = await authenticatedUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      const courseId = String(req.query.courseId || '').trim();

      if (user.role === 'tutor' && user.is_admin) {
        const { rows } = await pool.query(
          'SELECT * FROM course_questions ORDER BY created_at DESC LIMIT 200'
        );
        return res.json({ questions: rows });
      }
      if (user.role !== 'student') {
        return res.status(403).json({ error: 'Student or tutor access required.' });
      }

      if (courseId) {
        const { rows } = await pool.query(
          `SELECT * FROM course_questions
           WHERE student_uid = $1 AND course_id = $2
           ORDER BY created_at DESC LIMIT 100`,
          [user.uid, courseId]
        );
        return res.json({ questions: rows });
      }

      const { rows } = await pool.query(
        'SELECT * FROM course_questions WHERE student_uid = $1 ORDER BY created_at DESC LIMIT 100',
        [user.uid]
      );
      return res.json({ questions: rows });
    } catch (err) {
      console.error('Error fetching course questions:', (err as Error).message);
      return res.status(500).json({ error: 'Unable to fetch course questions.' });
    }
  });

  // Student posts a new question
  app.post('/api/questions', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    try {
      if (!sameOriginRequest(req)) {
        return res.status(403).json({ error: 'Cross-origin request rejected.' });
      }
      const user = await authenticatedUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      if (user.role !== 'student') {
        return res.status(403).json({ error: 'Student account required.' });
      }

      const body = req.body as Record<string, unknown>;
      const courseId = String(body.courseId ?? body.course_id ?? '').trim();
      const languageName = String(body.languageName ?? body.language_name ?? '').trim();
      const questionText = String(body.questionText ?? body.question_text ?? '').trim();
      if (!courseId || !questionText || questionText.length > 5000) {
        return res.status(400).json({ error: 'courseId and a valid questionText are required.' });
      }

      const { rows } = await pool.query(
        `INSERT INTO course_questions
          (id, course_id, language_name, student_uid, student_name, student_email, question_text, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
         RETURNING *`,
        [
          `qna-${randomUUID()}`,
          courseId,
          languageName.slice(0, 100),
          user.uid,
          user.full_name,
          user.email,
          questionText,
        ]
      );

      return res.status(201).json({ question: rows[0] });
    } catch (err) {
      console.error('Error saving course question:', (err as Error).message);
      return res.status(500).json({ error: 'Unable to save course question.' });
    }
  });

  // Tutor replies to a student question
  app.post('/api/tutor/questions/reply', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    try {
      if (!sameOriginRequest(req)) {
        return res.status(403).json({ error: 'Cross-origin request rejected.' });
      }
      const user = await authenticatedUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      if (user.role !== 'tutor' || !user.is_admin) {
        return res.status(403).json({ error: 'Tutor access required.' });
      }

      const body = req.body as Record<string, unknown>;
      const questionId = String(body.questionId ?? body.question_id ?? '').trim();
      const tutorReply = String(body.tutorReply ?? body.tutor_reply ?? '').trim();

      if (!questionId || !tutorReply || tutorReply.length > 5000) {
        return res.status(400).json({ error: 'questionId and tutorReply are required.' });
      }

      const { rows } = await pool.query(
        `UPDATE course_questions
         SET tutor_reply = $1,
             replied_by = $2,
             status = 'answered',
             replied_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [tutorReply, user.full_name, questionId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Question not found.' });
      }

      return res.json({ question: rows[0] });
    } catch (err) {
      console.error('Error replying to course question:', (err as Error).message);
      return res.status(500).json({ error: 'Unable to reply to course question.' });
    }
  });


  // 1. Main Python API
  app.use('/api', proxyRequest(PYTHON_HOST, PYTHON_PORT, false));

  // 2. Private Django Tutor & Admin routes (not linked on the landing page)
  const djangoProxy = proxyRequest(DJANGO_HOST, DJANGO_PORT, true);
  app.use(
    ['/tutor', '/accounts/login', '/accounts/logout', '/static', ADMIN_URL_PREFIX],
    djangoProxy,
  );

  // 3. Public Landing Page & Student Frontend (unchanged)
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Gateway listening on http://0.0.0.0:${PORT} -> Python API (${PYTHON_PORT}) & Django Tutor (${DJANGO_PORT})`,
    );
  });
}

startServer().catch((err: unknown) => {
  console.error('Server startup failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});