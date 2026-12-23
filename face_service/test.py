import os
import cv2
import numpy as np
from insightface.app import FaceAnalysis
from sklearn.metrics import accuracy_score, roc_curve

# 1) 准备：加载 LFW 对列表，处理三列和四列 CSV
def load_pairs(pair_dir, csv_filename, lfw_dir):
    pairs = []
    path = os.path.join(pair_dir, csv_filename)
    with open(path, 'r') as f:
        header = f.readline()  # 跳过表头
        for line in f:
            fields = line.strip().split(',')
            # match 文件：3 列
            if len(fields) == 3:
                name, num1, num2 = fields
                idx1, idx2 = int(num1), int(num2)
                img1 = os.path.join(lfw_dir, name, f"{name}_{idx1:04d}.jpg")
                img2 = os.path.join(lfw_dir, name, f"{name}_{idx2:04d}.jpg")
            # mismatch 文件：4 列
            elif len(fields) == 4:
                name1, num1, name2, num2 = fields
                idx1, idx2 = int(num1), int(num2)
                img1 = os.path.join(lfw_dir, name1, f"{name1}_{idx1:04d}.jpg")
                img2 = os.path.join(lfw_dir, name2, f"{name2}_{idx2:04d}.jpg")
            else:
                continue  # 跳过不符合格式的行
            pairs.append((img1, img2))
    return pairs

lfw_dir = '/media/E/wbr/face_service/LFW/lfw-deepfunneled/lfw-deepfunneled'
pair_dir = '/media/E/wbr/face_service/LFW'

train_pos = load_pairs(pair_dir, 'matchpairsDevTrain.csv', lfw_dir)
train_neg = load_pairs(pair_dir, 'mismatchpairsDevTrain.csv', lfw_dir)
test_pos  = load_pairs(pair_dir, 'matchpairsDevTest.csv', lfw_dir)
test_neg  = load_pairs(pair_dir, 'mismatchpairsDevTest.csv', lfw_dir)

# 2) 初始化 InsightFace
app = FaceAnalysis(name='buffalo_l', providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])
app.prepare(ctx_id=0, det_size=(640, 640))

def get_embedding(img_path):
    img = cv2.imread(img_path)
    if img is None:
        raise FileNotFoundError(f"图像无法读取: {img_path}")
    faces = app.get(img)
    if len(faces) == 0:
        raise ValueError(f"未检测到人脸: {img_path}")
    feat = faces[0].embedding
    return feat / np.linalg.norm(feat)

# 3) 同时计算分数和标签，跳过出错对
def compute_scores_and_labels(pos_pairs, neg_pairs):
    scores, labels = [], []
    for img1, img2 in pos_pairs:
        try:
            e1, e2 = get_embedding(img1), get_embedding(img2)
            scores.append(np.dot(e1, e2))
            labels.append(1)
        except Exception as e:
            print(f"[跳过正样本] {img1}, {img2}，原因：{e}")
    for img1, img2 in neg_pairs:
        try:
            e1, e2 = get_embedding(img1), get_embedding(img2)
            scores.append(np.dot(e1, e2))
            labels.append(0)
        except Exception as e:
            print(f"[跳过负样本] {img1}, {img2}，原因：{e}")
    return np.array(scores), np.array(labels)

# 执行计算
scores_train, y_train = compute_scores_and_labels(train_pos, train_neg)
scores_test,  y_test  = compute_scores_and_labels(test_pos,  test_neg)

# 4) 在训练集上搜索最佳阈值
fpr, tpr, thresholds = roc_curve(y_train, scores_train)
pos_frac = len(train_pos) / len(y_train)
neg_frac = 1 - pos_frac
acc = tpr * pos_frac + (1 - fpr) * neg_frac
best_idx = np.argmax(acc)
best_thresh = thresholds[best_idx]
print(f"最佳阈值 (train) = {best_thresh:.4f}, 对应准确率 = {acc[best_idx]:.4%}")

# 5) 在测试集上应用并报告准确率
y_pred = (scores_test >= best_thresh).astype(int)
test_acc = accuracy_score(y_test, y_pred)
print(f"Test Accuracy = {test_acc:.4%}")
