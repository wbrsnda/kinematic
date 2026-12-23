import argparse
import os
import sys

import cv2
import numpy as np
from insightface.app import FaceAnalysis


def imread_unicode(path):
    data = np.fromfile(path, dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def norm_emb(emb):
    w = np.asarray(emb, dtype=np.float64)
    n = np.linalg.norm(w)
    return w / n if n > 0 else w


def cosine(a, b):
    return float(np.dot(norm_emb(a), norm_emb(b)))


def pick_face(faces):
    if not faces:
        return None
    return max(faces, key=lambda f: float(getattr(f, "det_score", 0.0)))


def roi_crop(img, mode):
    h, w = img.shape[:2]
    if mode == "full":
        return img, (0, 0)
    if mode == "left":
        x1, x2, y1, y2 = 0.05, 0.45, 0.10, 0.90
    elif mode == "right":
        x1, x2, y1, y2 = 0.55, 0.95, 0.10, 0.90
    else:
        return img, (0, 0)
    px1, px2 = int(w * x1), int(w * x2)
    py1, py2 = int(h * y1), int(h * y2)
    return img[py1:py2, px1:px2], (px1, py1)


def crop_with_padding(img, bbox, pad):
    h, w = img.shape[:2]
    x1, y1, x2, y2 = [float(v) for v in bbox]
    cx = (x1 + x2) / 2.0
    cy = (y1 + y2) / 2.0
    bw = (x2 - x1) * pad
    bh = (y2 - y1) * pad
    nx1 = max(0, int(round(cx - bw / 2.0)))
    nx2 = min(w, int(round(cx + bw / 2.0)))
    ny1 = max(0, int(round(cy - bh / 2.0)))
    ny2 = min(h, int(round(cy + bh / 2.0)))
    return img[ny1:ny2, nx1:nx2], (nx1, ny1, nx2, ny2)


def find_image(folder, stem, suffixes):
    for s in suffixes:
        p = os.path.join(folder, stem + s)
        if os.path.isfile(p):
            return p
    return None


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", default=os.path.join(here, "test_photos"))
    parser.add_argument("--root", default=here)
    parser.add_argument("--model", default="buffalo_l")
    parser.add_argument("--roi", choices=["full", "left", "right"], default="full")
    parser.add_argument("--pad", type=float, default=1.5)
    parser.add_argument("--threshold", type=float, default=0.4)
    parser.add_argument("--save-crops", action="store_true")
    args = parser.parse_args()

    if not os.path.isdir(args.data):
        print("数据目录不存在: " + args.data)
        return 2

    app = FaceAnalysis(name=args.model, root=args.root, allowed_modules=["detection", "recognition"])
    app.prepare(ctx_id=-1, det_size=(640, 640))

    suffixes = [".jpg", ".jpeg", ".png", ".bmp", ".webp"]
    phone_files = {}
    full_files = {}
    for name in os.listdir(args.data):
        stem, ext = os.path.splitext(name)
        if ext.lower() not in suffixes:
            continue
        if stem.endswith("_phone"):
            phone_files[stem[: -len("_phone")]] = os.path.join(args.data, name)
        elif stem.endswith("_full"):
            full_files[stem[: -len("_full")]] = os.path.join(args.data, name)

    people = sorted(set(phone_files) & set(full_files))
    if not people:
        print("没有找到配对文件。需要 <person>_phone.jpg 和 <person>_full.jpg")
        return 1

    crop_dir = os.path.join(args.data, "crops_" + args.model)
    if args.save_crops:
        os.makedirs(crop_dir, exist_ok=True)

    rows = []
    for person in people:
        phone_img = imread_unicode(phone_files[person])
        full_img = imread_unicode(full_files[person])
        if phone_img is None or full_img is None:
            print("[%s] 图片读取失败" % person)
            continue

        phone_face = pick_face(app.get(phone_img))
        if phone_face is None:
            print("[%s] 手机照未检测到人脸，跳过" % person)
            continue

        used_img, _ = roi_crop(full_img, args.roi)
        full_face = pick_face(app.get(used_img))
        if full_face is None:
            print("[%s] 全身照未检测到人脸，跳过" % person)
            continue

        crop_img, _ = crop_with_padding(used_img, full_face.bbox, args.pad)
        crop_face = pick_face(app.get(crop_img))
        if crop_face is None:
            crop_img2 = used_img
            crop_face = full_face
        else:
            crop_img2 = crop_img

        if args.save_crops:
            cv2.imencode(".jpg", crop_img2)[1].tofile(
                os.path.join(crop_dir, person + "_crop.jpg")
            )

        cos_full = cosine(phone_face.embedding, full_face.embedding)
        cos_crop = cosine(phone_face.embedding, crop_face.embedding)
        rows.append(
            {
                "person": person,
                "cos_full": cos_full,
                "cos_crop": cos_crop,
                "score_full": float(getattr(full_face, "det_score", 0.0)),
                "score_crop": float(getattr(crop_face, "det_score", 0.0)),
            }
        )

    if not rows:
        print("没有可用样本")
        return 1

    print()
    print("model=%s  roi=%s  pad=%.2f  threshold=%.2f" % (args.model, args.roi, args.pad, args.threshold))
    print("-" * 92)
    print("%-12s %14s %14s %11s %11s %6s %6s" % ("person", "cos(ph,full)", "cos(ph,crop)", "score_full", "score_crop", "passA", "passB"))
    print("-" * 92)
    for r in rows:
        print(
            "%-12s %14.4f %14.4f %11.4f %11.4f %6s %6s"
            % (
                r["person"],
                r["cos_full"],
                r["cos_crop"],
                r["score_full"],
                r["score_crop"],
                "Y" if r["cos_full"] >= args.threshold else "N",
                "Y" if r["cos_crop"] >= args.threshold else "N",
            )
        )

    def stats(key):
        vals = np.array([r[key] for r in rows], dtype=np.float64)
        passed = int((vals >= args.threshold).sum())
        return vals.mean(), vals.min(), vals.max(), passed

    mf, lof, hif, pf = stats("cos_full")
    mc, loc, hic, pc = stats("cos_crop")
    print("-" * 92)
    print("full  : mean=%.4f  min=%.4f  max=%.4f  pass=%d/%d" % (mf, lof, hif, pf, len(rows)))
    print("crop  : mean=%.4f  min=%.4f  max=%.4f  pass=%d/%d" % (mc, loc, hic, pc, len(rows)))
    print("delta : mean=%+.4f  (crop - full)" % (mc - mf))
    return 0


if __name__ == "__main__":
    sys.exit(main())
