import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function loadConfig() {
  const code = fs.readFileSync(path.join(repoRoot, "extension", "config.js"), "utf8");
  const sandbox = { globalThis: {}, URL };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "extension/config.js" });
  return sandbox.globalThis.DG_CONFIG;
}

const DG = loadConfig();

test("manifest version matches CHANGELOG[0].version", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "extension", "manifest.json"), "utf8")
  );
  assert.equal(manifest.version, DG.CHANGELOG[0].version);
});

test("migrateSettings and getMigratedStoragePatch include useLegacyBadges and migrate legacy prefs", () => {
  const { settings, migrated } = DG.migrateSettings({
    browserModelPreference: "danganguard-fast",
    useLegacyBadges: "invalid",
  });
  assert.equal(migrated, true);
  assert.equal(settings.browserModelPreference, "danganguard");
  assert.equal(settings.useLegacyBadges, false);

  const patch = DG.getMigratedStoragePatch(settings);
  assert.ok(Object.prototype.hasOwnProperty.call(patch, "useLegacyBadges"));
  assert.equal(patch.useLegacyBadges, false);
  assert.equal(patch.calibrationVersion, DG.CALIBRATION_VERSION);
});

test("parseCompanionUrl accepts only http 127.0.0.1 and localhost", () => {
  assert.deepEqual(
    { ...DG.parseCompanionUrl("") },
    {
      baseUrl: "http://127.0.0.1:8765",
      originPattern: "http://127.0.0.1/*",
    }
  );
  assert.deepEqual(
    { ...DG.parseCompanionUrl("http://localhost:9000/") },
    {
      baseUrl: "http://localhost:9000",
      originPattern: "http://localhost/*",
    }
  );
  assert.equal(DG.parseCompanionUrl("https://127.0.0.1:8765"), null);
  assert.equal(DG.parseCompanionUrl("http://example.com:8765"), null);
  assert.equal(DG.parseCompanionUrl("not a url"), null);
});

test("isAllowedTwimgUrl, mediaKeyFromUrl, and optimizeTwimgUrl", () => {
  assert.equal(DG.isAllowedTwimgUrl("https://pbs.twimg.com/media/abc.jpg?name=large"), true);
  assert.equal(DG.isAllowedTwimgUrl("http://pbs.twimg.com/media/abc.jpg"), false);
  assert.equal(DG.isAllowedTwimgUrl("https://evil.example/media/abc.jpg"), false);

  assert.equal(
    DG.mediaKeyFromUrl("https://pbs.twimg.com/media/abc.jpg?name=large"),
    "https://pbs.twimg.com/media/abc.jpg"
  );
  assert.equal(
    DG.mediaKeyFromUrl("https://pbs.twimg.com/profile_images/123/pic_normal.jpg"),
    "https://pbs.twimg.com/profile_images/123/pic_400x400.jpg"
  );
  assert.equal(
    DG.optimizeTwimgUrl("https://pbs.twimg.com/media/abc.jpg?name=orig"),
    "https://pbs.twimg.com/media/abc.jpg?name=small"
  );
  assert.equal(
    DG.optimizeTwimgUrl("https://pbs.twimg.com/profile_images/123/pic_bigger.png"),
    "https://pbs.twimg.com/profile_images/123/pic_400x400.png"
  );
});

test("English hashtags match even when Japanese preset is disabled", () => {
  const kws = DG.getActiveKeywords({
    keywordFilterEnabled: true,
    useDr2CastPreset: true,
    useDr2JpPreset: false,
    customKeywords: [],
  });
  const matchers = DG.buildKeywordMatchers(kws);
  assert.equal(DG.matchKeywordInText("Look at this #danganronpa2x2 leak", matchers).toLowerCase(), "#danganronpa2x2");
  assert.equal(DG.matchKeywordInText("Playing #danganronpa2 today", matchers).toLowerCase(), "#danganronpa2");
});

test("handle matching avoids false substring hits on 4-char keywords like shsl", () => {
  const kws = DG.getActiveKeywords({
    keywordFilterEnabled: true,
    useDr2CastPreset: true,
    useDr2JpPreset: true,
    customKeywords: [],
  });
  const matchers = DG.buildKeywordMatchers(kws);
  assert.equal(DG.matchHandleKeyword("@joshslife", matchers), "");
  assert.equal(DG.matchHandleKeyword("@ashslegacy", matchers), "");
  assert.equal(DG.matchHandleKeyword("@shsl_hope", matchers).toLowerCase(), "shsl");
  assert.equal(DG.matchHandleKeyword("@sdr2_news", matchers).toLowerCase(), "sdr2");
  assert.equal(DG.matchHandleKeyword("@dr2x2_spoilers", matchers).toLowerCase(), "dr2x2");
  assert.equal(DG.matchHandleKeyword("@狛枝_fan", matchers), "狛枝");
});

test("hashtag-only keyword list does not match unrelated text", () => {
  const matchers = DG.buildKeywordMatchers(["#dr2x2"]);
  assert.equal(DG.matchKeywordInText("completely unrelated tweet", matchers), "");
  assert.equal(DG.matchKeywordInText("check out #dr2x2", matchers).toLowerCase(), "#dr2x2");
});

test("getEffectiveVideoScore handles high-confidence max, second-highest, and single frame", () => {
  const thr = 0.59;
  // High-confidence single frame triggers max
  assert.equal(
    DG.getEffectiveVideoScore({ score: 0.1, frameStats: { count: 3, scores: [0.1, 0.2, 0.9] } }, thr, true),
    0.9
  );
  // Moderate frames use second-highest
  assert.equal(
    DG.getEffectiveVideoScore({ score: 0.1, frameStats: { count: 3, scores: [0.2, 0.4, 0.7] } }, thr, true),
    0.4
  );
  // Disabled multiFrameVideo uses thumbnail score
  assert.equal(
    DG.getEffectiveVideoScore({ score: 0.15, frameStats: { count: 3, scores: [0.9, 0.95, 0.99] } }, thr, false),
    0.15
  );
});
