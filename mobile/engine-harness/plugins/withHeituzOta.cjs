const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withAppDelegate,
  withDangerousMod,
  withMainApplication,
} = require("expo/config-plugins");

const DEFAULT_CLOUD_URL = "https://heituz-cloud.203.0.113.10.sslip.io";
const repoRoot = path.resolve(__dirname, "..", "..", "..");

function readOtaConstants() {
  const src = fs.readFileSync(path.join(repoRoot, "shared", "cloud", "ota.ts"), "utf8");
  const runtimeMatch = /export const OTA_RUNTIME_VERSION = '([^']+)'/.exec(src);
  const pubKeyMatch = /export const OTA_PUBLIC_KEY_SPKI_B64 =\s*'([^']+)'/.exec(src);
  if (!runtimeMatch || !pubKeyMatch) {
    throw new Error("withHeituzOta: failed to read OTA constants from shared/cloud/ota.ts");
  }
  const brandSrc = fs.readFileSync(path.join(repoRoot, "ui", "src", "lib", "brandMarkPath.ts"), "utf8");
  const brandMatch = /export const BRAND_MARK_PATH =\s*"([^"]+)"/.exec(brandSrc);
  if (!brandMatch) {
    throw new Error("withHeituzOta: failed to read BRAND_MARK_PATH from ui/src/lib/brandMarkPath.ts");
  }
  const cloudUrl = (process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL || DEFAULT_CLOUD_URL).replace(/\/+$/, "");
  return {
    runtimeVersion: runtimeMatch[1],
    publicKeySpkiB64: pubKeyMatch[1],
    brandMarkPath: brandMatch[1],
    cloudUrl,
  };
}

function resolveAndroidPackage(config) {
  return (config && config.android && config.android.package) || "com.heituz.engineharness";
}

function resolveIosProjectName(config, modRequest) {
  return (
    (modRequest && modRequest.projectName) ||
    String((config && config.name) || "HeiTuzEngineHarness").replace(/[^A-Za-z0-9]/g, "") ||
    "HeiTuzEngineHarness"
  );
}

function buildKotlinOtaSource({ runtimeVersion, publicKeySpkiB64, cloudUrl, androidPackage = "com.heituz.engineharness" }) {
  return `package ${androidPackage}

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

internal object HeituzOta {
  private const val RUNTIME_VERSION = "${runtimeVersion}"
  private const val PUBLIC_KEY_SPKI_B64 = "${publicKeySpkiB64}"
  private const val CLOUD_URL = "${cloudUrl}"
  private const val MAX_BUNDLE_BYTES = 32 * 1024 * 1024
  private const val MAX_UNCONFIRMED_BOOTS = 2

  @Volatile
  var checkedThisProcess: Boolean = false

  private fun rootDir(context: Context): File = File(context.filesDir, "heituz-ota")
  private fun bundlesDir(context: Context): File = File(rootDir(context), "bundles")
  private fun activeFile(context: Context): File = File(rootDir(context), "active.json")
  private fun bootOkFile(context: Context): File = File(rootDir(context), "boot-ok.json")
  private fun currentBootFile(context: Context): File = File(rootDir(context), "current-boot.json")
  private fun blockedFile(context: Context): File = File(rootDir(context), "blocked.json")
  private fun stagedFile(context: Context): File = File(rootDir(context), "staged-update.json")

  private fun readJson(file: File): JSONObject? =
    try { if (file.isFile) JSONObject(file.readText(Charsets.UTF_8)) else null } catch (_: Throwable) { null }

  private fun writeJsonAtomic(file: File, json: String) {
    file.parentFile?.mkdirs()
    val tmp = File(file.parentFile, file.name + ".tmp")
    tmp.writeText(json, Charsets.UTF_8)
    if (!tmp.renameTo(file)) {
      file.writeText(json, Charsets.UTF_8)
      tmp.delete()
    }
  }

  private fun readBlocked(context: Context): MutableSet<String> {
    val set = mutableSetOf<String>()
    try {
      val f = blockedFile(context)
      if (f.isFile) {
        val arr = JSONArray(f.readText(Charsets.UTF_8))
        for (i in 0 until arr.length()) {
          val id = arr.optString(i, "")
          if (id.isNotEmpty()) set.add(id)
        }
      }
    } catch (_: Throwable) {}
    return set
  }

  private fun writeBlocked(context: Context, blocked: Set<String>) {
    val arr = JSONArray()
    blocked.forEach { arr.put(it) }
    writeJsonAtomic(blockedFile(context), arr.toString())
  }

  private fun apkLastUpdateTime(context: Context): Long =
    try { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime } catch (_: Throwable) { 0L }

  private fun parseIsoMs(iso: String): Long {
    for (pattern in listOf("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "yyyy-MM-dd'T'HH:mm:ss'Z'")) {
      try {
        val sdf = SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        val parsed = sdf.parse(iso)
        if (parsed != null) return parsed.time
      } catch (_: Throwable) {}
    }
    return 0L
  }

  fun resolveBundlePath(context: Context): String? {
    if (BuildConfig.DEBUG) return null
    val active = readJson(activeFile(context)) ?: run {
      currentBootFile(context).delete()
      return null
    }
    val runtime = active.optString("runtimeVersion", "")
    val bundleId = active.optString("bundleId", "")
    val sha256 = active.optString("sha256", "")
    val refTime = active.optLong("publishedAtMs", active.optLong("installedAt", 0L))
    val bundleFile = File(bundlesDir(context), "$sha256.hbc")
    val blocked = readBlocked(context)

    if (runtime != RUNTIME_VERSION || bundleId.isEmpty() || sha256.length != 64 || !bundleFile.isFile || blocked.contains(bundleId)) {
      activeFile(context).delete()
      currentBootFile(context).delete()
      return null
    }

    if (refTime <= 0L || apkLastUpdateTime(context) >= refTime) {
      activeFile(context).delete()
      currentBootFile(context).delete()
      stagedFile(context).delete()
      return null
    }

    var confirmed = active.optBoolean("confirmed", false)
    var bootAttempts = active.optInt("bootAttempts", 0)
    val bootOk = readJson(bootOkFile(context))
    if (bootOk != null && bootOk.optString("bundleId", "") == bundleId) {
      confirmed = true
      bootAttempts = 0
      active.put("confirmed", true)
      active.put("bootAttempts", 0)
      writeJsonAtomic(activeFile(context), active.toString())
    }

    if (!confirmed) {
      if (bootAttempts >= MAX_UNCONFIRMED_BOOTS) {
        blocked.add(bundleId)
        writeBlocked(context, blocked)
        activeFile(context).delete()
        currentBootFile(context).delete()
        stagedFile(context).delete()
        bundleFile.delete()
        return null
      }
      active.put("bootAttempts", bootAttempts + 1)
      writeJsonAtomic(activeFile(context), active.toString())
    }

    val current = JSONObject()
      .put("bundleId", bundleId)
      .put("runtimeVersion", RUNTIME_VERSION)
      .put("sha256", sha256)
    writeJsonAtomic(currentBootFile(context), current.toString())
    return bundleFile.absolutePath
  }

  private fun verifySignature(canonical: String, signatureB64: String): Boolean =
    try {
      val pubBytes = Base64.decode(PUBLIC_KEY_SPKI_B64, Base64.DEFAULT)
      val sigBytes = Base64.decode(signatureB64, Base64.DEFAULT)
      val pubKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(pubBytes))
      val verifier = Signature.getInstance("SHA256withECDSA")
      verifier.initVerify(pubKey)
      verifier.update(canonical.toByteArray(Charsets.UTF_8))
      verifier.verify(sigBytes)
    } catch (_: Throwable) {
      false
    }

  private fun sha256Hex(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buf = ByteArray(16 * 1024)
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        digest.update(buf, 0, n)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  fun checkAndStageSync(
    context: Context,
    manifestTimeoutMs: Int = 2500,
    downloadTimeoutMs: Int = 12000,
    onStatus: ((String) -> Unit)? = null,
  ): Boolean {
    if (BuildConfig.DEBUG || CLOUD_URL.isEmpty()) {
      checkedThisProcess = true
      return false
    }
    val appContext = context.applicationContext
    try {
      val manifestConn = (URL("$CLOUD_URL/v1/ota/android/manifest.json").openConnection() as HttpURLConnection).apply {
        connectTimeout = manifestTimeoutMs
        readTimeout = manifestTimeoutMs
        setRequestProperty("Cache-Control", "no-store")
      }
      val code = manifestConn.responseCode
      if (code != 200) {
        manifestConn.disconnect()
        return false
      }
      val body = manifestConn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
      manifestConn.disconnect()

      val manifest = JSONObject(body)
      if (manifest.optString("schema") != "heituz.ota.v1") return false
      if (manifest.optString("platform") != "android") return false
      val runtime = manifest.optString("runtimeVersion")
      if (runtime != RUNTIME_VERSION) return false
      val bundleId = manifest.optString("bundleId")
      val sha256 = manifest.optString("sha256")
      val size = manifest.optInt("size", -1)
      val bundlePath = manifest.optString("bundlePath")
      val publishedAt = manifest.optString("publishedAt")
      val signature = manifest.optString("signature")
      val notes = manifest.optString("notes", "")
      if (bundleId.isEmpty() || sha256.length != 64 || size <= 0 || size > MAX_BUNDLE_BYTES) return false
      if (!bundlePath.startsWith("/v1/ota/android/bundles/")) return false

      val active = readJson(activeFile(appContext))
      if (active != null && active.optString("bundleId") == bundleId) return false
      if (readBlocked(appContext).contains(bundleId)) return false

      val publishedAtMs = parseIsoMs(publishedAt)
      if (publishedAtMs <= 0L || publishedAtMs <= apkLastUpdateTime(appContext)) return false

      val canonical = listOf("heituz-ota-v1", "android", runtime, bundleId, sha256, size.toString(), publishedAt).joinToString("\\n")
      if (!verifySignature(canonical, signature)) return false

      onStatus?.invoke("업데이트 적용 중")

      val dir = bundlesDir(appContext)
      dir.mkdirs()
      val target = File(dir, "$sha256.hbc")
      val tmp = File(dir, "$sha256.hbc.tmp")
      val bundleConn = (URL("$CLOUD_URL$bundlePath").openConnection() as HttpURLConnection).apply {
        connectTimeout = manifestTimeoutMs
        readTimeout = downloadTimeoutMs
      }
      if (bundleConn.responseCode != 200) {
        bundleConn.disconnect()
        return false
      }
      var total = 0
      bundleConn.inputStream.use { input ->
        FileOutputStream(tmp).use { output ->
          val buf = ByteArray(16 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            total += n
            if (total > MAX_BUNDLE_BYTES) {
              tmp.delete()
              bundleConn.disconnect()
              return false
            }
            output.write(buf, 0, n)
          }
        }
      }
      bundleConn.disconnect()

      if (total != size || sha256Hex(tmp) != sha256) {
        tmp.delete()
        return false
      }
      if (!tmp.renameTo(target)) {
        tmp.copyTo(target, overwrite = true)
        tmp.delete()
      }

      val now = System.currentTimeMillis()
      val nextActive = JSONObject()
        .put("runtimeVersion", RUNTIME_VERSION)
        .put("bundleId", bundleId)
        .put("sha256", sha256)
        .put("publishedAtMs", publishedAtMs)
        .put("installedAt", now)
        .put("confirmed", false)
        .put("bootAttempts", 0)
      writeJsonAtomic(activeFile(appContext), nextActive.toString())
      stagedFile(appContext).delete()

      dir.listFiles()?.forEach { f ->
        if (f.name.endsWith(".hbc") && f.name != "$sha256.hbc") {
          f.delete()
        }
      }
      return true
    } catch (_: Throwable) {
      return false
    } finally {
      checkedThisProcess = true
    }
  }

  fun checkInBackground(context: Context) {
    if (BuildConfig.DEBUG || CLOUD_URL.isEmpty() || checkedThisProcess) return
    val appContext = context.applicationContext
    val worker = Thread {
      try {
        Thread.sleep(2500L)
        if (!checkedThisProcess) checkAndStageSync(appContext, 8000, 25000)
      } catch (_: Throwable) {}
    }
    worker.isDaemon = true
    worker.name = "heituz-ota-check"
    worker.start()
  }
}
`;
}

function buildKotlinSplashActivitySource({ brandMarkPath, androidPackage = "com.heituz.engineharness" }) {
  return `package ${androidPackage}

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.PathParser
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat

/** 첫 실행 시 토끼 스플래시와 함께 최신 OTA 번들을 먼저 적용한 뒤 MainActivity로 바로 진입한다. */
class HeituzSplashActivity : Activity() {
  private companion object {
    const val BRAND_PATH = "${brandMarkPath}"
    const val MIN_SETTLE_MS = 450L
  }

  @Volatile
  private var launchedMain = false

  private fun dp(value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, resources.displayMetrics).toInt()

  private class RabbitMarkView(
    activity: Activity,
    private val tintColor: Int,
  ) : View(activity) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      color = tintColor
    }
    private val sourcePath: Path = PathParser.createPathFromPathData(BRAND_PATH).apply {
      fillType = Path.FillType.EVEN_ODD
    }
    private val drawPath = Path()
    private val matrix = Matrix()

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val scale = minOf(width, height) / 120f
      matrix.reset()
      matrix.setScale(scale, scale)
      sourcePath.transform(matrix, drawPath)
      drawPath.fillType = Path.FillType.EVEN_ODD
      canvas.drawPath(drawPath, paint)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (HeituzOta.checkedThisProcess) {
      enterMain()
      return
    }

    val isDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val bgColor = if (isDark) Color.parseColor("#090909") else Color.parseColor("#FFFFFF")
    val inkColor = if (isDark) Color.parseColor("#F7F7F5") else Color.parseColor("#0D0D0D")
    val mutedColor = if (isDark) Color.parseColor("#8F8E89") else Color.parseColor("#73726E")
    val trackColor = if (isDark) Color.parseColor("#262624") else Color.parseColor("#E6E6E2")

    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.decorView.setBackgroundColor(bgColor)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = !isDark
      isAppearanceLightNavigationBars = !isDark
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isStatusBarContrastEnforced = false
      window.isNavigationBarContrastEnforced = false
    }

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(bgColor)
    }

    val rabbitSize = dp(86f)
    val rabbitView = RabbitMarkView(this, inkColor).apply {
      layoutParams = LinearLayout.LayoutParams(rabbitSize, rabbitSize)
    }
    ObjectAnimator.ofFloat(rabbitView, View.ALPHA, 0.72f, 1.0f).apply {
      duration = 1100L
      repeatCount = ValueAnimator.INFINITE
      repeatMode = ValueAnimator.REVERSE
      interpolator = AccelerateDecelerateInterpolator()
      start()
    }

    val brandLabel = TextView(this).apply {
      text = "HEITUZ"
      setTextColor(inkColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      letterSpacing = 0.28f
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = dp(20f) }
    }

    val trackWidth = dp(128f)
    val barWidth = dp(44f)
    val track = FrameLayout(this).apply {
      setBackgroundColor(trackColor)
      clipChildren = true
      layoutParams = LinearLayout.LayoutParams(trackWidth, dp(1.5f).coerceAtLeast(2)).apply {
        topMargin = dp(28f)
      }
    }
    val bar = View(this).apply {
      setBackgroundColor(inkColor)
      layoutParams = FrameLayout.LayoutParams(barWidth, FrameLayout.LayoutParams.MATCH_PARENT)
    }
    track.addView(bar)
    ObjectAnimator.ofFloat(bar, View.TRANSLATION_X, -barWidth.toFloat(), trackWidth.toFloat()).apply {
      duration = 1350L
      repeatCount = ValueAnimator.INFINITE
      interpolator = AccelerateDecelerateInterpolator()
      start()
    }

    val statusLabel = TextView(this).apply {
      text = "최신 버전 확인 중"
      setTextColor(mutedColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      letterSpacing = 0.06f
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = dp(14f) }
    }

    root.addView(rabbitView)
    root.addView(brandLabel)
    root.addView(track)
    root.addView(statusLabel)
    setContentView(root)

    val startedAt = SystemClock.elapsedRealtime()
    val worker = Thread {
      HeituzOta.checkAndStageSync(applicationContext, 2500, 12000) { nextStatus ->
        runOnUiThread { statusLabel.text = nextStatus }
      }
      val elapsed = SystemClock.elapsedRealtime() - startedAt
      val remaining = MIN_SETTLE_MS - elapsed
      if (remaining > 0L) {
        try { Thread.sleep(remaining) } catch (_: Throwable) {}
      }
      runOnUiThread { enterMain() }
    }
    worker.isDaemon = true
    worker.name = "heituz-ota-boot"
    worker.start()
  }

  private fun enterMain() {
    if (launchedMain || isFinishing) return
    launchedMain = true
    val next = Intent(this, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION)
    }
    startActivity(next)
    @Suppress("DEPRECATION")
    overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out)
    finish()
  }
}
`;
}

function buildSwiftOtaBlock({ runtimeVersion, publicKeySpkiB64, cloudUrl }) {
  return `// BEGIN heituz-ota-impl
internal enum HeituzOta {
  private static let runtimeVersion = "${runtimeVersion}"
  private static let publicKeySpkiB64 = "${publicKeySpkiB64}"
  private static let cloudUrl = "${cloudUrl}"
  private static let maxBundleBytes = 32 * 1024 * 1024
  private static let maxUnconfirmedBoots = 2

  static var checkedThisProcess = false

  private static var rootDir: URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    return docs.appendingPathComponent("heituz-ota", isDirectory: true)
  }
  private static var bundlesDir: URL { rootDir.appendingPathComponent("bundles", isDirectory: true) }
  private static var activeFile: URL { rootDir.appendingPathComponent("active.json") }
  private static var bootOkFile: URL { rootDir.appendingPathComponent("boot-ok.json") }
  private static var currentBootFile: URL { rootDir.appendingPathComponent("current-boot.json") }
  private static var blockedFile: URL { rootDir.appendingPathComponent("blocked.json") }
  private static var stagedFile: URL { rootDir.appendingPathComponent("staged-update.json") }

  private static func readDict(_ url: URL) -> [String: Any]? {
    guard let data = try? Data(contentsOf: url),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return obj
  }

  private static func writeJson(_ url: URL, object: Any) {
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    try? data.write(to: url, options: .atomic)
  }

  private static func readBlocked() -> Set<String> {
    guard let data = try? Data(contentsOf: blockedFile),
          let arr = try? JSONSerialization.jsonObject(with: data) as? [String] else { return [] }
    return Set(arr)
  }

  private static func binaryModMs() -> Int64 {
    guard let exe = Bundle.main.executableURL,
          let values = try? exe.resourceValues(forKeys: [.contentModificationDateKey]),
          let date = values.contentModificationDate else { return 0 }
    return Int64(date.timeIntervalSince1970 * 1000.0)
  }

  private static func parseIsoMs(_ iso: String) -> Int64 {
    let f1 = ISO8601DateFormatter()
    f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f1.date(from: iso) { return Int64(d.timeIntervalSince1970 * 1000.0) }
    let f2 = ISO8601DateFormatter()
    f2.formatOptions = [.withInternetDateTime]
    if let d = f2.date(from: iso) { return Int64(d.timeIntervalSince1970 * 1000.0) }
    return 0
  }

  static func resolveBundleURL() -> URL? {
#if DEBUG
    return nil
#else
    guard var active = readDict(activeFile) else {
      try? FileManager.default.removeItem(at: currentBootFile)
      return nil
    }
    let runtime = active["runtimeVersion"] as? String ?? ""
    let bundleId = active["bundleId"] as? String ?? ""
    let sha256 = active["sha256"] as? String ?? ""
    let installedAt = (active["installedAt"] as? NSNumber)?.int64Value ?? 0
    let refTime = (active["publishedAtMs"] as? NSNumber)?.int64Value ?? installedAt
    let bundleUrl = bundlesDir.appendingPathComponent("\\(sha256).hbc")
    var blocked = readBlocked()

    if runtime != runtimeVersion || bundleId.isEmpty || sha256.count != 64 || !FileManager.default.fileExists(atPath: bundleUrl.path) || blocked.contains(bundleId) {
      try? FileManager.default.removeItem(at: activeFile)
      try? FileManager.default.removeItem(at: currentBootFile)
      return nil
    }

    if refTime <= 0 || binaryModMs() >= refTime {
      try? FileManager.default.removeItem(at: activeFile)
      try? FileManager.default.removeItem(at: currentBootFile)
      try? FileManager.default.removeItem(at: stagedFile)
      return nil
    }

    var confirmed = active["confirmed"] as? Bool ?? false
    var bootAttempts = (active["bootAttempts"] as? NSNumber)?.intValue ?? 0
    if let bootOk = readDict(bootOkFile), (bootOk["bundleId"] as? String) == bundleId {
      confirmed = true
      bootAttempts = 0
      active["confirmed"] = true
      active["bootAttempts"] = 0
      writeJson(activeFile, object: active)
    }

    if !confirmed {
      if bootAttempts >= maxUnconfirmedBoots {
        blocked.insert(bundleId)
        writeJson(blockedFile, object: Array(blocked))
        try? FileManager.default.removeItem(at: activeFile)
        try? FileManager.default.removeItem(at: currentBootFile)
        try? FileManager.default.removeItem(at: stagedFile)
        try? FileManager.default.removeItem(at: bundleUrl)
        return nil
      }
      active["bootAttempts"] = bootAttempts + 1
      writeJson(activeFile, object: active)
    }

    writeJson(currentBootFile, object: [
      "bundleId": bundleId,
      "runtimeVersion": runtimeVersion,
      "sha256": sha256,
    ])
    return bundleUrl
#endif
  }

  private static func verifySignature(canonical: String, signatureB64: String) -> Bool {
    guard let pubData = Data(base64Encoded: publicKeySpkiB64),
          let sigData = Data(base64Encoded: signatureB64),
          let pubKey = try? P256.Signing.PublicKey(derRepresentation: pubData),
          let sig = try? P256.Signing.ECDSASignature(derRepresentation: sigData) else {
      return false
    }
    return pubKey.isValidSignature(sig, for: Data(canonical.utf8))
  }

  private static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  static func checkAndStageBeforeBoot(
    manifestTimeout: TimeInterval = 3.0,
    downloadTimeout: TimeInterval = 12.0,
    onStatus: @escaping (String) -> Void,
    completion: @escaping () -> Void
  ) {
#if DEBUG
    checkedThisProcess = true
    DispatchQueue.main.async { completion() }
    return
#else
    guard !cloudUrl.isEmpty, let manifestURL = URL(string: "\\(cloudUrl)/v1/ota/ios/manifest.json") else {
      checkedThisProcess = true
      DispatchQueue.main.async { completion() }
      return
    }
    let lock = NSLock()
    var finished = false
    let finishOnce: () -> Void = {
      lock.lock()
      let shouldFinish = !finished
      finished = true
      lock.unlock()
      if shouldFinish {
        checkedThisProcess = true
        DispatchQueue.main.async { completion() }
      }
    }

    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + manifestTimeout + downloadTimeout + 1.0) {
      finishOnce()
    }

    var req = URLRequest(url: manifestURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: manifestTimeout)
    req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    URLSession.shared.dataTask(with: req) { data, response, _ in
      guard let http = response as? HTTPURLResponse, http.statusCode == 200,
            let data = data,
            let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            (manifest["schema"] as? String) == "heituz.ota.v1",
            (manifest["platform"] as? String) == "ios",
            let runtime = manifest["runtimeVersion"] as? String, runtime == runtimeVersion,
            let bundleId = manifest["bundleId"] as? String, !bundleId.isEmpty,
            let sha256 = manifest["sha256"] as? String, sha256.count == 64,
            let size = (manifest["size"] as? NSNumber)?.intValue, size > 0, size <= maxBundleBytes,
            let bundlePath = manifest["bundlePath"] as? String, bundlePath.hasPrefix("/v1/ota/ios/bundles/"),
            let publishedAt = manifest["publishedAt"] as? String,
            let signature = manifest["signature"] as? String else {
        finishOnce()
        return
      }
      let notes = manifest["notes"] as? String ?? ""

      if let active = readDict(activeFile), (active["bundleId"] as? String) == bundleId {
        finishOnce()
        return
      }
      if readBlocked().contains(bundleId) {
        finishOnce()
        return
      }

      let publishedAtMs = parseIsoMs(publishedAt)
      if publishedAtMs <= 0 || publishedAtMs <= binaryModMs() {
        finishOnce()
        return
      }

      let canonical = ["heituz-ota-v1", "ios", runtime, bundleId, sha256, String(size), publishedAt].joined(separator: "\\n")
      guard verifySignature(canonical: canonical, signatureB64: signature),
            let bundleURL = URL(string: "\\(cloudUrl)\\(bundlePath)") else {
        finishOnce()
        return
      }

      DispatchQueue.main.async { onStatus("업데이트 적용 중") }

      let dlReq = URLRequest(url: bundleURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: downloadTimeout)
      URLSession.shared.dataTask(with: dlReq) { bundleData, dlResp, _ in
        defer { finishOnce() }
        guard let dlHttp = dlResp as? HTTPURLResponse, dlHttp.statusCode == 200,
              let bundleData = bundleData,
              bundleData.count == size,
              sha256Hex(bundleData) == sha256 else { return }
        try? FileManager.default.createDirectory(at: bundlesDir, withIntermediateDirectories: true)
        let target = bundlesDir.appendingPathComponent("\\(sha256).hbc")
        do {
          try bundleData.write(to: target, options: .atomic)
        } catch { return }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        writeJson(activeFile, object: [
          "runtimeVersion": runtimeVersion,
          "bundleId": bundleId,
          "sha256": sha256,
          "publishedAtMs": publishedAtMs,
          "installedAt": nowMs,
          "confirmed": false,
          "bootAttempts": 0,
        ])
        try? FileManager.default.removeItem(at: stagedFile)
        if let files = try? FileManager.default.contentsOfDirectory(at: bundlesDir, includingPropertiesForKeys: nil) {
          for f in files where f.pathExtension == "hbc" && f.lastPathComponent != "\\(sha256).hbc" {
            try? FileManager.default.removeItem(at: f)
          }
        }
      }.resume()
    }.resume()
#endif
  }

  static func checkInBackground() {
    if checkedThisProcess { return }
    checkAndStageBeforeBoot(manifestTimeout: 8.0, downloadTimeout: 25.0, onStatus: { _ in }, completion: {})
  }
}
// END heituz-ota-impl`;
}

function buildSwiftSceneDelegateSource({ brandMarkPath }) {
  return `internal import Expo
import UIKit

@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
#if DEBUG
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    return
#else
    guard let windowScene = scene as? UIWindowScene,
          !HeituzOta.checkedThisProcess,
          let appDelegate = UIApplication.shared.delegate as? ExpoAppDelegate,
          let provider = appDelegate as? ExpoReactNativeFactoryProvider,
          let factory = provider.reactNativeFactory else {
      super.scene(scene, willConnectTo: session, options: connectionOptions)
      return
    }

    let savedUrl = connectionOptions.urlContexts.first?.url
    let savedActivity = connectionOptions.userActivities.first {
      $0.activityType == NSUserActivityTypeBrowsingWeb
    }

    let splashVC = HeituzSplashViewController()
    let window = UIWindow(windowScene: windowScene)
    window.rootViewController = splashVC
    self.window = window
    provider.window = window
    window.makeKeyAndVisible()

    let startedAt = Date()
    HeituzOta.checkAndStageBeforeBoot(
      manifestTimeout: 3.0,
      downloadTimeout: 12.0,
      onStatus: { text in
        splashVC.updateStatus(text)
      },
      completion: { [weak self] in
        guard let self = self else { return }
        let elapsed = Date().timeIntervalSince(startedAt)
        let delay = max(0.0, 0.45 - elapsed)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
          var launchOpts: [UIApplication.LaunchOptionsKey: Any] = [:]
          if let url = savedUrl {
            launchOpts[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsURLKey")] = url
          }
          if let activity = savedActivity {
            launchOpts[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsUserActivityDictionaryKey")] = [
              "UIApplicationLaunchOptionsUserActivityTypeKey": activity.activityType,
              "UIApplicationLaunchOptionsUserActivityKey": activity,
            ]
          }
          factory.startReactNative(
            withModuleName: provider.reactNativeFactoryModuleName,
            in: window,
            initialProperties: self.initialProperties,
            launchOptions: launchOpts.isEmpty ? nil : launchOpts
          )
          window.makeKeyAndVisible()
          UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve, animations: nil)
        }
      }
    )
#endif
  }
}

private final class HeituzSplashViewController: UIViewController {
  private static let brandPathData = "${brandMarkPath}"

  private let rabbitContainer = UIView()
  private let rabbitLayer = CAShapeLayer()
  private let brandLabel = UILabel()
  private let trackView = UIView()
  private let barView = UIView()
  private let statusLabel = UILabel()

  private var inkColor: UIColor {
    UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.969, green: 0.969, blue: 0.961, alpha: 1) : UIColor(red: 0.051, green: 0.051, blue: 0.051, alpha: 1) }
  }
  private var bgColor: UIColor {
    UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.035, green: 0.035, blue: 0.035, alpha: 1) : .white }
  }
  private var mutedColor: UIColor {
    UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.561, green: 0.557, blue: 0.537, alpha: 1) : UIColor(red: 0.451, green: 0.447, blue: 0.431, alpha: 1) }
  }
  private var trackColor: UIColor {
    UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.149, green: 0.149, blue: 0.141, alpha: 1) : UIColor(red: 0.902, green: 0.902, blue: 0.886, alpha: 1) }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = bgColor

    let stack = UIStackView()
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 0
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)

    rabbitContainer.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      rabbitContainer.widthAnchor.constraint(equalToConstant: 86),
      rabbitContainer.heightAnchor.constraint(equalToConstant: 86),
    ])
    rabbitLayer.path = Self.buildRabbitPath(size: 86)
    rabbitLayer.fillRule = .evenOdd
    rabbitLayer.fillColor = inkColor.resolvedColor(with: traitCollection).cgColor
    rabbitContainer.layer.addSublayer(rabbitLayer)

    let pulse = CABasicAnimation(keyPath: "opacity")
    pulse.fromValue = 0.72
    pulse.toValue = 1.0
    pulse.duration = 1.1
    pulse.autoreverses = true
    pulse.repeatCount = .infinity
    pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    rabbitContainer.layer.add(pulse, forKey: "heituz-breathe")

    brandLabel.attributedText = NSAttributedString(
      string: "HEITUZ",
      attributes: [
        .font: UIFont.systemFont(ofSize: 14, weight: .medium),
        .kern: 5.0,
        .foregroundColor: inkColor,
      ]
    )

    trackView.backgroundColor = trackColor
    trackView.clipsToBounds = true
    trackView.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      trackView.widthAnchor.constraint(equalToConstant: 128),
      trackView.heightAnchor.constraint(equalToConstant: 1.5),
    ])
    barView.backgroundColor = inkColor
    barView.frame = CGRect(x: -44, y: 0, width: 44, height: 1.5)
    trackView.addSubview(barView)

    let glide = CABasicAnimation(keyPath: "position.x")
    glide.fromValue = -22.0
    glide.toValue = 150.0
    glide.duration = 1.35
    glide.repeatCount = .infinity
    glide.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    barView.layer.add(glide, forKey: "heituz-rail")

    statusLabel.text = "최신 버전 확인 중"
    statusLabel.font = UIFont.systemFont(ofSize: 12, weight: .regular)
    statusLabel.textColor = mutedColor

    stack.addArrangedSubview(rabbitContainer)
    stack.setCustomSpacing(20, after: rabbitContainer)
    stack.addArrangedSubview(brandLabel)
    stack.setCustomSpacing(28, after: brandLabel)
    stack.addArrangedSubview(trackView)
    stack.setCustomSpacing(14, after: trackView)
    stack.addArrangedSubview(statusLabel)

    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    rabbitLayer.fillColor = inkColor.resolvedColor(with: traitCollection).cgColor
  }

  func updateStatus(_ text: String) {
    statusLabel.text = text
  }

  private static func buildRabbitPath(size: CGFloat) -> CGPath {
    let path = CGMutablePath()
    let scale = size / 120.0
    let scanner = Scanner(string: brandPathData)
    scanner.charactersToBeSkipped = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ","))
    var cmd: Character = "M"
    while !scanner.isAtEnd {
      if let ch = scanner.scanCharacter() {
        if ch == "M" || ch == "C" || ch == "Z" {
          cmd = ch
          if cmd == "Z" {
            path.closeSubpath()
            continue
          }
        } else {
          scanner.currentIndex = brandPathData.index(before: scanner.currentIndex)
        }
      }
      if cmd == "M" {
        if let x = scanner.scanDouble(), let y = scanner.scanDouble() {
          path.move(to: CGPoint(x: CGFloat(x) * scale, y: CGFloat(y) * scale))
        } else { break }
      } else if cmd == "C" {
        if let x1 = scanner.scanDouble(), let y1 = scanner.scanDouble(),
           let x2 = scanner.scanDouble(), let y2 = scanner.scanDouble(),
           let x = scanner.scanDouble(), let y = scanner.scanDouble() {
          path.addCurve(
            to: CGPoint(x: CGFloat(x) * scale, y: CGFloat(y) * scale),
            control1: CGPoint(x: CGFloat(x1) * scale, y: CGFloat(y1) * scale),
            control2: CGPoint(x: CGFloat(x2) * scale, y: CGFloat(y2) * scale)
          )
        } else { break }
      } else {
        break
      }
    }
    return path
  }
}
`;
}

function patchAndroidManifestObject(manifest) {
  const app = manifest.application?.[0];
  if (!app || !Array.isArray(app.activity)) return manifest;
  const mainActivity = app.activity.find((a) => a.$?.["android:name"] === ".MainActivity");
  if (mainActivity && Array.isArray(mainActivity["intent-filter"])) {
    mainActivity["intent-filter"] = mainActivity["intent-filter"].filter((filter) => {
      const hasMain = filter.action?.some((a) => a.$?.["android:name"] === "android.intent.action.MAIN");
      const hasLauncher = filter.category?.some((c) => c.$?.["android:name"] === "android.intent.category.LAUNCHER");
      return !(hasMain && hasLauncher);
    });
  }
  const hasSplash = app.activity.some((a) => a.$?.["android:name"] === ".HeituzSplashActivity");
  if (!hasSplash) {
    app.activity.unshift({
      $: {
        "android:name": ".HeituzSplashActivity",
        "android:theme": "@style/AppTheme",
        "android:exported": "true",
        "android:noHistory": "true",
        "android:screenOrientation": "unspecified",
      },
      "intent-filter": [
        {
          action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
          category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
        },
      ],
    });
  }
  return manifest;
}

function withAndroidOta(config, otaConfig) {
  const androidPackage = resolveAndroidPackage(config);
  config = withDangerousMod(config, [
    "android",
    (inner) => {
      const pkgDir = path.join(
        inner.modRequest.platformProjectRoot,
        "app/src/main/java",
        ...androidPackage.split("."),
      );
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "HeituzOta.kt"), buildKotlinOtaSource({ ...otaConfig, androidPackage }), "utf8");
      fs.writeFileSync(path.join(pkgDir, "HeituzSplashActivity.kt"), buildKotlinSplashActivitySource({ ...otaConfig, androidPackage }), "utf8");
      return inner;
    },
  ]);

  config = withAndroidManifest(config, (inner) => {
    patchAndroidManifestObject(inner.modResults.manifest);
    return inner;
  });

  return withMainApplication(config, (inner) => {
    let src = inner.modResults.contents;
    if (!src.includes("jsBundleFilePath = HeituzOta.resolveBundlePath")) {
      const anchor = "context = applicationContext,";
      if (!src.includes(anchor)) {
        throw new Error("withHeituzOta: MainApplication.kt missing context = applicationContext anchor");
      }
      src = src.replace(
        anchor,
        `${anchor}\n      jsBundleFilePath = HeituzOta.resolveBundlePath(applicationContext),`,
      );
    }
    src = src.replace(/\s*HeituzOta\.checkInBackground\(this\)\n/, "\n");
    inner.modResults.contents = src;
    return inner;
  });
}

function withIosOta(config, otaConfig) {
  config = withDangerousMod(config, [
    "ios",
    (inner) => {
      const projectName = resolveIosProjectName(config, inner.modRequest);
      const sceneTarget = path.join(
        inner.modRequest.platformProjectRoot,
        projectName,
        "SceneDelegate.swift",
      );
      fs.writeFileSync(sceneTarget, buildSwiftSceneDelegateSource(otaConfig), "utf8");
      return inner;
    },
  ]);

  return withAppDelegate(config, (inner) => {
    let src = inner.modResults.contents;
    if (!src.includes("import CryptoKit")) {
      src = `import CryptoKit\n${src}`;
    }
    if (!src.includes("HeituzOta.resolveBundleURL()")) {
      const bundleAnchor = 'return Bundle.main.url(forResource: "main", withExtension: "jsbundle")';
      if (!src.includes(bundleAnchor)) {
        throw new Error("withHeituzOta: AppDelegate.swift missing bundleURL anchor");
      }
      src = src.replace(
        bundleAnchor,
        `return HeituzOta.resolveBundleURL() ?? Bundle.main.url(forResource: "main", withExtension: "jsbundle")`,
      );
    }
    const implBlock = buildSwiftOtaBlock(otaConfig);
    const begin = "// BEGIN heituz-ota-impl";
    const end = "// END heituz-ota-impl";
    if (src.includes(begin) && src.includes(end)) {
      const s = src.indexOf(begin);
      const e = src.indexOf(end) + end.length;
      src = `${src.slice(0, s)}${implBlock}${src.slice(e)}`;
    } else {
      src = `${src.trimEnd()}\n\n${implBlock}\n`;
    }
    inner.modResults.contents = src;
    return inner;
  });
}

function withHeituzOta(config) {
  const otaConfig = readOtaConstants();
  config = withAndroidOta(config, otaConfig);
  config = withIosOta(config, otaConfig);
  return config;
}

withHeituzOta._internal = {
  readOtaConstants,
  resolveAndroidPackage,
  resolveIosProjectName,
  buildKotlinOtaSource,
  buildKotlinSplashActivitySource,
  buildSwiftOtaBlock,
  buildSwiftSceneDelegateSource,
};

module.exports = withHeituzOta;
