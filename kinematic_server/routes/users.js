const express = require("express");
const User = require("../models/users/users");
const authenticateToken = require("../utils/authenticateToken"); // JWT 认证中间件
const bcrypt = require("bcrypt");
const { compareFaceFeatures, SIMILARITY_THRESHOLD } = require('../utils/faceUtils');
const router = express.Router();

// 获取用户信息的响应格式
const getUserInfoResponse = (user) => ({
  userId: user._id,
  username: user.username,
  realname: user.realname,
  phoneNumber: user.phoneNumber,
  gender: user.gender,
  faceFeature: user.faceFeature,
  avatar: user.avatar,
  isGuest: user.isGuest
});

// 字段验证函数
const validateField = (field, value, options) => {
  if (value === undefined) return true; // 如果未传入字段，跳过验证

  if (options?.type === "array" && !Array.isArray(value)) {
    throw new Error(`${field} 数据不合法`);
  }

  if (options?.enum && !options.enum.includes(value)) {
    throw new Error(`${field} 不合法`);
  }

  if (options?.requiredFields && typeof value === "object") {
    for (const key of options.requiredFields) {
      if (value[key] === undefined) {
        throw new Error(`${field} 数据不完整`);
      }
    }
  }

  return true;
};

// 获取用户基本信息接口（排除人脸特征和密码）
router.get("/info", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId; // 从 JWT Token 中获取用户 ID

    // 查找用户，排除密码、人脸特征等敏感字段
    const user = await User.findById(userId)
      .select('-password -faceFeature -__v -createdAt -updatedAt');

    if (!user) {
      return res.status(404).json({ code: 404, message: "用户不存在" });
    }

    // 返回格式化后的用户信息（排除人脸特征）
    const userInfo = {
      userId: user._id,
      username: user.username,
      realname: user.realname,
      phoneNumber: user.phoneNumber,
      gender: user.gender,
      avatar: user.avatar,
      isGuest: user.isGuest
    };

    res.status(200).json({
      code: 200,
      message: "获取用户信息成功",
      data: userInfo
    });
  } catch (error) {
    console.error("获取用户信息失败:", error);
    res.status(500).json({ 
      code: 500, 
      message: "获取用户信息失败，请稍后重试"
    });
  }
});

// 修改用户信息接口（支持部分更新，移除人脸识别验证）
router.put("/update", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId; // 从 JWT Token 中获取用户 ID
    const { username, realname, gender, phoneNumber, avatar } = req.body;

    // 查找用户
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ code: 404, message: "用户不存在" });
    }

    // 部分更新逻辑
    if (username !== undefined) {
      // 检查用户名是否已存在（排除当前用户）
      const existingUser = await User.findOne({ 
        username, 
        _id: { $ne: userId } 
      });
      if (existingUser) {
        return res.status(400).json({ code: 400, message: "用户名已存在" });
      }
      user.username = username;
    }

    if (realname !== undefined) user.realname = realname;
    if (phoneNumber !== undefined) user.phoneNumber = phoneNumber;

    // 字段验证
    try {
      validateField("gender", gender, { enum: ["male", "female", "other"] });
    } catch (error) {
      return res.status(400).json({ code: 400, message: error.message });
    }

    if (gender !== undefined) user.gender = gender;
    if (avatar !== undefined) user.avatar = avatar;

    // 保存更新后的用户信息
    await user.save();

    // 返回响应
    res.status(200).json({
      code: 200,
      message: "用户信息更新成功",
      data: getUserInfoResponse(user),
    });
  } catch (error) {
    console.error("修改用户信息失败:", error);
    res.status(500).json({ code: 500, message: "修改用户信息失败，请稍后重试" });
  }
});

// 修改用户密码接口（基于人脸识别验证）
router.put("/update-password", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId; // 从 JWT Token 中获取用户 ID
    const { faceFeature, newPassword } = req.body;

    // 检查是否提供了人脸特征和新密码
    if (!faceFeature || !Array.isArray(faceFeature) || faceFeature.length === 0) {
      return res.status(400).json({ code: 400, message: "必须提供有效的人脸特征进行验证" });
    }

    if (!newPassword) {
      return res.status(400).json({ code: 400, message: "新密码不能为空" });
    }

    // 查找用户
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ code: 404, message: "用户不存在" });
    }

    // 验证人脸特征
    if (!user.faceFeature || user.faceFeature.length === 0) {
      return res.status(400).json({ code: 400, message: "用户未设置人脸特征，无法验证" });
    }

    const similarity = compareFaceFeatures(faceFeature, user.faceFeature);
    if (similarity < SIMILARITY_THRESHOLD) {
      return res.status(400).json({ code: 400, message: "人脸验证失败" });
    }
    // 如果用户之前没有密码（游客升级），直接允许设置新密码
    if (!user.password) {
      user.password = newPassword
      await user.save()

      return res.status(200).json({
        code: 200,
        message: "密码设置成功",
      })
    }
    // 检查新密码是否与旧密码相同
    const isSamePassword = await bcrypt.compare(newPassword, user.password);
    if (isSamePassword) {
      return res.status(400).json({ code: 400, message: "新密码不能与旧密码相同" });
    }

    // 直接赋值新密码，pre("save") 钩子会自动加密
    user.password = newPassword;
    await user.save();

    // 返回响应
    res.status(200).json({
      code: 200,
      message: "密码修改成功",
    });
  } catch (error) {
    console.error("修改密码失败:", error);
    res.status(500).json({ code: 500, message: "修改密码失败，请稍后重试" });
  }
});

// 添加设置/更新人脸特征接口
router.put("/update-face", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { faceFeature } = req.body;

    // 检查是否提供了人脸特征
    if (!faceFeature || !Array.isArray(faceFeature) || faceFeature.length === 0) {
      return res.status(400).json({ code: 400, message: "必须提供有效的人脸特征" });
    }

    // 查找用户
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ code: 404, message: "用户不存在" });
    }

    // 更新人脸特征
    user.faceFeature = faceFeature;
    await user.save();

    // 返回响应
    res.status(200).json({
      code: 200,
      message: "人脸特征更新成功",
      data: {
        userId: user._id,
        hasFaceFeature: user.faceFeature && user.faceFeature.length > 0
      },
    });
  } catch (error) {
    console.error("更新人脸特征失败:", error);
    res.status(500).json({ code: 500, message: "更新人脸特征失败，请稍后重试" });
  }
});

// 获取用户信息接口（包含学号）
router.get("/info2", authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;

    const user = await User.findById(userId)
      .select('-password -faceFeature -__v -createdAt -updatedAt');

    if (!user) {
      return res.status(404).json({ code: 404, message: "用户不存在" });
    }

    const userInfo = {
      userId: user._id,
      username: user.username,
      realname: user.realname,
      phoneNumber: user.phoneNumber,
      gender: user.gender,
      avatar: user.avatar,
      isGuest: user.isGuest,
      studentId: user.studentId,
    };

    res.status(200).json({
      code: 200,
      message: "获取用户信息成功",
      data: userInfo
    });
  } catch (error) {
    console.error("获取用户信息失败:", error);
    res.status(500).json({
      code: 500,
      message: "获取用户信息失败，请稍后重试"
    });
  }
});

module.exports = router;