const mongoose = require("mongoose");
const bcrypt = require("bcrypt");

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: function() {
      return !this.isGuest; // 游客账号不需要用户名
    },
    unique: true,
    sparse: true, // 允许为null，但如果有值则必须唯一
    trim: true,
    minlength: 1,
    maxlength: 20,
  },
  studentId: {
    type: String,
    unique: true,
    sparse: true,
    default: null,
    trim: true,
  },
  realname: {
    type: String,
    trim: true,
    minlength: 1,
    maxlength: 20,
  },
  password: {
    type: String,
    required: function() {
      return !this.isGuest; // 游客账号不需要密码
    },
  },
  phoneNumber: {
    type: String,
    maxlength: 11,
    minlength: 11,
  },
  gender: {
    type: String,
    enum: ["male", "female", "other"],
    default: "other",
  },
  faceFeature: {
    type: [Number],
    default: [],
  },
  faceImage: {
    type: String,
    default: null,
  },
  avatar: {
    type: String,
    default: "/avatar/default-avatar.png",
  },
  isGuest: {
    type: Boolean,
    default: false,
  },
  linkedTo: {
    type: mongoose.Types.ObjectId,
    ref: "User",
    default: null,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

//密码钩子
userSchema.pre("save", async function (next) {
  try {
    // 更新 updatedAt
    this.updatedAt = new Date();

    // 如果 password 没有被修改或为空，跳过
    if (!this.isModified("password") || !this.password) return next();

    // 防止重复哈希（若传入已是 bcrypt 哈希）
    if (typeof this.password === 'string' && this.password.startsWith('$2') && this.password.length >= 60) {
      return next();
    }

    this.password = await bcrypt.hash(this.password, 10);
    next();
  } catch (err) {
    next(err);
  }
});

module.exports = mongoose.model("User", userSchema);