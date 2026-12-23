const express = require("express");
const router = express.Router();
const User = require("../models/users/users");
const SportRecord = require("../models/sportRecod/sportRecord");
// 管理页面
router.get("/downloads", async (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html><head>
    <meta charset="utf-8">
    <title>姿态数据管理</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f0f2f5; padding: 20px; }
      .container { max-width: 1200px; margin: 0 auto; }
      h1 { font-size: 24px; margin-bottom: 20px; color: #1a1a2e; }
      .card { background: #fff; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,0.08); padding: 24px; margin-bottom: 24px; }
      .search-row { display: flex; gap: 12px; margin-bottom: 16px; }
      .search-row input { flex: 1; padding: 10px 16px; border: 1px solid #d9d9d9; border-radius: 6px; font-size: 14px; outline: none; transition: border 0.2s; }
      .search-row input:focus { border-color: #409eff; }
      .search-row button { padding: 10px 24px; background: #409eff; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 14px; }
      .search-row button:hover { background: #66b1ff; }
      .stats-bar { display: flex; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
      .stat-item { background: #f6f8fa; border-radius: 8px; padding: 12px 20px; font-size: 14px; color: #555; }
      .stat-item b { color: #1a1a2e; font-size: 18px; }
      table { width: 100%; border-collapse: collapse; }
      th { text-align: left; padding: 12px 10px; font-size: 13px; color: #888; border-bottom: 2px solid #eee; font-weight: 600; }
      td { padding: 12px 10px; border-bottom: 1px solid #f0f0f0; font-size: 14px; }
      tr:hover { background: #fafafa; }
      .badge { display: inline-block; background: #e6f7ff; color: #1890ff; padding: 2px 10px; border-radius: 12px; font-size: 12px; }
      .btn-download { display: inline-block; padding: 4px 14px; background: #409eff; color: #fff; border-radius: 4px; text-decoration: none; font-size: 13px; }
      .btn-download:hover { background: #66b1ff; }
      .empty { text-align: center; padding: 40px; color: #999; }
      .loading { text-align: center; padding: 20px; color: #999; }
      .error { color: #f56c6c; padding: 8px 0; }
      .user-info { background: #f6f8fa; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; font-size: 14px; }
      .tabs { display: flex; gap: 0; margin-bottom: 20px; }
      .tab { padding: 10px 24px; cursor: pointer; border-bottom: 2px solid transparent; color: #666; font-size: 15px; }
      .tab.active { border-bottom-color: #409eff; color: #409eff; font-weight: 600; }
      .tab:hover { color: #409eff; }
      .sort-btn { padding:6px 16px; background:#fff; color:#409eff; border:1px solid #409eff; border-radius:6px; cursor:pointer; font-size:13px; margin-right:8px; }
      .sort-btn:hover { background:#409eff; color:#fff; }
      .sort-btn.active { background:#409eff; color:#fff; }
      @media (max-width: 768px) { .search-row { flex-direction: column; } }
    </style>
    </head><body>
    <div class="container">
      <h1>📁 姿态数据管理</h1>
      <div class="card">
        <div class="search-row">
          <input id="searchInput" placeholder="输入学号或用户名搜索" onkeydown="if(event.key==='Enter') searchUser()" />
          <button onclick="searchUser()">搜索</button>
          <button onclick="clearSearch()" style="background:#909399">清除</button>
        </div>
        <div id="searchResult"></div>
      </div>
      <div class="card">
        <h2 style="font-size:18px; margin-bottom:16px;">📋 全部用户数据</h2>
        <div style="margin-bottom:12px;">
          <button class="sort-btn" onclick="sortByStudentId(event)">🔢 按学号排序</button>
          <button class="sort-btn" onclick="sortByLastTime(event)">🕐 按最近记录排序</button>
          <span id="sortHint" style="font-size:13px;color:#999;margin-left:12px;"></span>
        </div>
        <div id="statsBar" class="stats-bar"></div>
        <div id="allDataList"></div>
      </div>
    </div>
    <script>
    var allUsers = [];

    // ====== 搜索 ======
    async function searchUser() {
      const q = document.getElementById('searchInput').value.trim();
      if (!q) return;
      const div = document.getElementById('searchResult');
      div.innerHTML = '<div class="loading">查询中...</div>';
      const res = await fetch('/admin/api/pose-files?q=' + encodeURIComponent(q));
      const data = await res.json();
      if (data.code !== 200) {
        div.innerHTML = '<div class="error">' + data.message + '</div>';
        return;
      }
      let html = '<div class="user-info">👤 ' + data.user.username + '（学号: ' + (data.user.studentId || '无') + '）— 共 ' + data.files.length + ' 条姿态记录</div>';
      html += '<table><thead><tr><th>时间</th><th>运动类型</th><th>次数</th><th>下载</th></tr></thead><tbody>';
      data.files.forEach(f => {
        html += '<tr><td>' + f.startTime + '</td><td><span class="badge">' + f.sportType + '</span></td><td>' + f.count + '</td>';
        html += '<td><a class="btn-download" href="' + f.downloadUrl + '" target="_blank">下载</a></td></tr>';
      });
      html += '</tbody></table>';
      div.innerHTML = html;
    }
    function clearSearch() {
      document.getElementById('searchInput').value = '';
      document.getElementById('searchResult').innerHTML = '';
    }

    // ====== 全部数据 ======
    async function loadAll() {
      const div = document.getElementById('allDataList');
      const stats = document.getElementById('statsBar');
      div.innerHTML = '<div class="loading">加载中...</div>';
      const res = await fetch('/admin/api/all-pose-users');
      const data = await res.json();
      if (data.code !== 200) { div.innerHTML = '<div class="error">加载失败</div>'; return; }
      stats.innerHTML = '<div class="stat-item">👥 有姿态数据的用户: <b>' + data.users.length + '</b></div><div class="stat-item">📄 总文件数: <b>' + data.totalFiles + '</b></div>';
      if (data.users.length === 0) { div.innerHTML = '<div class="empty">暂无数据</div>'; return; }
      allUsers = data.users;
      renderTable(allUsers);
    }

    function renderTable(users) {
      const div = document.getElementById('allDataList');
      let html = '<table><thead><tr><th>用户名</th><th>学号</th><th>文件数</th><th>最近记录</th><th>操作</th></tr></thead><tbody>';
      users.forEach(u => {
        html += '<tr>';
        html += '<td><b>' + u.username + '</b></td>';
        html += '<td>' + (u.studentId || '-') + '</td>';
        html += '<td>' + u.fileCount + '</td>';
        html += '<td>' + (u.lastTime || '-') + '</td>';
        html += '<td><a class="btn-download" href="/admin/downloads?user=' + u.username + '">查看</a></td>';
        html += '</tr>';
      });
      html += '</tbody></table>';
      div.innerHTML = html;
    }

    function sortByStudentId(e) {
      clearActiveSort();
      e.target.classList.add('active');
      document.getElementById('sortHint').textContent = '✅ 按学号排序（有学号在前）';
      var sorted = [...allUsers].sort(function(a, b) {
        var aHas = a.studentId ? 1 : 0;
        var bHas = b.studentId ? 1 : 0;
        if (aHas !== bHas) return bHas - aHas;
        if (a.studentId && b.studentId) return a.studentId.localeCompare(b.studentId);
        return 0;
      });
      renderTable(sorted);
    }

    function sortByLastTime(e) {
      clearActiveSort();
      e.target.classList.add('active');
      document.getElementById('sortHint').textContent = '✅ 按最近记录排序（最新在前）';
      var sorted = [...allUsers].sort(function(a, b) {
        if (!a.lastTime) return 1;
        if (!b.lastTime) return -1;
        return new Date(b.lastTime) - new Date(a.lastTime);
      });
      renderTable(sorted);
    }

    function clearActiveSort() {
      document.querySelectorAll('.sort-btn').forEach(function(btn) {
        btn.classList.remove('active');
      });
    }

    window.onload = function() {
      const params = new URLSearchParams(window.location.search);
      const userParam = params.get('user');
      if (userParam) {
        document.getElementById('searchInput').value = userParam;
        searchUser();
      }
      loadAll();
    };
    </script>
    </body></html>
  `);
});
// 搜索用户的姿态文件
router.get("/api/pose-files", async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) return res.json({ code: 400, message: "请输入学号或用户名" });
    let user = await User.findOne({ studentId: q });
    if (!user) user = await User.findOne({ username: q });
    if (!user) return res.json({ code: 404, message: "未找到该用户" });
    const records = await SportRecord.find({
      userId: user._id,
      poseDataPath: { $exists: true, $ne: null }
    }).sort({ startTime: -1 });
    const files = records.map(r => ({
      recordId: r._id,
      sportType: r.sportType,
      count: r.count,
      startTime: r.startTime,
      downloadUrl: r.poseDataPath
    }));
    res.json({ code: 200, user: { username: user.username, studentId: user.studentId }, files });
  } catch (error) {
    console.error("查询失败:", error);
    res.json({ code: 500, message: "查询失败" });
  }
});
// 获取所有有姿态数据的用户列表
router.get("/api/all-pose-users", async (req, res) => {
  try {
    const users = await SportRecord.aggregate([
      { $match: { poseDataPath: { $exists: true, $ne: null } } },
      { $group: { _id: "$userId", fileCount: { $sum: 1 }, lastTime: { $max: "$startTime" } } },
      { $sort: { lastTime: -1 } },
      { $limit: 200 }
    ]);
    const userIds = users.map(u => u._id);
    const userMap = {};
    const userDocs = await User.find({ _id: { $in: userIds } }, { username: 1, studentId: 1 });
    userDocs.forEach(u => { userMap[u._id.toString()] = u; });
    const result = users.map(u => ({
      userId: u._id,
      username: userMap[u._id.toString()]?.username || "未知",
      studentId: userMap[u._id.toString()]?.studentId || null,
      fileCount: u.fileCount,
      lastTime: u.lastTime
    }));
    const totalFiles = result.reduce((sum, u) => sum + u.fileCount, 0);
    res.json({ code: 200, users: result, totalFiles });
  } catch (error) {
    console.error("查询失败:", error);
    res.json({ code: 500, message: "查询失败" });
  }
});
module.exports = router;
