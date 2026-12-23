# 跳绳大屏系统（wzb 最新版分支）

本分支 `wzb` 汇总当前最新版本的大屏端、Flutter 源码、后端、人脸服务、登录/注册网页和项目文档。

## 目录结构

| 目录 | 内容 |
|---|---|
| `lib/`、`pubspec.yaml`、`pubspec.lock` | Flutter/Dart 大屏源码，已包含 `CommandFactory.stopAllLiveCmd()` 并发修改修复 |
| `web/` | 最新版大屏端可部署网页（含 `main.dart.js`、业务 JS、模型、MediaPipe、Unity 资源） |
| `kinematic_server/` | Node/Express + MongoDB 后端源码（已含人脸请求日志、`/api/face-log`、Nginx 反代配套修改） |
| `face_service/` | InsightFace 人脸提取服务代码（`/extract`，含推理互斥锁、503 繁忙返回和日志） |
| `wxapp-login-regist-masterweb/` | 最新版登录/注册网页源码与构建产物（不含 `node_modules`） |
| `方案/` | 项目总览、代码路由、部署、目录说明、标定等文档 |

## 运行与构建

Flutter Web：

```bash
flutter pub get
flutter build web --release --no-wasm-dry-run --no-tree-shake-icons
```

后端：

```bash
cd kinematic_server
npm install
npm start
```

人脸服务（需自行安装 Python/ONNX Runtime/InsightFace 及模型）：

```bash
cd face_service
python app.py
```

登录/注册网页：

```bash
cd wxapp-login-regist-masterweb
npm install
npm run build
```

## 说明

- `.env`、`node_modules`、虚拟环境、模型/安装包压缩包、运行时上传/日志/业务数据不纳入仓库。
- 服务器部署路径、Nginx 反代 `/face-api/`、日志字段和排障流程见 `方案/项目总览与维护手册.md`、`方案/代码路由说明.md`、`方案/项目部署说明.txt`。
