package com.heituz.attest

import android.app.Application
import android.content.Context
import android.util.Base64
import com.google.android.gms.tasks.Tasks
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityServiceException
import com.google.android.play.core.integrity.IntegrityTokenRequest
import com.google.android.play.core.integrity.model.IntegrityErrorCode
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean

object HeituzDeviceAttest {
  private const val PREFS_NAME = "heituz_device_attest"
  private const val KEY_ID = "key_id"
  private const val INTEGRITY_TIMEOUT_SECONDS = 15L

  private val KEY_ID_PATTERN = Regex("^[0-9a-f]{32}$")
  private val UNSUPPORTED_ERROR_CODES = setOf(
    IntegrityErrorCode.API_NOT_AVAILABLE,
    IntegrityErrorCode.PLAY_STORE_NOT_FOUND,
    IntegrityErrorCode.PLAY_SERVICES_NOT_FOUND,
    IntegrityErrorCode.PLAY_STORE_VERSION_OUTDATED,
    IntegrityErrorCode.PLAY_SERVICES_VERSION_OUTDATED,
    IntegrityErrorCode.APP_NOT_INSTALLED,
    IntegrityErrorCode.CANNOT_BIND_TO_SERVICE,
  )

  private val initialized = AtomicBoolean(false)
  private val keyLock = Any()

  @Volatile private var appContext: Context? = null

  @JvmStatic
  fun init(app: Application) {
    if (!initialized.compareAndSet(false, true)) return
    appContext = app.applicationContext
  }

  @JvmStatic
  fun attest(nonce: String, forceNewKey: Boolean, cloudProjectNumberRaw: String): String {
    val ctx = requireContext()
    if (nonce.isEmpty()) {
      throw IllegalArgumentException("DEVICE_ATTEST_NONCE_INVALID")
    }
    val keyId = loadOrCreateKeyId(ctx, forceNewKey)
    val boundNonce = computeBoundNonce(nonce, keyId)
    val requestBuilder = IntegrityTokenRequest.builder().setNonce(boundNonce)
    val projectNumber = cloudProjectNumberRaw.trim().toLongOrNull()
    if (projectNumber != null && projectNumber > 0L) {
      requestBuilder.setCloudProjectNumber(projectNumber)
    }

    val response = try {
      val manager = IntegrityManagerFactory.create(ctx)
      Tasks.await(
        manager.requestIntegrityToken(requestBuilder.build()),
        INTEGRITY_TIMEOUT_SECONDS,
        TimeUnit.SECONDS,
      )
    } catch (error: Throwable) {
      throw mapAttestError(error)
    }

    val token = response.token()
    if (token.isNullOrEmpty()) {
      throw IllegalStateException("DEVICE_ATTEST_FAILED: empty integrity token")
    }

    return JSONObject()
      .put("platform", "android")
      .put("keyId", keyId)
      .put("integrityToken", token)
      .toString()
  }

  @JvmStatic
  fun resetKey(): Boolean {
    val ctx = requireContext()
    synchronized(keyLock) {
      ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .remove(KEY_ID)
        .commit()
    }
    return true
  }

  private fun requireContext(): Context =
    appContext ?: throw IllegalStateException("DEVICE_ATTEST_UNSUPPORTED: HeituzDeviceAttest not initialized")

  private fun loadOrCreateKeyId(ctx: Context, forceNewKey: Boolean): String {
    synchronized(keyLock) {
      val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      if (!forceNewKey) {
        val existing = prefs.getString(KEY_ID, null)
        if (!existing.isNullOrEmpty() && KEY_ID_PATTERN.matches(existing)) {
          return existing
        }
      }
      val generated = UUID.randomUUID().toString().replace("-", "").lowercase(Locale.US)
      prefs.edit().putString(KEY_ID, generated).commit()
      return generated
    }
  }

  private fun computeBoundNonce(nonce: String, keyId: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest("$nonce:$keyId".toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(
      digest,
      Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING,
    )
  }

  private fun mapAttestError(error: Throwable): IllegalStateException {
    val cause = (error as? ExecutionException)?.cause ?: error
    if (cause is InterruptedException) {
      Thread.currentThread().interrupt()
      return IllegalStateException("DEVICE_ATTEST_INTERRUPTED", cause)
    }
    if (cause is TimeoutException) {
      return IllegalStateException("DEVICE_ATTEST_TIMEOUT", cause)
    }
    if (cause is IntegrityServiceException) {
      val code = cause.errorCode
      if (code in UNSUPPORTED_ERROR_CODES) {
        return IllegalStateException("DEVICE_ATTEST_UNSUPPORTED (code=$code)", cause)
      }
      val detail = cause.message?.takeIf { it.isNotBlank() }?.let { " $it" }.orEmpty()
      return IllegalStateException("DEVICE_ATTEST_FAILED (code=$code)$detail", cause)
    }
    if (cause is SecurityException || cause is UnsatisfiedLinkError || cause is NoClassDefFoundError) {
      return IllegalStateException("DEVICE_ATTEST_UNSUPPORTED", cause)
    }
    val detail = cause.message?.takeIf { it.isNotBlank() } ?: cause::class.java.simpleName
    return IllegalStateException("DEVICE_ATTEST_FAILED: $detail", cause)
  }
}
