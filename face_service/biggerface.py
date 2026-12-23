import os
import io
import base64
import traceback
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

# ---------- Config ----------
MODEL_PACK = os.environ.get("INSIGHTFACE_MODEL_PACK", "buffalo_l")
# GPU context id (set to 0..n for CUDA devices). If you want CPU only, set to -1.
CTX_ID = int(os.environ.get("INSIGHTFACE_CTX_ID", "0"))  # -1 -> CPU; 0 -> first GPU
DET_SIZE = tuple(map(int, os.environ.get("INSIGHTFACE_DET_SIZE", "640,640").split(",")))

# ---------------------------
# Initialize FaceAnalysis once at startup
print(f"[init] initializing FaceAnalysis with pack={MODEL_PACK} ctx_id={CTX_ID} det_size={DET_SIZE}")
app_ai = FaceAnalysis(name=MODEL_PACK, allowed_modules=["detection", "recognition"])  # keep minimal modules
app_ai.prepare(ctx_id=(CTX_ID if CTX_ID >= 0 else None), det_size=DET_SIZE)
print("[init] FaceAnalysis ready.")

# ---------- helpers ----------
def read_image_from_request(req) -> Optional[np.ndarray]:
    # accept multipart file
    if 'file' in req.files:
        f = req.files['file']
        img = Image.open(f.stream).convert('RGB')
        return np.array(img)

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
            img = Image.open(io.BytesIO(raw)).convert('RGB')
            return np.array(img)
        except Exception as e:
            raise ValueError(f"invalid base64 image: {e}")

    return None


def get_bbox_area(face_obj) -> float:
    """计算人脸bbox的面积"""
    if hasattr(face_obj, 'bbox') and face_obj.bbox is not None:
        bbox = face_obj.bbox
        # bbox format: [x1, y1, x2, y2]
        width = bbox[2] - bbox[0]
        height = bbox[3] - bbox[1]
        return float(width * height)  # 确保返回 Python float
    return 0.0


def select_best_face(faces):
    """
    选择最佳人脸：
    1. 首先选择bbox面积最大的人脸
    2. 如果有多个面积最大的人脸，则选择其中置信度最高的
    """
    if not faces:
        return None
    if len(faces) == 1:
        return faces[0]
    
    # 找到最大的bbox面积
    max_area = max(get_bbox_area(f) for f in faces)
    
    # 筛选出面积最大的人脸（允许0.5%的误差，避免浮点数比较问题）
    largest_faces = [f for f in faces if get_bbox_area(f) >= max_area * 0.995]
    
    # 在面积最大的人脸中，选择置信度(det_score)最高的
    best = max(largest_faces, key=lambda f: getattr(f, 'det_score', 0.0))
    return best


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
@app.route("/extract", methods=["POST"])
def extract():
    try:
        np_img = read_image_from_request(request)
        if np_img is None:
            return jsonify(success=False, error_code=1001, error_message="Missing image (multipart 'file' or JSON 'image')"), 400

        # convert to BGR for insightface api
        img_bgr = cv2.cvtColor(np_img, cv2.COLOR_RGB2BGR)

        faces = app_ai.get(img_bgr)
        if not faces or len(faces) == 0:
            return jsonify(success=False, error_code=1003, error_message="No faces detected"), 200

        # 选择bbox最大且置信度最高的人脸
        best = select_best_face(faces)
        score = float(getattr(best, 'det_score', 0.0))
        bbox_area = get_bbox_area(best)

        try:
            embedding = ensure_face_embedding(best)
        except Exception:
            return jsonify(success=False, error_code=1004, error_message="No embedding produced"), 200

        # 返回结果，包含人脸总数、bbox面积等额外信息
        return jsonify({
            "success": True,
            "score": score,
            "embedding": embedding,
            "bbox_area": bbox_area,
            "total_faces": len(faces)  # 可选：返回检测到的总人脸数
        })

    except ValueError as ve:
        return jsonify(success=False, error_code=1002, error_message=str(ve)), 400
    except Exception as e:
        tb = traceback.format_exc()
        return jsonify(success=False, error_code=9999, error_message=str(e), details=tb), 500


@app.route("/health", methods=["GET"])
def health():
    return jsonify(status="ok", model_pack=MODEL_PACK)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 9000)), debug=False, threaded=True)