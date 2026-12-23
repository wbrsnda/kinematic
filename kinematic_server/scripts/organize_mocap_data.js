#!/usr/bin/env node
/**
 * organize_mocap_data.js
 * --------------------------------------------------------------------------
 * 一次性整理旧的多目数据：
 *
 *   旧: public/mocap-data/<duration>/<sessionId>/<sessionId>.ndjson   (两个人合在一起)
 *   新: public/mocap-data/<duration>/<userId>/<sessionId>.ndjson      (每人一份)
 *
 * 规则:
 *   - 只保留 actor.userId 为合法字符串的 actor；
 *   - 没有 userId 的 actor 直接丢弃，不生成 unknown 文件；
 *   - 两个人参加 -> 生成两份文件；只有一个人 -> 只生成一份；
 *   - 每个用户同时写 <sessionId>.json 和 <sessionId>.summary.json；
 *   - 默认 dry-run，只打印将要做什么，不写文件。
 *
 * 用法:
 *   node scripts/organize_mocap_data.js
 *   node scripts/organize_mocap_data.js --apply
 *   node scripts/organize_mocap_data.js --apply --force
 *   node scripts/organize_mocap_data.js --apply --move-old
 *   node scripts/organize_mocap_data.js --root=/app/jump/kinematic_server/public/mocap-data
 *
 * 说明:
 *   - 默认不删除/移动旧文件；确认新文件无误后可加 --move-old 移到 _legacy/。
 *   - 幂等：目标文件已存在时默认跳过；--force 才覆盖。
 *   - 新结构目录（<duration>/<userId>/）不会被当成旧 session 处理。
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : def;
};
const hasFlag = name => argv.includes(`--${name}`);

const DEFAULT_ROOT = path.resolve(__dirname, '../public/mocap-data');
const ROOT = path.resolve(argOf('root', DEFAULT_ROOT));
const APPLY = hasFlag('apply');
const FORCE = hasFlag('force');
const MOVE_OLD = hasFlag('move-old');
const VERBOSE = hasFlag('verbose');

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const safeId = value => typeof value === 'string' && SAFE_ID.test(value);
const isDir = ent => ent && ent.isDirectory();

function log(...args) {
  console.log(...args);
}

/**
 * 把一帧按 actor.userId 拆开。
 * 同一帧里如果两个人都有 userId，会分别进入各自的输出。
 */
function splitSessionNdjson(text) {
  const users = new Map();
  const stats = { lines: 0, badLines: 0, noIdActors: 0, noIdFrames: 0, outputLines: 0 };
  for (const rawLine of text.split(/\r?\n/)) {
    const raw = rawLine.trim();
    if (!raw) continue;
    stats.lines++;
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch (e) {
      stats.badLines++;
      continue;
    }
    if (!frame || !Array.isArray(frame.actors)) continue;

    const perUser = new Map();
    for (const actor of frame.actors) {
      if (!actor || typeof actor !== 'object') continue;
      const uid = typeof actor.userId === 'string' ? actor.userId.trim() : '';
      if (!safeId(uid)) {
        stats.noIdActors++;
        continue;
      }
      if (!perUser.has(uid)) perUser.set(uid, []);
      perUser.get(uid).push(actor);
    }
    if (!perUser.size) {
      stats.noIdFrames++;
      continue;
    }
    for (const [uid, actors] of perUser) {
      const outLine = JSON.stringify({ ...frame, actors });
      let bucket = users.get(uid);
      if (!bucket) {
        bucket = { lines: [], bytes: 0, frameCount: 0 };
        users.set(uid, bucket);
      }
      bucket.lines.push(outLine);
      bucket.bytes += Buffer.byteLength(outLine, 'utf8') + 1; // newline
      bucket.frameCount++;
      stats.outputLines++;
    }
  }
  return { users, stats };
}

async function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

async function organizeSession(durationFolder, sessionDir, sessionId) {
  const dataFile = path.join(sessionDir, `${sessionId}.ndjson`);
  if (!fs.existsSync(dataFile)) return null;

  const text = await fsp.readFile(dataFile, 'utf8');
  const { users, stats } = splitSessionNdjson(text);

  const result = {
    durationFolder,
    sessionId,
    users: [...users.keys()],
    output: 0,
    skipped: 0,
    ready: 0,
    errors: [],
    stats
  };

  if (!users.size) {
    log(`  [skip] ${durationFolder}/${sessionId}: 没有带 userId 的 actor`);
    return result;
  }

  for (const [uid, bucket] of users) {
    if (!safeId(uid)) {
      result.errors.push(`非法 userId: ${uid}`);
      continue;
    }
    const userDir = path.join(ROOT, durationFolder, uid);
    const outNdjson = path.join(userDir, `${sessionId}.ndjson`);

    if (!APPLY) {
      log(`  [dry-run] ${durationFolder}/${sessionId} -> ${path.relative(ROOT, outNdjson)} ` +
          `(${bucket.frameCount} 帧, ${(bucket.bytes / 1024 / 1024).toFixed(2)} MB)`);
      result.output++;
      result.ready++;
      continue;
    }

    if (fs.existsSync(outNdjson) && !FORCE) {
      log(`  [skip] 已存在: ${path.relative(ROOT, outNdjson)} (用 --force 覆盖)`);
      result.skipped++;
      result.ready++;
      continue;
    }

    try {
      await fsp.mkdir(userDir, { recursive: true });

      // 只写多目数据本体；不带 .json / .summary.json
      await atomicWrite(outNdjson, bucket.lines.join('\n'));

      log(`  [ok] ${durationFolder}/${sessionId}/${uid}: ${bucket.frameCount} 帧, ` +
          `${(bucket.bytes / 1024 / 1024).toFixed(2)} MB`);
      if (VERBOSE) {
        log(`       ${path.relative(ROOT, outNdjson)}`);
      }
      result.output++;
      result.ready++;
    } catch (e) {
      result.errors.push(`${uid}: ${e.message}`);
      console.error(`  [error] ${durationFolder}/${sessionId}/${uid}:`, e.message);
    }
  }

  if (APPLY && MOVE_OLD && !result.errors.length &&
      result.users.length > 0 && result.ready === result.users.length) {
    const legacyDir = path.join(ROOT, '_legacy', durationFolder);
    const legacyTarget = path.join(legacyDir, sessionId);
    try {
      await fsp.mkdir(legacyDir, { recursive: true });
      if (fs.existsSync(legacyTarget)) {
        log(`  [skip-move] ${path.relative(ROOT, legacyTarget)} 已存在`);
      } else {
        await fsp.rename(sessionDir, legacyTarget);
        log(`  [moved] ${path.relative(ROOT, sessionDir)} -> ${path.relative(ROOT, legacyTarget)}`);
      }
    } catch (e) {
      result.errors.push(`move-old: ${e.message}`);
      console.error('  [error] 移动旧目录失败:', e.message);
    }
  }

  return result;
}

async function main() {
  log('========================================');
  log('多目历史数据整理');
  log(`  根目录: ${ROOT}`);
  log(`  模式:   ${APPLY ? (FORCE ? 'APPLY (force)' : 'APPLY') : 'DRY-RUN (只预览)'}`);
  log(`  旧目录: ${MOVE_OLD ? '处理成功后移动到 _legacy/' : '保留'}`);
  log('========================================');

  if (!fs.existsSync(ROOT)) {
    console.error(`[fatal] 根目录不存在: ${ROOT}`);
    process.exit(1);
  }

  const durationEntries = (await fsp.readdir(ROOT, { withFileTypes: true }))
    .filter(isDir)
    .filter(ent => !ent.name.startsWith('_'));

  let sessions = 0, outputs = 0, skipped = 0, errors = 0;

  for (const durationEnt of durationEntries) {
    const durationFolder = durationEnt.name;
    const durationDir = path.join(ROOT, durationFolder);
    const entries = (await fsp.readdir(durationDir, { withFileTypes: true }))
      .filter(isDir)
      .filter(ent => !ent.name.startsWith('_'));

    for (const sessionEnt of entries) {
      const sessionId = sessionEnt.name;
      if (!safeId(sessionId)) {
        log(`  [skip] 非法 session 目录名: ${durationFolder}/${sessionId}`);
        continue;
      }
      const sessionDir = path.join(durationDir, sessionId);
      const result = await organizeSession(durationFolder, sessionDir, sessionId);
      if (result) {
        sessions++;
        outputs += result.output;
        skipped += result.skipped;
        errors += result.errors.length;
      }
    }
  }

  log('========================================');
  log(`完成: sessions=${sessions} outputs=${outputs} skipped=${skipped} errors=${errors}`);
  if (!APPLY) log('当前是 dry-run，没有写入任何文件；确认后加 --apply。');
  log('========================================');
  if (errors) process.exitCode = 1;
}

main().catch(e => {
  console.error('[fatal]', e);
  process.exit(1);
});
