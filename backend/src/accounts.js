import bcrypt from 'bcrypt';
import { Router, json } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { runtimes } from './docker-runner.js';

const { Schema } = mongoose;
const userSchema = new Schema({
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true, select: false },
}, { timestamps: true });

const projectSchema = new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  name: { type: String, required: true, maxlength: 100 },
  language: { type: String, required: true, enum: [...runtimes.keys()] },
  code: { type: String, default: '' },
  stdin: { type: String, default: '' },
}, { timestamps: true });
projectSchema.index({ owner: 1, updatedAt: -1, _id: -1 });

const issuer = 'cloud-code-runner';
const audience = 'cloud-code-runner-api';

export async function createAccountRouter({ uri, secret }) {
  if (!uri) throw new Error('MONGODB_URI is required to enable accounts.');
  if (Buffer.byteLength(secret ?? '') < 32) throw new Error('JWT_SECRET must be at least 32 bytes.');

  const dummyHash = await bcrypt.hash('dummy password for comparable login timing', 12);
  const db = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 });
  const User = db.model('User', userSchema);
  const Project = db.model('Project', projectSchema);
  try {
    await db.asPromise();
    await Promise.all([User.init(), Project.init()]);
  } catch (error) {
    await db.close();
    throw error;
  }

  const router = Router();
  const parseJson = json({ limit: '256kb' });

  function readCredentials(body) {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body?.password;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) return null;
    return { email, password };
  }

  function session(user) {
    const token = jwt.sign({}, secret, {
      algorithm: 'HS256', issuer, audience, subject: user.id, expiresIn: '1h',
    });
    return { token, user: { id: user.id, email: user.email } };
  }

  router.post('/auth/register', parseJson, async (req, res) => {
    const credentials = readCredentials(req.body);
    if (!credentials) return res.status(400).json({ error: 'Enter a valid email and a password of at least 8 characters and at most 72 bytes.' });
    const passwordHash = await bcrypt.hash(credentials.password, 12);
    try {
      const user = await User.create({ email: credentials.email, passwordHash });
      return res.status(201).json(session(user));
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: 'That email is already registered.' });
      throw error;
    }
  });

  router.post('/auth/login', parseJson, async (req, res) => {
    const credentials = readCredentials(req.body);
    if (!credentials) return res.status(401).json({ error: 'Invalid email or password.' });
    const user = await User.findOne({ email: credentials.email }).select('+passwordHash');
    const matches = await bcrypt.compare(credentials.password, user?.passwordHash ?? dummyHash);
    if (!user || !matches) return res.status(401).json({ error: 'Invalid email or password.' });
    return res.json(session(user));
  });

  function requireAccount(req, res, next) {
    const bearer = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '');
    if (bearer) {
      try {
        const { sub } = jwt.verify(bearer[1], secret, { algorithms: ['HS256'], issuer, audience });
        if (mongoose.isObjectIdOrHexString(sub)) {
          req.ownerId = sub;
          return next();
        }
      } catch {
        // Invalid or expired credentials use the same response.
      }
    }
    return res.status(401).json({ error: 'A valid bearer token is required.' });
  }

  router.use('/projects', requireAccount);

  router.param('id', (req, res, next, id) => {
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ error: 'Invalid project ID.' });
    req.projectFilter = { _id: id, owner: req.ownerId };
    return next();
  });

  function readProject(body) {
    const { name, language, code = '', stdin = '' } = body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        !runtimes.has(language) || typeof code !== 'string' || Buffer.byteLength(code) > 32 * 1024 ||
        typeof stdin !== 'string' || Buffer.byteLength(stdin) > 8 * 1024) return null;
    return { name: name.trim(), language, code, stdin };
  }

  router.get('/projects', async (req, res) => {
    res.json(await Project.find({ owner: req.ownerId }).sort({ updatedAt: -1, _id: -1 }).lean());
  });

  router.post('/projects', parseJson, async (req, res) => {
    const fields = readProject(req.body);
    if (!fields) return res.status(400).json({ error: 'Invalid project name, language, code or stdin.' });
    const project = await Project.create({ ...fields, owner: req.ownerId });
    return res.status(201).json(project);
  });

  router.get('/projects/:id', async (req, res) => {
    const project = await Project.findOne(req.projectFilter).lean();
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    return res.json(project);
  });

  router.put('/projects/:id', parseJson, async (req, res) => {
    const fields = readProject(req.body);
    if (!fields) return res.status(400).json({ error: 'Invalid project name, language, code or stdin.' });
    const project = await Project.findOneAndUpdate(req.projectFilter, { $set: fields }, { returnDocument: 'after', runValidators: true }).lean();
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    return res.json(project);
  });

  router.delete('/projects/:id', async (req, res) => {
    const { deletedCount } = await Project.deleteOne(req.projectFilter);
    if (!deletedCount) return res.status(404).json({ error: 'Project not found.' });
    return res.status(204).end();
  });

  return { router, requireAccount, close: () => db.close() };
}
