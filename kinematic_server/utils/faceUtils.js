// utils/faceUtils.js

//相似度阈值
const SIMILARITY_THRESHOLD = 0.4;
const FACE_DEBUG_SCORES = process.env.FACE_DEBUG_SCORES === '1';


function compareFaceFeatures(inputFeature, storedFeature) {
    if (!Array.isArray(inputFeature) || !Array.isArray(storedFeature) || inputFeature.length === 0) {
        throw new Error("人脸特征格式无效");
    }
    if (inputFeature.length !== storedFeature.length) {
        throw new Error("输入特征和存储特征长度不匹配");
    }

    let dotProduct = 0;
    let inputMagnitude = 0;
    let storedMagnitude = 0;

    for (let i = 0; i < inputFeature.length; i++) {
        const a = inputFeature[i];
        const b = storedFeature[i];
        dotProduct += a * b;
        inputMagnitude += a * a;
        storedMagnitude += b * b;
    }

    inputMagnitude = Math.sqrt(inputMagnitude);
    storedMagnitude = Math.sqrt(storedMagnitude);

    if (!Number.isFinite(inputMagnitude) || !Number.isFinite(storedMagnitude) || inputMagnitude === 0 || storedMagnitude === 0) {
        throw new Error("特征向量模长为零或无效");
    }

    const similarity = dotProduct / (inputMagnitude * storedMagnitude);
    if (!Number.isFinite(similarity)) {
        throw new Error("相似度计算结果无效");
    }
    if (FACE_DEBUG_SCORES) {
        console.log(`相似度得分: ${similarity}`);
    }

    return similarity;
}


module.exports = {
    compareFaceFeatures,
    SIMILARITY_THRESHOLD
};