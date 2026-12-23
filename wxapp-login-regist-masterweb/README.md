# 手机版网页说明

这个目录是基于 `Vue 3 + Vite` 新建的手机网页版本，用来对齐原微信小程序的页面和功能。

## 已迁移页面

- `login`
- `facelogin`
- `main`
- `rank`
- `regist`
- `findpassword`
- `editinfo`
- `history`
- `facecapture`

## 技术说明

- 前端：`Vue 3 + Vue Router + Vite`
- 路由模式：`hash`
- 本地存储 key 与小程序保持一致：
  - `token`
  - `userInfo`
  - `faceFeature`
  - `registFaceCaptured`
  - `registFaceFeature`
  - `exerciseRecords`

## 接口代理

开发时默认走 Vite 代理：

- `/proxy-api` -> `http://111.231.101.232:8080`
- `/proxy-face` -> `http://111.231.101.232:9000`

如需改成其他后端地址，可通过环境变量覆盖：

- `VITE_API_BASE_URL`
- `VITE_FACE_BASE_URL`

## 本地启动

先安装依赖：

```bash
npm install
```

启动开发服务器：

```bash
npm run dev
```

默认配置为局域网可访问：

```bash
vite --host 0.0.0.0
```

启动后，用同一局域网手机访问电脑 IP 加端口，例如：

```text
http://192.168.1.10:5173/#/login
```

## 人脸功能说明

由于当前方案不依赖 HTTPS 证书，网页端没有使用浏览器实时摄像头预览，而是改成：

1. 点击上传图片
2. 手机选择“拍照”或“相册”
3. 前端读取图片为 base64
4. 调用人脸特征提取接口

这能保留原有的人脸登录、人脸录入、找回密码流程，同时避免额外处理 HTTPS 和证书问题。

## 局域网部署建议

测试阶段可直接使用：

- `npm run dev` 启动 Vite
- 确保电脑和手机在同一局域网
- 放行本机开发端口

如果后续需要更稳定的测试环境，可以执行：

```bash
npm run build
```

然后把 `dist/` 放到内网 nginx，并继续把接口代理到原后端服务。
