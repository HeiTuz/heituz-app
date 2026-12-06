package com.heituz.auth

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import com.heituz.photo.HeituzPhotoLibrary
import com.heituz.photo.HeituzPhotoPermissions
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

object HeituzCloudAuth {
  private const val HTTP_TIMEOUT_MS = 15_000
  private const val LOOPBACK_TIMEOUT_MS = 180_000
  private const val RETURN_CANCEL_GRACE_MS = 2_000L
  private const val CLIENT_READ_TIMEOUT_MS = 5_000
  private const val MAX_HEADER_LINES = 64
  private const val EXTRA_CUSTOM_TABS_SESSION = "android.support.customtabs.extra.SESSION"
  private const val EXTRA_CUSTOM_TABS_TITLE_VISIBILITY = "android.support.customtabs.extra.TITLE_VISIBILITY"
  private const val AUTH_RETURN_URI = "heituz://auth-return"

  private val initialized = AtomicBoolean(false)
  private val busy = AtomicBoolean(false)
  private val secureRandom = SecureRandom()

  @Volatile private var appContext: Context? = null
  @Volatile private var application: Application? = null

  private data class CallbackResult(val code: String, val state: String)

  @JvmStatic
  fun init(app: Application) {
    if (!initialized.compareAndSet(false, true)) return
    application = app
    appContext = app.applicationContext
    HeituzPhotoLibrary.init(app)
  }

  @JvmStatic
  fun loginGoogle(cloudBaseUrl: String): String {
    val ctx = appContext ?: throw IllegalStateException("HeituzCloudAuth가 초기화되지 않았어요.")
    if (!busy.compareAndSet(false, true)) {
      throw IllegalStateException("이미 로그인을 진행하고 있어요.")
    }
    var serverSocket: ServerSocket? = null
    try {
      val base = normalizeBaseUrl(cloudBaseUrl)
      val verifierBytes = ByteArray(32).also { secureRandom.nextBytes(it) }
      val codeVerifier = base64UrlNoPad(verifierBytes)
      val digest = MessageDigest.getInstance("SHA-256").digest(codeVerifier.toByteArray(Charsets.US_ASCII))
      val codeChallenge = base64UrlNoPad(digest)

      val socket = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
      serverSocket = socket
      socket.soTimeout = LOOPBACK_TIMEOUT_MS
      val redirectUri = "http://127.0.0.1:${socket.localPort}/callback"

      val startPayload = JSONObject()
        .put("redirectUri", redirectUri)
        .put("codeChallenge", codeChallenge)
        .put("provider", "google")
        .put("platform", "android")
      val startResponse = postJson("$base/v1/auth/start", startPayload)
      val authorizationUrl = startResponse.optString("authorizationUrl", "")
      val expectedState = startResponse.optString("state", "")
      if (!authorizationUrl.startsWith("https://") || expectedState.isEmpty()) {
        throw IllegalStateException("로그인 시작 주소를 확인하지 못했어요.")
      }

      val callback = launchAndAwaitLoopbackCallback(ctx, socket, authorizationUrl, expectedState)

      val finishPayload = JSONObject()
        .put("state", callback.state)
        .put("code", callback.code)
        .put("codeVerifier", codeVerifier)
      return normalizeSessionJson(postJson("$base/v1/auth/finish", finishPayload))
    } finally {
      runCatching { serverSocket?.close() }
      busy.set(false)
    }
  }

  @JvmStatic
  fun loginApple(@Suppress("UNUSED_PARAMETER") cloudBaseUrl: String): String {
    throw UnsupportedOperationException("CLOUD_APPLE_UNSUPPORTED")
  }

  private fun normalizeBaseUrl(raw: String): String {
    val trimmed = raw.trim().trimEnd('/')
    if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://127.0.0.1:")) {
      throw IllegalArgumentException("클라우드 주소가 올바르지 않아요.")
    }
    val uri = runCatching { URI(trimmed) }.getOrNull()
      ?: throw IllegalArgumentException("클라우드 주소가 올바르지 않아요.")
    val invalidHttp = uri.scheme == "http" && (uri.host != "127.0.0.1" || uri.port <= 0)
    if (uri.userInfo != null || uri.host.isNullOrEmpty() || uri.rawQuery != null || uri.rawFragment != null || invalidHttp) {
      throw IllegalArgumentException("클라우드 주소가 올바르지 않아요.")
    }
    return trimmed
  }

  private fun base64UrlNoPad(bytes: ByteArray): String =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

  private fun launchBrowser(ctx: Context, authorizationUrl: String) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(authorizationUrl)).apply {
      val customTabExtras = Bundle().apply {
        putBinder(EXTRA_CUSTOM_TABS_SESSION, null)
      }
      putExtras(customTabExtras)
      putExtra(EXTRA_CUSTOM_TABS_TITLE_VISIBILITY, 1)
    }
    try {
      HeituzPhotoPermissions.runOnMainSync {
        val activity = HeituzPhotoLibrary.currentActivity()
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          ctx.startActivity(intent)
        }
      }
    } catch (error: ActivityNotFoundException) {
      throw IllegalStateException("브라우저를 열지 못했어요.", error)
    }
  }

  private fun launchAndAwaitLoopbackCallback(
    ctx: Context,
    serverSocket: ServerSocket,
    authorizationUrl: String,
    expectedState: String,
  ): CallbackResult {
    val leftForeground = AtomicBoolean(false)
    val callbackReceived = AtomicBoolean(false)
    val cancelledByReturn = AtomicBoolean(false)
    val graceLock = Any()
    val graceExecutor = Executors.newSingleThreadScheduledExecutor { runnable ->
      Thread(runnable, "HeituzAuthReturnGrace").apply { isDaemon = true }
    }
    var pendingGraceCheck: ScheduledFuture<*>? = null
    var disposed = false

    fun cancelPendingGrace() {
      synchronized(graceLock) {
        pendingGraceCheck?.cancel(false)
        pendingGraceCheck = null
      }
    }

    val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
      override fun onActivityStarted(activity: Activity) = Unit

      override fun onActivityResumed(activity: Activity) {
        if (!leftForeground.get() || callbackReceived.get()) return
        synchronized(graceLock) {
          if (disposed || callbackReceived.get()) return
          pendingGraceCheck?.cancel(false)
          pendingGraceCheck = runCatching {
            graceExecutor.schedule(
              {
                if (!callbackReceived.get() && !serverSocket.isClosed) {
                  cancelledByReturn.set(true)
                  runCatching { serverSocket.close() }
                }
              },
              RETURN_CANCEL_GRACE_MS,
              TimeUnit.MILLISECONDS,
            )
          }.getOrNull()
        }
      }

      override fun onActivityPaused(activity: Activity) {
        leftForeground.set(true)
        cancelPendingGrace()
      }

      override fun onActivityStopped(activity: Activity) = Unit
      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
      override fun onActivityDestroyed(activity: Activity) = Unit
    }

    val app = application
    app?.registerActivityLifecycleCallbacks(lifecycleCallbacks)
    try {
      launchBrowser(ctx, authorizationUrl)
      return awaitLoopbackCallback(
        ctx = ctx,
        serverSocket = serverSocket,
        expectedState = expectedState,
        cancelledByReturn = cancelledByReturn,
        onCallbackReceived = {
          callbackReceived.set(true)
          cancelPendingGrace()
        },
      )
    } finally {
      synchronized(graceLock) {
        disposed = true
        pendingGraceCheck?.cancel(false)
        pendingGraceCheck = null
      }
      runCatching { app?.unregisterActivityLifecycleCallbacks(lifecycleCallbacks) }
      runCatching { graceExecutor.shutdownNow() }
    }
  }

  private fun awaitLoopbackCallback(
    ctx: Context,
    serverSocket: ServerSocket,
    expectedState: String,
    cancelledByReturn: AtomicBoolean,
    onCallbackReceived: () -> Unit,
  ): CallbackResult {
    val deadline = System.currentTimeMillis() + LOOPBACK_TIMEOUT_MS
    while (true) {
      if (cancelledByReturn.get()) {
        throw IllegalStateException("Google 로그인이 취소됐어요.")
      }
      val remaining = deadline - System.currentTimeMillis()
      if (remaining <= 0L) throw IllegalStateException("로그인 시간이 초과됐어요.")
      val client = try {
        serverSocket.soTimeout = remaining.toInt()
        serverSocket.accept()
      } catch (timeout: SocketTimeoutException) {
        throw IllegalStateException("로그인 시간이 초과됐어요.", timeout)
      } catch (error: SocketException) {
        if (cancelledByReturn.get()) {
          throw IllegalStateException("Google 로그인이 취소됐어요.", error)
        }
        throw IllegalStateException("로그인 연결이 종료됐어요.", error)
      }
      handleLoopbackClient(ctx, client, expectedState, onCallbackReceived)?.let { return it }
    }
  }

  private fun handleLoopbackClient(
    ctx: Context,
    client: Socket,
    expectedState: String,
    onCallbackReceived: () -> Unit,
  ): CallbackResult? {
    client.use { socket ->
      val requestLine = runCatching {
        socket.soTimeout = CLIENT_READ_TIMEOUT_MS
        val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
        val firstLine = reader.readLine()
        if (firstLine != null) {
          var count = 0
          while (count++ < MAX_HEADER_LINES && !reader.readLine().isNullOrEmpty()) Unit
        }
        firstLine
      }.getOrNull() ?: return null

      val parts = requestLine.split(' ')
      val target = if (parts.size >= 2 && parts[0] == "GET" && parts[1].startsWith("/")) parts[1] else null
      val uri = target?.let { runCatching { Uri.parse("http://127.0.0.1$it") }.getOrNull() }
      if (uri == null || uri.path != "/callback") {
        writeHttp(socket, "404 Not Found", "text/plain; charset=utf-8", ByteArray(0))
        return null
      }

      onCallbackReceived()

      val hasError = !uri.getQueryParameter("error").isNullOrEmpty()
      val html = buildCallbackFallbackHtml(cancelled = hasError)
      writeHttp(
        socket = socket,
        status = "302 Found",
        contentType = "text/html; charset=utf-8",
        body = html.toByteArray(Charsets.UTF_8),
        extraHeaders = "Location: $AUTH_RETURN_URI\r\n",
      )
      bringAppToForeground(ctx)

      if (hasError) {
        throw IllegalStateException("Google 로그인이 취소됐어요.")
      }
      val code = uri.getQueryParameter("code").orEmpty()
      val state = uri.getQueryParameter("state").orEmpty()
      if (state != expectedState || code.isEmpty()) {
        throw IllegalStateException("로그인 응답을 확인하지 못했어요.")
      }
      return CallbackResult(code = code, state = state)
    }
  }

  private fun buildCallbackFallbackHtml(cancelled: Boolean): String {
    val heading = if (cancelled) "로그인이 취소됐어요" else "로그인을 마쳤어요"
    val subtitle = if (cancelled) {
      "자동으로 돌아가지 않으면 아래 버튼을 눌러 HeiTuz 앱으로 돌아가 주세요."
    } else {
      "잠시 후 HeiTuz 앱으로 이동해요. 자동으로 열리지 않으면 아래 버튼을 눌러 주세요."
    }
    return "<!doctype html>" +
      "<html lang=\"ko\"><head><meta charset=\"utf-8\">" +
      "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<meta name=\"color-scheme\" content=\"light dark\">" +
      "<title>HeiTuz</title>" +
      "<style>" +
      ":root{--bg:#f7f7f8;--card:#ffffff;--fg:#111318;--muted:#5b616e;--btn-bg:#111318;--btn-fg:#ffffff;}" +
      "@media(prefers-color-scheme:dark){:root{--bg:#0d0e11;--card:#17191f;--fg:#f4f5f7;--muted:#a3a9b6;--btn-bg:#f4f5f7;--btn-fg:#0d0e11;}}" +
      "*{box-sizing:border-box;}" +
      "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;" +
      "background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,sans-serif;}" +
      ".card{width:100%;max-width:360px;padding:32px 24px;border-radius:20px;background:var(--card);text-align:center;" +
      "box-shadow:0 8px 30px rgba(0,0,0,0.08);}" +
      "h1{margin:0 0 10px;font-size:20px;line-height:1.35;font-weight:700;}" +
      "p{margin:0 0 24px;font-size:15px;line-height:1.5;color:var(--muted);}" +
      ".btn{display:inline-flex;align-items:center;justify-content:center;width:100%;min-height:52px;padding:14px 20px;" +
      "border-radius:14px;background:var(--btn-bg);color:var(--btn-fg);font-size:16px;font-weight:600;text-decoration:none;}" +
      "</style></head><body>" +
      "<main class=\"card\">" +
      "<h1>$heading</h1>" +
      "<p>$subtitle</p>" +
      "<a class=\"btn\" href=\"$AUTH_RETURN_URI\">HeiTuz 앱으로 돌아가기</a>" +
      "</main>" +
      "</body></html>"
  }

  private fun writeHttp(
    socket: Socket,
    status: String,
    contentType: String,
    body: ByteArray,
    extraHeaders: String = "",
  ) {
    runCatching {
      val headers = "HTTP/1.1 $status\r\n${extraHeaders}Content-Type: $contentType\r\nContent-Length: ${body.size}\r\n" +
        "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
      val out = socket.getOutputStream()
      out.write(headers.toByteArray(Charsets.US_ASCII))
      if (body.isNotEmpty()) out.write(body)
      out.flush()
    }
  }

  private fun bringAppToForeground(ctx: Context) {
    runCatching {
      val intent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return@runCatching
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      HeituzPhotoPermissions.runOnMainSync { ctx.startActivity(intent) }
    }
  }

  private fun postJson(url: String, payload: JSONObject): JSONObject {
    val conn = (URL(url).openConnection() as HttpURLConnection).apply {
      requestMethod = "POST"
      connectTimeout = HTTP_TIMEOUT_MS
      readTimeout = HTTP_TIMEOUT_MS
      instanceFollowRedirects = false
      doOutput = true
      setRequestProperty("Content-Type", "application/json; charset=utf-8")
      setRequestProperty("Accept", "application/json")
    }
    try {
      conn.outputStream.use { out ->
        out.write(payload.toString().toByteArray(Charsets.UTF_8))
        out.flush()
      }
      val status = conn.responseCode
      val stream = if (status in 200..299) conn.inputStream else conn.errorStream
      val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
      if (status != HttpURLConnection.HTTP_OK) {
        val errorCode = runCatching { JSONObject(text).optString("code", "") }.getOrDefault("")
        val message = if (errorCode.isNotEmpty()) "로그인 요청에 실패했어요. ($errorCode)" else "로그인 서버 응답 오류 ($status)"
        throw IllegalStateException(message)
      }
      return JSONObject(text)
    } finally {
      conn.disconnect()
    }
  }

  private fun normalizeSessionJson(json: JSONObject): String {
    val token = json.optString("token", "")
    val expiresAt = json.optLong("expiresAt", 0L)
    val sessionObj = json.optJSONObject("session")
    val accountId = sessionObj?.optString("accountId", "")?.takeIf { it.isNotEmpty() }
      ?: json.optString("accountId", "")
    val email = when {
      sessionObj != null && !sessionObj.isNull("email") -> sessionObj.optString("email", "")
      !json.isNull("email") -> json.optString("email", "")
      else -> ""
    }
    if (token.isEmpty() || accountId.isEmpty() || expiresAt <= 0L) {
      throw IllegalStateException("로그인 세션을 확인하지 못했어요.")
    }
    return JSONObject()
      .put("token", token)
      .put("expiresAt", expiresAt)
      .put("accountId", accountId)
      .put("email", email)
      .toString()
  }
}
