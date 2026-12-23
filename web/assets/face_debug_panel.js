(function () {
  const panel = document.getElementById('faceDebugPanel');
  const toggle = document.getElementById('faceDebugToggle');
  const views = {
    left: {
      img: document.getElementById('faceDebugImageLeft'),
      text: document.getElementById('faceDebugTextLeft'),
      meta: document.getElementById('faceDebugMetaLeft')
    },
    right: {
      img: document.getElementById('faceDebugImageRight'),
      text: document.getElementById('faceDebugTextRight'),
      meta: document.getElementById('faceDebugMetaRight')
    }
  };

  let visible = false;

  function sourceText(source) {
    if (source === 'face') return 'MediaPipe Face Detector分割成功';
    if (source === 'pose') return 'MediaPipe Face Detector分割失败，已换用Pose';
    if (source === 'roi') return 'MediaPipe Face Detector分割失败，已换用ROI';
    return '';
  }

  function stageText(stage) {
    if (stage === 'detect') return '本地检测';
    if (stage === 'extract') return '人脸提取';
    if (stage === 'login' || stage === 'matching') return '账号匹配';
    return stage || '';
  }

  function similarityValue(similarity) {
    return typeof similarity === 'number' && Number.isFinite(similarity)
      ? similarity.toFixed(4)
      : null;
  }

  function statusText(status, similarity, source, detail) {
    const value = similarityValue(similarity);
    const prefix = sourceText(source);
    const stage = detail && detail.stage;
    const httpStatus = detail && detail.httpStatus;
    const threshold = detail && typeof detail.threshold === 'number'
      ? detail.threshold.toFixed(2)
      : '0.40';
    const extractLabel = stage === 'extract' ? '人脸提取请求' : '人脸登录请求';

    let result;
    if (status === 'recognizing') {
      result = '正在人脸识别，请保持举手';
    } else if (status === 'detecting') {
      result = '正在检测人脸，请保持举手';
    } else if (status === 'extracting') {
      result = '正在提取人脸特征，请保持举手';
    } else if (status === 'matching') {
      result = '已检测到人脸，正在匹配账号…';
    } else if (status === 'no_face') {
      result = '未检测到有效人脸，请调整位置后重试';
    } else if (status === 'local_error') {
      result = '本地人脸检测/裁剪失败，未发送识别请求，请调整位置后重试';
    } else if (status === 'match_failed' || status === 'failed') {
      result = value === null
        ? '已识别到人脸，但未匹配到账号'
        : `已识别到人脸，但未匹配到账号（最高余弦 ${value}，阈值 ${threshold}）`;
    } else if (status === 'network_error') {
      result = `网络异常：${extractLabel}发送失败，本次请求已丢弃，请检查网络后重新举手`;
    } else if (status === 'timeout_extract') {
      result = '人脸提取请求已发出，但服务器未返回结果（超时），本次请求已丢弃，请重新举手';
    } else if (status === 'timeout_login') {
      result = '人脸登录请求已发出，但服务器未返回结果（超时），本次请求已丢弃，请重新举手';
    } else if (status === 'server_error') {
      if (httpStatus === 503 || Number(detail && detail.code) === 5003) {
        result = '人脸服务繁忙（HTTP 503），请放下手后重新举手';
      } else {
        result = httpStatus
          ? `服务器返回异常（HTTP ${httpStatus}），请放下手后重新举手`
          : '服务器返回异常，请放下手后重新举手';
      }
    } else if (status === 'bad_response') {
      result = '服务器返回结果格式异常，请放下手后重新举手';
    } else if (status === 'no_registered') {
      result = '服务器暂无可用人脸数据，请联系管理员';
    } else if (status === 'error') {
      result = '识别接口异常，请放下手后重新举手';
    } else if (status === 'success') {
      result = value === null ? '识别成功' : `识别成功，余弦相似度为 ${value}`;
    } else {
      result = '请举手开始人脸识别';
    }

    if (
      detail && detail.retryBlocked &&
      (status === 'no_face' || status === 'local_error' || status === 'match_failed' || status === 'failed')
    ) {
      result += '（已达重试上限，请放下手重新举手）';
    }

    return prefix ? `${prefix}\n${result}` : result;
  }

  function buildMeta(detail) {
    const parts = [];
    if (detail.requestId) parts.push(`请求 #${detail.requestId}`);
    if (detail.stage) parts.push(`阶段：${stageText(detail.stage)}`);
    if (detail.httpStatus) parts.push(`HTTP ${detail.httpStatus}`);
    if (detail.code !== null && detail.code !== undefined && Number.isFinite(Number(detail.code))) {
      parts.push(`code=${detail.code}`);
    }
    if (detail.errorName) parts.push(detail.errorName);
    if (detail.errorMessage) parts.push(detail.errorMessage);
    else if (detail.message) parts.push(detail.message);
    if (detail.elapsedMs !== null && detail.elapsedMs !== undefined) {
      parts.push(`${Math.round(detail.elapsedMs)}ms`);
    }
    if (detail.timeoutMs && /^timeout_/.test(detail.status || '')) {
      parts.push(`超时 ${detail.timeoutMs}ms`);
    }
    return parts.join(' · ');
  }

  function render(side, detail) {
    const view = views[side];
    if (!view) return;

    if (detail.image && view.img) {
      view.img.src = detail.image;
    }

    view.text.textContent = statusText(
      detail.status,
      detail.similarity,
      detail.source,
      detail
    );
    view.text.className = 'face-debug-text';

    if (detail.status === 'recognizing' || detail.status === 'detecting' ||
        detail.status === 'extracting' || detail.status === 'matching') {
      view.text.classList.add('recognizing');
    } else if (detail.status === 'failed' || detail.status === 'match_failed') {
      view.text.classList.add('match-failed');
    } else if (detail.status === 'no_face' || detail.status === 'local_error') {
      view.text.classList.add('no-face');
    } else if (detail.status === 'network_error' || detail.status === 'timeout_extract' ||
               detail.status === 'timeout_login' || detail.status === 'server_error' ||
               detail.status === 'bad_response' || detail.status === 'error' ||
               detail.status === 'no_registered') {
      view.text.classList.add('failed');
    } else if (detail.status === 'success') {
      view.text.classList.add('success');
    }

    if (view.meta) {
      view.meta.textContent = buildMeta(detail);
    }
  }

  window.addEventListener('face-debug', event => {
    const detail = event && event.detail ? event.detail : {};
    if (detail.side === 'left' || detail.side === 'right') {
      render(detail.side, detail);
    }
  });

  if (!toggle || !panel) return;

  toggle.addEventListener('click', () => {
    visible = !visible;
    panel.style.display = visible ? 'block' : 'none';
    toggle.classList.toggle('active', visible);
    toggle.setAttribute('aria-pressed', String(visible));
  });

  toggle.setAttribute('aria-pressed', 'false');
})();
