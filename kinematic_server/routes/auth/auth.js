const express = require("express");
const bcrypt = require("bcrypt");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const crypto = require("crypto");
const User = require("../../models/users/users");
const generateToken = require("../../utils/generateToken");
const router = express.Router();
const { compareFaceFeatures, SIMILARITY_THRESHOLD } = require('../../utils/faceUtils');

function cstTimestamp(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 23)
    .replace('T', ' ') + ' +0800';
}

function getClientIp(req) {
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || '-';
}

function logFaceLogin(req, payload = {}) {
  const rawClientId = req.body && req.body.requestId;
  const clientRequestId = rawClientId === null || rawClientId === undefined
    ? null
    : String(rawClientId).slice(0, 80);
  const record = {
    ts: cstTimestamp(),
    event: 'face_login',
    requestId: req.requestId || null,
    clientRequestId,
    ip: getClientIp(req),
    ...payload
  };
  console.log('[FACE_LOGIN] ' + JSON.stringify(record));
}

function saveFaceImage(base64Image) {
  const matches = base64Image.match(/^data:image\/(\w+);base64,(.+)$/);
  const ext = matches ? matches[1] : 'jpg';
  const data = matches ? matches[2] : base64Image;
  const buffer = Buffer.from(data, 'base64');
  const fileName = `face_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
  const uploadDir = path.join(__dirname, '../../public/uploads/faces');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  fs.writeFileSync(path.join(uploadDir, fileName), buffer);
  return `/uploads/faces/${fileName}`;
}

const faceUploadDir = path.join(__dirname, '../../public/uploads/faces');
if (!fs.existsSync(faceUploadDir)) {
  fs.mkdirSync(faceUploadDir, { recursive: true });
}

const FACE_EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const faceStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, faceUploadDir),
  filename: (req, file, cb) => {
    const ext = FACE_EXT_BY_MIME[file.mimetype] || '.jpg';
    cb(null, `face_${Date.now()}_${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});

const faceUpload = multer({
  storage: faceStorage,
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = !!FACE_EXT_BY_MIME[file.mimetype];
    cb(ok ? null : new Error('只允许 jpg/png/webp 图片'), ok);
  },
});

function isRealImageFile(filePath, mimetype) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    fd = null;
    if (n < 12) return false;
    if (mimetype === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (mimetype === 'image/png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (mimetype === 'image/webp') return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    return false;
  } catch (e) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (err) {}
    }
    return false;
  }
}

function normalizeFaceImagePath(p) {
  if (typeof p !== 'string') return null;
  if (!/^\/uploads\/faces\/face_\d+_[a-f0-9]{4,32}\.(jpg|jpeg|png|webp)$/i.test(p)) return null;
  const root = path.resolve(path.join(__dirname, '../../public/uploads/faces'));
  const abs = path.resolve(path.join(__dirname, '../../public', p.replace(/^\//, '')));
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(abs).isFile()) return null;
  } catch (e) {
    return null;
  }
  return p;
}

router.post('/upload-face', (req, res) => {
  faceUpload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ code: 400, message: err.message || '上传失败' });
    }
    if (!req.file) {
      return res.status(400).json({ code: 400, message: '没有文件上传' });
    }
    if (!isRealImageFile(req.file.path, req.file.mimetype)) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(400).json({ code: 400, message: '文件不是有效图片' });
    }
    return res.status(200).json({
      code: 200,
      message: '上传成功',
      path: `/uploads/faces/${req.file.filename}`,
    });
  });
});

// 注册接口（移动端专用，必须通过人脸识别）
router.post('/register', async (req, res) => {
  try {
    const { faceFeature, faceImage, faceImagePath, username, realname, password, phoneNumber, gender, avatar } = req.body;

    if (!faceFeature || !Array.isArray(faceFeature) || faceFeature.length === 0) {
      return res.status(400).json({ code: 400, message: "必须提供有效的人脸特征" });
    }

    if (username) {
      const existingUser = await User.findOne({ username, isGuest: false });
      if (existingUser) {
        return res.status(400).json({ code: 400, message: '用户名已存在' });
      }
    }

    if (!password) {
      return res.status(400).json({ code: 400, message: '密码不能为空' });
    }

    const users = await User.find({
      faceFeature: { $exists: true, $ne: [], $not: { $size: 0 } }
    }).select('_id faceFeature isGuest').lean();

    let bestMatchCandidate = null;
    let highestSimilarity = 0;

    for (const candidate of users) {
      try {
        const similarity = compareFaceFeatures(faceFeature, candidate.faceFeature);
        if (similarity > highestSimilarity) {
          highestSimilarity = similarity;
          bestMatchCandidate = candidate;
        }
      } catch (error) {
        console.error(`用户 ${candidate._id} 特征比对失败:`, error);
        continue;
      }
    }

    let user;
    const matched = bestMatchCandidate && highestSimilarity >= SIMILARITY_THRESHOLD;

    if (matched) {
      if (!bestMatchCandidate.isGuest) {
        return res.status(400).json({ code: 400, message: "该人脸已被其他正式账号注册" });
      }

      const bestMatchUser = await User.findById(bestMatchCandidate._id);
      if (!bestMatchUser) {
        return res.status(400).json({ code: 400, message: '游客账号不存在，请重试' });
      }

      if (username) {
        const existingUser = await User.findOne({ username, isGuest: false });
        if (existingUser) {
          return res.status(400).json({ code: 400, message: '用户名已存在' });
        }
      }

      bestMatchUser.username = username || bestMatchUser.username;
      bestMatchUser.password = password || bestMatchUser.password;
      bestMatchUser.realname = realname || bestMatchUser.realname;
      bestMatchUser.phoneNumber = phoneNumber || bestMatchUser.phoneNumber;
      bestMatchUser.gender = gender || bestMatchUser.gender || 'other';
      bestMatchUser.avatar = avatar || bestMatchUser.avatar || '/avatar/default-avatar.png';
      if (!bestMatchUser.faceImage) {
        const normalizedPath = normalizeFaceImagePath(faceImagePath);
        if (normalizedPath || faceImage) {
          bestMatchUser.faceImage = normalizedPath || saveFaceImage(faceImage);
        }
      }
      bestMatchUser.isGuest = false;
      bestMatchUser.updatedAt = new Date();

      try {
        await bestMatchUser.save();
        user = bestMatchUser;
      } catch (err) {
        if (err && err.code === 11000) {
          return res.status(400).json({ code: 400, message: '用户名已存在或重复提交，请重试' });
        }
        throw err;
      }
    } else {
      user = new User({
        username,
        realname,
        password,
        phoneNumber,
        gender: gender || 'other',
        faceFeature,
        faceImage: normalizeFaceImagePath(faceImagePath) || (faceImage ? saveFaceImage(faceImage) : null),
        avatar: avatar || '/avatar/default-avatar.png',
        isGuest: false
      });

      try {
        await user.save();
      } catch (err) {
        if (err && err.code === 11000) {
          return res.status(400).json({ code: 400, message: '用户名已存在或重复提交，请重试' });
        }
        throw err;
      }
    }

    const token = generateToken(user._id);
    const message = matched ? "注册成功，已升级游客账号" : "注册成功";

    res.status(200).json({
      code: 200,
      message,
      data: {
        token,
        userInfo: {
          userId: user._id,
          username: user.username,
          realname: user.realname,
          phoneNumber: user.phoneNumber,
          gender: user.gender,
          avatar: user.avatar,
          isGuest: false
        }
      }
    });
  } catch (error) {
    console.error('注册失败:', error);
    res.status(500).json({ code: 500, message: '注册失败，请稍后重试' });
  }
});

// 注册接口2（需要学号）
router.post('/register2', async (req, res) => {
  try {
    const { faceFeature, faceImage, faceImagePath, studentId, username, realname, password, phoneNumber, gender, avatar } = req.body;

    if (!faceFeature || !Array.isArray(faceFeature) || faceFeature.length === 0) {
      return res.status(400).json({ code: 400, message: "必须提供有效的人脸特征" });
    }

    if (!studentId) {
      return res.status(400).json({ code: 400, message: "学号不能为空" });
    }

    const existingStudent = await User.findOne({ studentId });
    if (existingStudent) {
      return res.status(400).json({ code: 400, message: "学号已被注册" });
    }

    if (username) {
      const existingUser = await User.findOne({ username, isGuest: false });
      if (existingUser) {
        return res.status(400).json({ code: 400, message: '用户名已存在' });
      }
    }

    if (!password) {
      return res.status(400).json({ code: 400, message: '密码不能为空' });
    }

    const users = await User.find({
      faceFeature: { $exists: true, $ne: [], $not: { $size: 0 } }
    }).select('_id faceFeature isGuest').lean();

    let bestMatchCandidate = null;
    let highestSimilarity = 0;

    for (const candidate of users) {
      try {
        const similarity = compareFaceFeatures(faceFeature, candidate.faceFeature);
        if (similarity > highestSimilarity) {
          highestSimilarity = similarity;
          bestMatchCandidate = candidate;
        }
      } catch (error) {
        console.error(`用户 ${candidate._id} 特征比对失败:`, error);
        continue;
      }
    }

    let user;
    const matched = bestMatchCandidate && highestSimilarity >= SIMILARITY_THRESHOLD;

    if (matched) {
      if (!bestMatchCandidate.isGuest) {
        return res.status(400).json({ code: 400, message: "该人脸已被其他正式账号注册" });
      }

      const bestMatchUser = await User.findById(bestMatchCandidate._id);
      if (!bestMatchUser) {
        return res.status(400).json({ code: 400, message: '游客账号不存在，请重试' });
      }

      if (username) {
        const existingUser = await User.findOne({ username, isGuest: false });
        if (existingUser) {
          return res.status(400).json({ code: 400, message: '用户名已存在' });
        }
      }

      bestMatchUser.studentId = studentId;
      if (!bestMatchUser.faceImage) {
        const normalizedPath = normalizeFaceImagePath(faceImagePath);
        if (normalizedPath || faceImage) {
          bestMatchUser.faceImage = normalizedPath || saveFaceImage(faceImage);
        }
      }
      bestMatchUser.username = username || bestMatchUser.username;
      bestMatchUser.password = password || bestMatchUser.password;
      bestMatchUser.realname = realname || bestMatchUser.realname;
      bestMatchUser.phoneNumber = phoneNumber || bestMatchUser.phoneNumber;
      bestMatchUser.gender = gender || bestMatchUser.gender || 'other';
      bestMatchUser.avatar = avatar || bestMatchUser.avatar || '/avatar/default-avatar.png';
      bestMatchUser.isGuest = false;
      bestMatchUser.updatedAt = new Date();

      try {
        await bestMatchUser.save();
        user = bestMatchUser;
      } catch (err) {
        if (err && err.code === 11000) {
          return res.status(400).json({ code: 400, message: '用户名或学号已存在，请重试' });
        }
        throw err;
      }
    } else {
      user = new User({
        studentId,
        username,
        realname,
        password,
        phoneNumber,
        gender: gender || 'other',
        faceFeature,
        faceImage: normalizeFaceImagePath(faceImagePath) || (faceImage ? saveFaceImage(faceImage) : null),
        avatar: avatar || '/avatar/default-avatar.png',
        isGuest: false
      });

      try {
        await user.save();
      } catch (err) {
        if (err && err.code === 11000) {
          return res.status(400).json({ code: 400, message: '用户名或学号已存在，请重试' });
        }
        throw err;
      }
    }

    const token = generateToken(user._id);
    const message = matched ? "注册成功，已升级游客账号" : "注册成功";

    res.status(200).json({
      code: 200,
      message,
      data: {
        token,
        userInfo: {
          userId: user._id,
          studentId: user.studentId,
          username: user.username,
          realname: user.realname,
          phoneNumber: user.phoneNumber,
          gender: user.gender,
          avatar: user.avatar,
          isGuest: false
        }
      }
    });
  } catch (error) {
    console.error('注册失败:', error);
    res.status(500).json({ code: 500, message: '注册失败，请稍后重试' });
  }
});

// 方式一：通过用户名和密码登录
router.post("/login/password", async (req, res) => {
  try {
    const { username, password } = req.body;

    const user = await User.findOne({ username });
    if (!user) {
      return res.status(400).json({ code: 400, message: "用户名或密码错误" });
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return res.status(400).json({ code: 400, message: "用户名或密码错误" });
    }

    const token = generateToken(user._id);
    res.status(200).json({
      code: 200,
      message: "登录成功",
      data: {
        userId: user._id,
        username: user.username,
        realname: user.realname,
        phoneNumber: user.phoneNumber,
        gender: user.gender,
        avatar: user.avatar,
        token,
      },
    });
  } catch (error) {
    console.error("登录失败:", error);
    res.status(500).json({ code: 500, message: "登录失败，请稍后重试" });
  }
});
  
// 通过人脸特征登录（大屏端专用）
router.post("/login/face/clientside", async (req, res) => {
  try {
    const { faceFeature, faceImage } = req.body;

    if (!faceFeature || !Array.isArray(faceFeature)) {
      return res.status(400).json({ code: 400, message: "人脸特征数据格式错误" });
    }

    const users = await User.find({
      faceFeature: { $exists: true, $ne: [], $not: { $size: 0 } }
    }).select('_id username realname phoneNumber gender avatar isGuest linkedTo faceImage faceFeature').lean();

    let bestMatchUser = null;
    let highestSimilarity = 0;

    for (const user of users) {
      try {
        const similarity = compareFaceFeatures(faceFeature, user.faceFeature);
        if (similarity > highestSimilarity) {
          highestSimilarity = similarity;
          bestMatchUser = user;
        }
      } catch (error) {
        console.error(`用户 ${user._id} 特征比对失败:`, error);
        continue;
      }
    }

    if (bestMatchUser && highestSimilarity >= SIMILARITY_THRESHOLD) {
      if (faceImage && !bestMatchUser.faceImage) {
        const savedPath = saveFaceImage(faceImage);
        await User.updateOne({ _id: bestMatchUser._id }, { $set: { faceImage: savedPath, updatedAt: new Date() } });
        bestMatchUser.faceImage = savedPath;
      }
      let targetUser = bestMatchUser;
      if (targetUser.isGuest && targetUser.linkedTo) {
        const linkedUser = await User.findById(targetUser.linkedTo);
        if (linkedUser) {
          targetUser = linkedUser;
        }
      }
      const token = generateToken(bestMatchUser._id);
      return res.status(200).json({ 
        code: 200,
        message: "登录成功",
        data: {
          userId: bestMatchUser._id,
          username: bestMatchUser.username,
          realname: bestMatchUser.realname,
          phoneNumber: bestMatchUser.phoneNumber,
          gender: bestMatchUser.gender,
          avatar: bestMatchUser.avatar,
          isGuest: bestMatchUser.isGuest,
          token,
        },
      });
    }

    const tempUsername = `游客${Date.now().toString(36).slice(-5)}${Math.random().toString(36).substr(2, 3)}`;
    
    const newGuestUser = new User({
      username: tempUsername,
      faceFeature: faceFeature,
      faceImage: faceImage ? saveFaceImage(faceImage) : null,
      isGuest: true,
    });
    
    await newGuestUser.save();
    
    const token = generateToken(newGuestUser._id);
    
    res.status(200).json({
      code: 200,
      message: "已创建游客账号",
      data: {
        token,
        userInfo: {
          userId: newGuestUser._id,
          username: newGuestUser.username,
          isGuest: true,
        }
      }
    });
    
  } catch (error) {
    console.error("人脸登录失败:", error);
    res.status(500).json({ code: 500, message: "登录失败，请稍后重试" });
  }
});

// 通过人脸特征登录（不需要用户名）
router.post("/login/face", async (req, res) => {
  const startedAt = Date.now();
  try {
      const { faceFeature } = req.body || {};

      if (!Array.isArray(faceFeature) || faceFeature.length === 0) {
          logFaceLogin(req, {
              outcome: 'invalid_feature',
              httpStatus: 400,
              faceFeatureLength: Array.isArray(faceFeature) ? faceFeature.length : null,
              elapsedMs: Date.now() - startedAt
          });
          return res.status(400).json({ code: 400, message: "人脸特征数据格式错误" });
      }

      const users = await User.find({
          faceFeature: { $exists: true, $ne: [], $not: { $size: 0 } },
          isGuest: false
      }).select('username realname studentId phoneNumber gender avatar isGuest faceFeature').lean();

      if (users.length === 0) {
          logFaceLogin(req, {
              outcome: 'no_registered_users',
              httpStatus: 400,
              faceFeatureLength: Array.isArray(faceFeature) ? faceFeature.length : null,
              elapsedMs: Date.now() - startedAt
          });
          return res.status(400).json({ code: 400, message: "无人脸注册用户" });
      }

      let bestMatchUser = null;
      let highestSimilarity = 0;

      for (const user of users) {
          try {
              const similarity = compareFaceFeatures(faceFeature, user.faceFeature);
              if (similarity > highestSimilarity) {
                  highestSimilarity = similarity;
                  bestMatchUser = user;
              }
          } catch (error) {
              console.error(`用户 ${user._id} 特征比对失败:`, error);
              continue;
          }
      }

      if (!bestMatchUser || highestSimilarity < SIMILARITY_THRESHOLD) {
          logFaceLogin(req, {
              outcome: 'match_failed',
              httpStatus: 400,
              faceFeatureLength: Array.isArray(faceFeature) ? faceFeature.length : null,
              similarity: Number.isFinite(highestSimilarity) ? highestSimilarity : null,
              threshold: SIMILARITY_THRESHOLD,
              bestMatchUserId: bestMatchUser ? String(bestMatchUser._id) : null,
              bestMatchUsername: bestMatchUser ? bestMatchUser.username : null,
              bestMatchRealname: bestMatchUser ? bestMatchUser.realname : null,
              bestMatchStudentId: bestMatchUser ? bestMatchUser.studentId : null,
              elapsedMs: Date.now() - startedAt
          });
          return res.status(400).json({ code: 400, message: "人脸匹配失败", similarity: highestSimilarity });
      }

      const token = generateToken(bestMatchUser._id);
      logFaceLogin(req, {
          outcome: 'success',
          httpStatus: 200,
          faceFeatureLength: Array.isArray(faceFeature) ? faceFeature.length : null,
          similarity: highestSimilarity,
          threshold: SIMILARITY_THRESHOLD,
          userId: String(bestMatchUser._id),
          username: bestMatchUser.username,
          realname: bestMatchUser.realname,
          studentId: bestMatchUser.studentId,
          elapsedMs: Date.now() - startedAt
      });
      res.status(200).json({ 
        code: 200,
        message: "登录成功",
        data: {
            userId: bestMatchUser._id,
            username: bestMatchUser.username,
            realname: bestMatchUser.realname,
            phoneNumber: bestMatchUser.phoneNumber,
            gender: bestMatchUser.gender,
            avatar: bestMatchUser.avatar,
            isGuest: bestMatchUser.isGuest,
            token,
            similarity: highestSimilarity,
        }, });
  } catch (error) {
      console.error("登录失败:", error);
      logFaceLogin(req, {
          outcome: 'server_error',
          httpStatus: 500,
          errorName: error?.name || 'Error',
          errorMessage: error?.message || String(error),
          elapsedMs: Date.now() - startedAt
      });
      res.status(500).json({ code: 500, message: "登录失败，请稍后重试" });
  }
});

module.exports = router;

