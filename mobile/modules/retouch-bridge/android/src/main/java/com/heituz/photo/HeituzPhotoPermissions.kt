package com.heituz.photo

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal object HeituzPhotoPermissions {
  private const val PREFS_NAME = "heituz_photo_library"
  private const val KEY_ASKED = "asked_photo_permission"

  private val mainHandler = Handler(Looper.getMainLooper())
  private val requestCounter = AtomicInteger(0)

  fun hasReadAccess(access: String): Boolean = access == "full" || access == "limited"

  fun getAccess(context: Context): String {
    val sdk = Build.VERSION.SDK_INT
    if (sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      if (isGranted(context, Manifest.permission.READ_MEDIA_IMAGES)) return "full"
      if (isGranted(context, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)) return "limited"
      return if (wasAsked(context)) "denied" else "undetermined"
    }
    if (sdk == Build.VERSION_CODES.TIRAMISU) {
      if (isGranted(context, Manifest.permission.READ_MEDIA_IMAGES)) return "full"
      return if (wasAsked(context)) "denied" else "undetermined"
    }
    if (isGranted(context, Manifest.permission.READ_EXTERNAL_STORAGE)) return "full"
    return if (wasAsked(context)) "denied" else "undetermined"
  }

  fun readPermissionsForApi(): Array<String> {
    val sdk = Build.VERSION.SDK_INT
    return when {
      sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
      )
      sdk == Build.VERSION_CODES.TIRAMISU -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
      else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }
  }

  fun canSavePhoto(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return true
    return isGranted(context, Manifest.permission.WRITE_EXTERNAL_STORAGE)
  }

  fun markAsked(context: Context) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putBoolean(KEY_ASKED, true)
      .apply()
  }

  fun <I, O> launchForResult(
    activity: ComponentActivity,
    prefix: String,
    contract: ActivityResultContract<I, O>,
    input: I,
    noScreenMessage: String,
  ): O {
    check(Looper.myLooper() != Looper.getMainLooper()) {
      "UI 결과 대기는 메인 스레드에서 호출할 수 없어요."
    }
    val latch = CountDownLatch(1)
    val settled = AtomicBoolean(false)
    val resultRef = AtomicReference<O?>(null)
    val errorRef = AtomicReference<Throwable?>(null)

    mainHandler.post {
      if (activity.isFinishing || activity.isDestroyed) {
        if (settled.compareAndSet(false, true)) {
          errorRef.set(IllegalStateException(noScreenMessage))
          latch.countDown()
        }
        return@post
      }

      val key = "heituz_${prefix}_${requestCounter.incrementAndGet()}"
      var launcher: ActivityResultLauncher<I>? = null
      val observer = object : DefaultLifecycleObserver {
        override fun onDestroy(owner: LifecycleOwner) {
          if (settled.compareAndSet(false, true)) {
            runCatching { activity.lifecycle.removeObserver(this) }
            runCatching { launcher?.unregister() }
            errorRef.set(IllegalStateException(noScreenMessage))
            latch.countDown()
          }
        }
      }

      try {
        activity.lifecycle.addObserver(observer)
        launcher = activity.activityResultRegistry.register(key, contract) { output ->
          if (settled.compareAndSet(false, true)) {
            runCatching { activity.lifecycle.removeObserver(observer) }
            runCatching { launcher?.unregister() }
            resultRef.set(output)
            latch.countDown()
          }
        }
        launcher.launch(input)
      } catch (error: Throwable) {
        if (settled.compareAndSet(false, true)) {
          runCatching { activity.lifecycle.removeObserver(observer) }
          runCatching { launcher?.unregister() }
          errorRef.set(error)
          latch.countDown()
        }
      }
    }

    latch.await()
    errorRef.get()?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return resultRef.get() as O
  }

  fun runOnMainSync(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      block()
      return
    }
    val latch = CountDownLatch(1)
    val errorRef = AtomicReference<Throwable?>(null)
    mainHandler.post {
      try {
        block()
      } catch (error: Throwable) {
        errorRef.set(error)
      } finally {
        latch.countDown()
      }
    }
    latch.await()
    errorRef.get()?.let { throw it }
  }

  fun isGranted(context: Context, permission: String): Boolean =
    ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

  private fun wasAsked(context: Context): Boolean =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getBoolean(KEY_ASKED, false)
}
