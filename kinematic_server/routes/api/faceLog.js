const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const LOG_DIR = path.join(__dirname, '../../logs');
const MAX_EVENTS_PER_REQUEST = 50;
const MAX_QUEUE_EVENTS_SERVER = 50;

let logDirReady = false;
try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  logDirReady = true;
} catch (_) {
  logDirReady = false;
}

function cstNow(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 23)
    .replace('T', ' ') + ' +0800';
}

function cstDate(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function safeText(value, maxLen = 300) {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/[\r\n]+/g, ' ').trim();
  return text ? text.slice(0, maxLen) : null;
}

function finiteNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function getClientIp(req) {
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || '-';
}

function sanitizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const status = safeText(raw.status, 50);
  if (!status) return null;
  return {
    clientTs: safeText(raw.clientTs, 40),
    clientRequestId: safeText(raw.requestId ?? raw.clientRequestId, 80),
    side: raw.side === 'left' || raw.side === 'right' ? raw.side : null,
    status,
    stage: safeText(raw.stage, 30),
    similarity: finiteNumber(raw.similarity),
    threshold: finiteNumber(raw.threshold),
    httpStatus: finiteNumber(raw.httpStatus),
    code: finiteNumber(raw.code),
    elapsedMs: finiteNumber(raw.elapsedMs),
    timeoutMs: finiteNumber(raw.timeoutMs),
    errorName: safeText(raw.errorName, 120),
    errorMessage: safeText(raw.errorMessage, 300),
    message: safeText(raw.message, 300)
  };
}

router.post('/face-log', async (req, res) => {
  try {
    const body = req.body || {};
    const rawEvents = Array.isArray(body.events) ? body.events : (body.event ? [body.event] : []);
    if (rawEvents.length === 0) {
      return res.status(400).json({ code: 400, message: '缺少人脸识别事件' });
    }
    if (rawEvents.length > MAX_EVENTS_PER_REQUEST) {
      return res.status(400).json({ code: 400, message: '事件数量过多' });
    }

    const events = rawEvents.map(sanitizeEvent).filter(Boolean).slice(0, MAX_QUEUE_EVENTS_SERVER);
    if (events.length === 0) {
      return res.status(400).json({ code: 400, message: '事件字段无效' });
    }

    const now = new Date();
    const serverTs = cstNow(now);
    const date = cstDate(now);
    const base = {
      serverTs,
      serverRequestId: req.requestId || null,
      ip: getClientIp(req),
      userAgent: safeText(req.headers && req.headers['user-agent'], 240)
    };
    const records = events.map(event => ({ ...base, source: 'bigscreen-client', ...event }));

    if (!logDirReady) {
      await fs.promises.mkdir(LOG_DIR, { recursive: true });
      logDirReady = true;
    }
    const file = path.join(LOG_DIR, `face-client-${date}.jsonl`);
    await fs.promises.appendFile(file, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    for (const record of records) {
      console.log('[FACE_CLIENT] ' + JSON.stringify(record));
    }
    res.status(200).json({ code: 200, message: '保存成功', saved: records.length });
  } catch (err) {
    console.error('[FACE_CLIENT_LOG_ERROR]', err);
    res.status(500).json({ code: 500, message: '保存日志失败' });
  }
});

module.exports = router;
