const webpush = require("web-push");

const vapidKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY || "BJR5EZH-T-OZeP_iCoRnfLmxORsZy_Y-egaBYukF8yQuygGrSpePDGCNU7ZYRLQv8c85ltAEjY_LORcElmHQtHA",
  privateKey: process.env.VAPID_PRIVATE_KEY || "lqh_5_cMVON86NAzlfXxHQjoRp10DVxMmWT6n4HM5sM"
};

const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:workbench@example.com";
webpush.setVapidDetails(VAPID_SUBJECT, vapidKeys.publicKey, vapidKeys.privateKey);

let store = {
  subscriptions: [],
  reminders: {},
  schedules: {}
};

async function sendPushToAll(title, body, url = "/") {
  const payload = JSON.stringify({ title, body, url });
  let sentCount = 0;
  const subs = [...store.subscriptions];
  for (const sub of subs) {
    try {
      await webpush.sendNotification(sub, payload);
      sentCount++;
    } catch (e) {
      console.error("推送失败:", e.statusCode, e.message);
      if (e.statusCode === 410 || e.statusCode === 404) {
        store.subscriptions = store.subscriptions.filter(s => s.endpoint !== sub.endpoint);
      }
    }
  }
  console.log("[" + new Date().toISOString() + "] 发送了 " + sentCount + " 条推送: " + title);
  return sentCount;
}

async function checkAndNotify() {
  const now = Date.now();
  let sentCount = 0;
  for (const [clientId, reminders] of Object.entries(store.reminders)) {
    for (const r of reminders) {
      const ms = (r.interval?.days || 0) * 86400000 + (r.interval?.hours || 0) * 3600000 + (r.interval?.minutes || 0) * 60000;
      const nextTime = (r.lastDone || now) + ms;
      if (nextTime < now) {
        const typeName = r.taskType === "custom" ? (r.customTypeName || "自定义") :
                         r.taskType === "feeding" ? "喂食" :
                         r.taskType === "substrate" ? "更换垫材" :
                         r.taskType === "uvb" ? "UVB灯管更换" : "提醒";
        sentCount += await sendPushToAll(
          "🦎 " + r.petName + " - " + typeName,
          "提醒已到期！上次完成: " + formatDate(r.lastDone)
        );
      }
    }
  }
  for (const [clientId, students] of Object.entries(store.schedules)) {
    for (const s of students) {
      const cr = s.classReminder || {};
      if (!cr.enabled) continue;
      const sched = s.schedule || {};
      let nextClass = null;
      if (sched.type === "interval" && sched.intervalDays > 0) {
        const sessions = (s.sessions || []).sort((a, b) => b.date - a.date);
        let baseDate = sessions.length > 0 ? sessions[0].date : (sched.startDate || now);
        nextClass = baseDate + sched.intervalDays * 86400000;
        while (nextClass < now - 86400000) nextClass += sched.intervalDays * 86400000;
      } else if (sched.type === "dates" && sched.dates?.length > 0) {
        const future = sched.dates.filter(d => d > now - 86400000).sort((a, b) => a - b);
        if (future.length > 0) nextClass = future[0];
      }
      if (!nextClass) continue;
      const tomorrow = new Date();
      tomorrow.setHours(0, 0, 0, 0);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowEnd = tomorrow.getTime() + 86400000;
      if (nextClass >= tomorrow.getTime() && nextClass < tomorrowEnd) {
        const [h, m] = (cr.time || "21:00").split(":").map(Number);
        const reminderTime = new Date();
        reminderTime.setHours(h, m, 0, 0);
        if (now >= reminderTime.getTime()) {
          sentCount += await sendPushToAll(
            "📚 明天有课 - " + s.name,
            "📚 科目: " + (s.subject || "未设置") + "\n📅 时间: " + formatDate(nextClass) + "\n⏰ 提醒时间: " + (cr.time || "21:00")
          );
        }
      }
    }
  }
  return sentCount;
}

function formatDate(ts) {
  if (!ts) return "未知";
  const d = new Date(ts);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === "object") {
      resolve(req.body);
      return;
    }
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (e) { resolve({}); }
    });
    req.on("error", reject);
  });
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  const url = new URL(req.url, "https://" + (req.headers.host || "localhost"));

  if (url.pathname === "/vapidPublicKey" && req.method === "GET") {
    res.status(200).json({ publicKey: vapidKeys.publicKey });
    return;
  }
  if (url.pathname === "/subscribe" && req.method === "POST") {
    try {
      const sub = await parseBody(req);
      const exists = store.subscriptions.find(s => s.endpoint === sub.endpoint);
      if (!exists) store.subscriptions.push(sub);
      res.status(200).json({ success: true, count: store.subscriptions.length });
    } catch (e) { res.status(400).json({ error: "Bad request" }); }
    return;
  }
  if (url.pathname === "/reminders" && req.method === "POST") {
    try {
      const data = await parseBody(req);
      store.reminders[data.clientId || "default"] = data.reminders || [];
      res.status(200).json({ success: true });
    } catch (e) { res.status(400).json({ error: "Bad request" }); }
    return;
  }
  if (url.pathname === "/schedule" && req.method === "POST") {
    try {
      const data = await parseBody(req);
      store.schedules[data.clientId || "default"] = data.students || [];
      res.status(200).json({ success: true });
    } catch (e) { res.status(400).json({ error: "Bad request" }); }
    return;
  }
  if (url.pathname === "/test" && req.method === "POST") {
    try {
      const data = await parseBody(req);
      const delay = (data.delay || 60) * 1000;
      setTimeout(async () => {
        await sendPushToAll("🔔 推送测试成功！", "恭喜！如果你看到了这条通知，说明推送功能正常工作 🎉");
      }, delay);
      res.status(200).json({ success: true, message: "将在" + (data.delay || 60) + "秒后发送测试通知" });
    } catch (e) { res.status(400).json({ error: "Bad request" }); }
    return;
  }
  if (url.pathname === "/check" && req.method === "GET") {
    const sent = await checkAndNotify();
    res.status(200).json({ checked: true, sent, subscriptions: store.subscriptions.length });
    return;
  }
  if (url.pathname === "/" && req.method === "GET") {
    res.status(200).json({
      status: "ok",
      service: "YK工作台推送服务器",
      subscriptions: store.subscriptions.length,
      reminderClients: Object.keys(store.reminders).length,
      scheduleClients: Object.keys(store.schedules).length,
      note: "使用 Vercel + cron-job.org 实现定时推送"
    });
    return;
  }
  res.status(404).json({ error: "Not found" });
};
