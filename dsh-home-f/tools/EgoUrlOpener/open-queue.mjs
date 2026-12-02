// 把外部链接开进 ego 的 TaskSpace（出现在用户主窗口里，带完整标签栏）
// 由 EgoUrlOpener.exe 调用：ego-browser nodejs -e "await import('file:///.../open-queue.mjs')"
// 队列目录里每个 req-*.url 处理完写 res-*.json 并删除，调用方轮询 res 文件。
const fs = await import("node:fs/promises");

const DIR = "D:/DSH_Cache/cache/tmp/ego-open";
const LOCK = DIR + "/.lock";
const SPACE_NAME = "外部链接";

async function acquireLock() {
  try {
    const h = await fs.open(LOCK, "wx");
    await h.write(String(process.pid));
    await h.close();
    return true;
  } catch {
    return false;
  }
}

async function releaseLock() {
  try {
    await fs.unlink(LOCK);
  } catch {}
}

async function pending() {
  try {
    return (await fs.readdir(DIR)).filter((f) => f.startsWith("req-") && f.endsWith(".url")).sort();
  } catch {
    return [];
  }
}

async function handle(file) {
  const full = DIR + "/" + file;
  const id = file.slice(4, -4);
  let url = "";
  try {
    url = (await fs.readFile(full, "utf8")).trim();
  } catch {}
  let res = { ok: false, url, err: "empty url" };
  if (url) {
    try {
      const task = await taskSpace(SPACE_NAME);
      // 标签上限保护：点多时只保留最新 10 个，避免这个空间堆成几百个标签
      const existing = await task.pages();
      if (existing.length >= 12) {
        for (const old of existing.slice(0, existing.length - 10)) {
          try {
            await old.close();
          } catch {}
        }
      }
      const page = await task.newPage();
      // 标签已经开出来就算成功；页面本身连不上（墙/超时/证书）只记录 navError，
      // 绝不再退回 --app —— 那会另开一个独立窗口，正是用户不要的形态。
      let navError = null;
      try {
        await page.goto(url, { timeout: 30000, waitUntil: "commit" });
      } catch (e) {
        navError = String((e && e.message) || e);
      }
      // 关键一步：把标签页所在窗口切到前台。
      // 不加这句，标签其实已经开出来了，但窗口留在后台，用户看到的就是"点了没反应"。
      let fronted = false;
      try {
        await page.cdp("Page.bringToFront", {});
        fronted = true;
      } catch {}
      let title = null;
      try {
        title = await page.title();
      } catch {}
      res = {
        ok: true,
        url,
        spaceId: task.spaceId,
        label: page.label,
        title,
        fronted,
        navError,
      };
    } catch (e) {
      res = { ok: false, url, err: String((e && e.message) || e) };
    }
  }
  try {
    await fs.writeFile(DIR + "/res-" + id + ".json", JSON.stringify(res), "utf8");
  } catch {}
  try {
    await fs.unlink(full);
  } catch {}
}

if (!(await acquireLock())) {
  console.log("EGO_QUEUE=busy");
} else {
  try {
    for (let round = 0; round < 5; round++) {
      const files = await pending();
      if (files.length === 0) {
        if (round === 0) break;
        await new Promise((r) => setTimeout(r, 250));
        if ((await pending()).length === 0) break;
        continue;
      }
      for (const f of files) await handle(f);
    }
  } finally {
    await releaseLock();
  }
  console.log("EGO_QUEUE=done");
}
