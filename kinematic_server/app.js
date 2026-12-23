var createError = require('http-errors');
var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
const cors = require('cors');
const crypto = require('crypto');

var app = express();
const mongoose = require('mongoose');

const bodyParser = require("body-parser");
require('dotenv').config(); // 加载 .env 文件中的环境变量

function getClientIp(req) {
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || '-';
}

function cstTimestamp(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 23)
    .replace('T', ' ') + ' +0800';
}

logger.token('cst-time', () => cstTimestamp());
logger.token('client-ip', req => getClientIp(req));
logger.token('request-id', req => req.requestId || '-');

// 使用 body-parser 中间件  设置 body-parser 限制大小
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ limit: '10mb', extended: true }));
app.use(cors());
app.use((req, res, next) => {
  const incoming = req.headers && req.headers['x-request-id'];
  req.requestId = typeof incoming === 'string' && incoming.trim()
    ? incoming.trim().slice(0, 80)
    : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});

const Users = require('./models/users/users')
const Games = require('./models/games/games')

// view engine setup
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'jade');

app.use(logger(
  ':cst-time [HTTP] :request-id :client-ip ":method :url HTTP/:http-version" :status :res[content-length] - :response-time ms',
  { stream: process.stdout }
));
app.use(cookieParser());
app.use('/uploads', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));

app.use('/test', require('./routes/test'));

app.use('/common', require('./routes/common'))
app.use("/auth", require("./routes/auth/auth"));
app.use('/users', require('./routes/users'));
app.use("/api", require("./routes/api/faceLog"));
app.use("/api", require("./routes/api/api"));
app.use("/api", require("./routes/api/recognition"));
app.use('/api', require('./routes/api/record'));
app.use('/api', require('./routes/api/board'));
app.use('/api/mocap', require('./routes/api/mocap'));
app.use('/admin', require('./routes/admin'));


// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler（必须在 listen 之前挂载；API 路由返回 JSON 避免前端收到 HTML）
app.use(function(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  const isApiRequest =
    /^\/(auth|api|users)(\/|$)/.test(req.originalUrl || '') ||
    (req.headers && typeof req.headers.accept === 'string' && req.headers.accept.includes('application/json'));

  if (isApiRequest) {
    return res.status(status).json({
      code: status,
      message: err.message || '服务器异常',
      requestId: req.requestId || null
    });
  }

  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(status);
  res.render('error');
});

//mongo connect（增加连接与读写超时，避免数据库抖动导致请求长时间挂起）
mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 10000
})
  .then(() => {
    console.log('数据库连接成功');
  })
  .catch((err) => {
    console.error('数据库连接失败：', err);
  });

const port = process.env.PORT || 8080;
// 启动服务器，监听所有网络接口，并设置请求超时防止慢连接占住连接
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`服务端正在端口${port}运行`);
});
server.headersTimeout = 10000;
server.requestTimeout = 30000;
server.keepAliveTimeout = 5000;

  //初始化表测试  
async function initUsers() {
  const isExist = await Users.countDocuments();
  if (isExist == 0) {
    const users = new Users({
      
    });
    await users.save();
    console.log('用户表创建成功')
  }
}

// initUsers();

module.exports = app;
