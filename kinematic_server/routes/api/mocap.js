const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const authenticateToken = require('../../utils/authenticateToken');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

function safeSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function safeUserId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/**
 * 服务端最后一道保险：
 * 只保留 actor.userId === 当前登录用户的 actor。
 * 即使旧前端/缓存页面传了两人合并文件，也不会写入别人的数据。
 */
function filterNdjsonForUser(buffer, userId) {
  const lines = [];
  let frameCount = 0;
  const text = buffer.toString('utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const raw = rawLine.trim();
    if (!raw) continue;
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch (e) {
      continue;
    }
    if (!frame || !Array.isArray(frame.actors)) continue;
    const actors = frame.actors.filter(a => a && a.userId === userId);
    if (!actors.length) continue;
    lines.push(JSON.stringify({ ...frame, actors }));
    frameCount++;
  }
  const ndjson = lines.join('\n');
  return {
    ndjson,
    frameCount,
    bytes: Buffer.byteLength(ndjson, 'utf8')
  };
}

/**
 * 清理按人汇总(mocapSummary)。
 * 只保留能直接定位到人的字段；多目的 actorId 不进入。
 */
function sanitizeSummary(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 8).map((p) => {
    if (!p || typeof p !== 'object') return null;
    const uid = typeof p.userId === 'string' ? p.userId.slice(0, 64) : null;
    const name = typeof p.username === 'string' ? p.username.slice(0, 64) : null;
    const jumps = Number.isFinite(Number(p.mocapJumps)) ? Math.max(0, Math.floor(Number(p.mocapJumps))) : null;
    return {
      userId: uid,
      username: name,
      lane: Number.isFinite(Number(p.lane)) ? Number(p.lane) : null,
      boxName: typeof p.boxName === 'string' ? p.boxName.slice(0, 32) : null,
      seen: p.seen === true,
      mocapJumps: jumps
    };
  }).filter(Boolean);
}

router.post('/upload', authenticateToken, upload.single('mocapDataFile'), async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!safeSessionId(sessionId)) return res.status(400).json({ code: 400, message: 'sessionId 无效' });
    if (!req.file || !req.file.buffer.length) {
      return res.status(400).json({ code: 400, message: '缺少多目原始数据文件' });
    }

    // 每个用户用自己的 token 上传自己的那一份
    const userId = req.user && req.user.userId ? String(req.user.userId) : '';
    if (!safeUserId(userId)) {
      return res.status(401).json({ code: 401, message: '用户身份无效' });
    }

    let metadata = {};
    if (req.body.metadata) {
      try {
        metadata = JSON.parse(req.body.metadata);
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('metadata 类型无效');
      } catch (error) {
        return res.status(400).json({ code: 400, message: 'metadata 必须是有效 JSON' });
      }
    }

    // 防止旧版大屏把两人合并文件塞进某一个用户目录
    const metadataUserId = typeof metadata.userId === 'string' ? metadata.userId : '';
    if (metadataUserId !== userId) {
      return res.status(400).json({
        code: 400,
        message: 'metadata.userId 与当前登录用户不一致，请更新大屏端按人上传'
      });
    }

    // 时长目录: 60s / 90s / 120s; 缺失时落到 unknown
    const durationNum = Number(metadata.durationSec);
    const durationSec = Number.isFinite(durationNum) && durationNum > 0 ? Math.floor(durationNum) : null;
    const durationFolder = durationSec ? `${durationSec}s` : 'unknown';

    // 和单目一致: mocap-data/<duration>s/<userId>/<sessionId>.ndjson
    const userDir = path.join(__dirname, '../../public/mocap-data', durationFolder, userId);
    await fs.promises.mkdir(userDir, { recursive: true });
    const dataFile = `${sessionId}.ndjson`;

    // 只保留当前用户自己的 actor；没有自己的帧则拒绝，不生成文件
    const filtered = filterNdjsonForUser(req.file.buffer, userId);
    if (!filtered.frameCount) {
      return res.status(400).json({ code: 400, message: '上传数据中没有当前用户的多目帧' });
    }

    // 只写多目数据本体；定位信息由目录 userId + 文件名 sessionId + SportRecord.mocapSessionId 提供
    await fs.promises.writeFile(path.join(userDir, dataFile), filtered.ndjson, 'utf8');

    return res.status(201).json({
      code: 201,
      message: '多目数据上传成功',
      data: {
        sessionId,
        userId,
        durationSec,
        bytes: filtered.bytes,
        frameCount: filtered.frameCount,
        dataPath: `/mocap-data/${durationFolder}/${userId}/${dataFile}`
      }
    });
  } catch (error) {
    console.error('保存多目数据失败:', error);
    return res.status(500).json({ code: 500, message: '保存多目数据失败' });
  }
});

module.exports = router;
