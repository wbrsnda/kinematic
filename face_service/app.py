import os
import io
import json
import time
import base64
import threading
import traceback
from datetime import datetime, timezone, timedelta
from typing import Optional

from flask import Flask, request, jsonify
from flask_cors import CORS

import numpy as np
from PIL import Image
import cv2

# InsightFace
import insightface
from insightface.app import FaceAnalysis

app = Flask(__name__)
CORS(app)
app.config["MAX_CONTENT_LENGTH"] = int(os.environ.get("FACE_MAX_CONTENT_LENGTH", str(10 * 1024 * 1024)))

# ---------- Config ----------
MODEL_PACK = os.environ.get("INSIGHTFACE_MODEL_PACK", "buffalo_l")
# GPU context id (set to 0..n for CUDA devices). If you want CPU only, set to -1.
CTX_ID = int(os.environ.get("INSIGHTFACE_CTX_ID", "0"))  # -1 -> CPU; 0 -> first GPU
DET_SIZE = tuple(map(int, os.environ.get("INSIGHTFACE_DET_SIZE", "640,640").split(",")))
INFERENCE_LOCK_TIMEOUT = float(os.environ.get("FACE_LOCK_TIMEOUT", "4.0"))
INFERENCE_LOCK = threading.Lock()

# ---------------------------
# Initialize FaceAnalysis once at startup
print(f"[init] initializing FaceAnalysis with pack={MODEL_PACK} ctx_id={CTX_ID} det_size={DET_SIZE}")
app_ai = FaceAnalysis(name=MODEL_PACK, root='/app/jump/face_service', allowed_modules=["detection", "recognition"])  # keep minimal modules
app_ai.prepare(ctx_id=(CTX_ID if CTX_ID >= 0 else -1), det_size=DET_SIZE)
print("[init] FaceAnalysis ready.")

# ---------- helpers ----------
CST = timezone(timedelta(hours=8))


def cst_timestamp():
    return datetime.now(CST).isoformat(timespec="milliseconds")


def safe_log_text(value, max_len=200):
    if value is None:
        return None
    return str(value).replace("\r", " ").replace("\n", " ")[:max_len]


def get_client_ip(req):
    xff = req.headers.get("X-Forwarded-For", "")
    if xff.strip():
        return xff.split(",")[0].strip()
    return req.remote_addr or "-"


def get_request_id(req):
    raw = req.headers.get("X-Request-Id")
    try:
        data = req.get_json(silent=True)
    except Exception:
        data = None
    if isinstance(data, dict) and data.get("requestId") is not None:
        raw = data.get("requestId")
    return safe_log_text(raw, 80)


def log_extract(req, started, outcome, **fields):
    record = {
        "ts": cst_timestamp(),
        "event": "face_extract",
        "requestId": get_request_id(req),
        "clientIp": get_client_ip(req),
        "outcome": outcome,
        "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
        **fields,
    }
    print("[FACE_EXTRACT] " + json.dumps(record, ensure_ascii=False, separators=(",", ":")), flush=True)


def read_image_from_request(req) -> Optional[np.ndarray]:
    # accept multipart file
    if 'file' in req.files:
        f = req.files['file']
        with Image.open(f.stream) as img:
            return np.array(img.convert('RGB'))

    # accept json {"image": "data:image/jpeg;base64,..."}
    try:
        data = req.get_json(silent=True)
    except Exception:
        data = None
    if data and isinstance(data, dict) and 'image' in data:
        b64 = data['image']
        if ',' in b64:
            b64 = b64.split(',', 1)[1]
        try:
            raw = base64.b64decode(b64)
            with Image.open(io.BytesIO(raw)) as img:
                return np.array(img.convert('RGB'))
        except Exception as e:
            raise ValueError(f"invalid base64 image: {e}")

    return None


def ensure_face_embedding(face_obj) -> list:
    emb = None
    if hasattr(face_obj, "normed_embedding") and face_obj.normed_embedding is not None:
        emb = np.array(face_obj.normed_embedding, dtype=np.float32)
    elif hasattr(face_obj, "embedding") and face_obj.embedding is not None:
        emb = np.array(face_obj.embedding, dtype=np.float32)
    else:
        raise RuntimeError("no embedding found on face object")
    # l2 normalize
    norm = np.linalg.norm(emb)
    if norm > 0:
        emb = emb / norm
    return emb.astype(float).tolist()


# ---------- endpoints ----------
@app.errorhandler(413)
def handle_request_entity_too_large(_err):
    return jsonify(success=False, error_code=1005, error_message="Image payload too large"), 413


@app.route("/extract", methods=["POST"])
def extract():
    started = time.perf_counter()
    try:
        np_img = read_image_from_request(request)
        if np_img is None:
            log_extract(request, started, "missing_image", httpStatus=400, errorCode=1001)
            return jsonify(success=False, error_code=1001, error_message="Missing image (multipart 'file' or JSON 'image')"), 400

        # convert to BGR for insightface api
        img_bgr = cv2.cvtColor(np_img, cv2.COLOR_RGB2BGR)

        wait_started = time.perf_counter()
        acquired = INFERENCE_LOCK.acquire(timeout=INFERENCE_LOCK_TIMEOUT)
        wait_ms = round((time.perf_counter() - wait_started) * 1000, 2)
        if not acquired:
            log_extract(
                request, started, "busy",
                httpStatus=503, errorCode=5003, waitMs=wait_ms,
                errorMessage="Face inference lock timeout"
            )
            return jsonify(success=False, error_code=5003, error_message="Face service busy, please retry"), 503

        infer_started = time.perf_counter()
        try:
            faces = app_ai.get(img_bgr)
        finally:
            INFERENCE_LOCK.release()
        infer_ms = round((time.perf_counter() - infer_started) * 1000, 2)

        face_count = len(faces) if faces else 0
        if face_count == 0:
            log_extract(
                request, started, "no_face",
                httpStatus=200, errorCode=1003, faceCount=0,
                waitMs=wait_ms, inferMs=infer_ms
            )
            return jsonify(success=False, error_code=1003, error_message="No faces detected"), 200

        # choose top-1 by det_score
        best = max(faces, key=lambda f: getattr(f, 'det_score', 0.0))
        score = float(getattr(best, 'det_score', 0.0))

        try:
            embedding = ensure_face_embedding(best)
        except Exception as e:
            log_extract(
                request, started, "no_embedding",
                httpStatus=200, errorCode=1004, faceCount=face_count,
                detScore=round(score, 4), waitMs=wait_ms, inferMs=infer_ms,
                errorMessage=safe_log_text(e)
            )
            return jsonify(success=False, error_code=1004, error_message="No embedding produced"), 200

        log_extract(
            request, started, "ok",
            httpStatus=200, faceCount=face_count,
            detScore=round(score, 4), embeddingLength=len(embedding),
            waitMs=wait_ms, inferMs=infer_ms
        )

        # Minimal output: no arrays/wrapping — single face only
        return jsonify({
            "success": True,
            "score": score,
            "embedding": embedding
        })

    except ValueError as ve:
        log_extract(
            request, started, "bad_request",
            httpStatus=400, errorCode=1002,
            errorMessage=safe_log_text(ve)
        )
        return jsonify(success=False, error_code=1002, error_message=str(ve)), 400
    except Exception as e:
        tb = traceback.format_exc()
        log_extract(
            request, started, "server_error",
            httpStatus=500, errorCode=9999,
            errorName=type(e).__name__, errorMessage=safe_log_text(e)
        )
        return jsonify(success=False, error_code=9999, error_message=str(e), details=tb), 500


@app.route("/health", methods=["GET"])
def health():
    return jsonify(status="ok", model_pack=MODEL_PACK)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 9000)), debug=False, threaded=True)
