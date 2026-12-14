// Render tools/demo/demo.html to an MP4, frame by frame (crisp text, deterministic timing).
//
//   FFMPEG=<ffmpeg with libx264> node tools/demo/render.js [out.mp4]      (uses the repo's dev Playwright)
//   node tools/demo/render.js --stills 3000,12000,...     # PNG stills to tools/demo/stills/ for review
//
// Needs the `playwright` npm package (with Chromium) and an ffmpeg build with libx264
// (for example `pip install imageio-ffmpeg`, then FFMPEG=$(python -c "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())")).
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require("@playwright/test")); }
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const FPS = 30;
const HERE = __dirname;
const args = process.argv.slice(2);
const stillsArg = args.indexOf("--stills");
const out = path.resolve(args.find((a) => a.endsWith(".mp4")) || path.join(HERE, "..", "..", "dist", "playwright-self-healing-demo.mp4"));

(async () => {
  const data = JSON.parse(fs.readFileSync(path.join(HERE, "demo-data.json"), "utf8"));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.addInitScript((d) => { window.DEMO = d; }, data);
  await page.goto("file://" + path.join(HERE, "demo.html").replace(/\\/g, "/"), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const duration = await page.evaluate(() => window.DURATION);

  if (stillsArg >= 0) {
    const dir = path.join(HERE, "stills");
    fs.mkdirSync(dir, { recursive: true });
    for (const t of args[stillsArg + 1].split(",").map(Number)) {
      await page.evaluate((x) => window.render(x), t);
      await page.screenshot({ path: path.join(dir, `t${String(t).padStart(5, "0")}.png`) });
    }
    console.log("stills written to", dir);
    await browser.close();
    return;
  }

  const ffmpeg = spawn(process.env.FFMPEG || "ffmpeg", [
    "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
    // JPEG frames are full-range; convert to standard limited-range yuv420p so every player shows true colours.
    "-vf", "scale=in_range=full:out_range=tv,format=yuv420p", "-color_range", "tv", "-colorspace", "bt709",
    "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-movflags", "+faststart", out,
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((resolve, reject) => ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg exit " + code)))));

  const frames = Math.ceil((duration / 1000) * FPS);
  for (let i = 0; i < frames; i++) {
    await page.evaluate((x) => window.render(x), (i * 1000) / FPS);
    const jpg = await page.screenshot({ type: "jpeg", quality: 94 });
    if (!ffmpeg.stdin.write(jpg)) await new Promise((r) => ffmpeg.stdin.once("drain", r));
    if (i % (FPS * 10) === 0) console.log(`frame ${i}/${frames}`);
  }
  ffmpeg.stdin.end();
  await done;
  await browser.close();
  console.log(`wrote ${out} (${frames} frames, ${(duration / 1000).toFixed(1)} s, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
})().catch((e) => { console.error(e); process.exit(1); });
