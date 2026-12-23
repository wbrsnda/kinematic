#!/bin/bash
if [ $# -ne 2 ]; then
  echo "用法: ./bind.sh <正式用户名> <游客用户名>"
  exit 1
fi
mongosh kinematic --quiet --eval "
var formal = db.users.findOne({username: '$1'});
var guest = db.users.findOne({username: '$2'});
if (!formal) { print('错误: 未找到正式账号 [' + '$1' + ']'); quit(); }
if (!guest) { print('错误: 未找到游客账号 [' + '$2' + ']'); quit(); }

// 1. 绑定 linkedTo
db.users.updateOne({_id: guest._id}, {\$set: {linkedTo: formal._id}});

// 2. 转移运动记录
db.sportrecords.updateMany({userId: guest._id}, {'\$set': {userId: formal._id}});

// 3. 转移运动状态
db.sportstats.updateMany({userId: guest._id}, {'\$set': {userId: formal._id}});

// 4. 转移排行榜（同时更新用户名和头像）
db.leaderboards.updateMany(
  {'rankings.userId': guest._id},
  {
    '\$set': {
      'rankings.\$.userId': formal._id,
      'rankings.\$.username': formal.username,
      'rankings.\$.avatar': formal.avatar
    }
  }
);

// 5. 转移学生表
db.students.updateMany({userId: guest._id}, {'\$set': {userId: formal._id}});

print('✓ 绑定完成');
print('游客 [' + guest.username + '] → 正式 [' + formal.username + ']');
"
