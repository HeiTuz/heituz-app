package com.heituz.camera

import android.Manifest
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.core.content.FileProvider
import com.heituz.photo.HeituzPhotoFiles
import com.heituz.photo.HeituzPhotoLibrary
import com.heituz.photo.HeituzPhotoPermissions
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

object HeituzCamera {
  private const val PREFS_NAME = "heituz_camera"
  private const val KEY_ASKED = "asked_camera_permission"
  private const val CAPTURE_TIMEOUT_SECONDS = 15L

  private data class BoundCapture(
    val ownerRef: WeakReference<HeituzCameraPreviewView>,
    val imageCapture: ImageCapture,
  )

  private val initialized = AtomicBoolean(false)
  private val permissionBusy = AtomicBoolean(false)
  private val takePhotoBusy = AtomicBoolean(false)
  private val captureBusy = AtomicBoolean(false)
  private val targetCut = AtomicInteger(0)
  private val latestFrame = AtomicReference<HeituzCameraAnalyzer.FrameSnapshot?>(null)
  private val activePreviewRef = AtomicReference<WeakReference<HeituzCameraPreviewView>?>(null)
  private val activeCaptureRef = AtomicReference<BoundCapture?>(null)

  @Volatile private var appContext: Context? = null

  internal val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "HeituzCameraAnalyzer").apply { isDaemon = true }
  }

  private val captureExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "HeituzCameraCapture").apply { isDaemon = true }
  }

  @JvmStatic
  fun init(app: Application) {
    if (!initialized.compareAndSet(false, true)) return
    appContext = app.applicationContext
    HeituzPhotoLibrary.init(app)
  }

  @JvmStatic
  fun getAccess(): String {
    val ctx = requireContext()
    if (!ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_FRONT)) return "none"
    if (HeituzPhotoPermissions.isGranted(ctx, Manifest.permission.CAMERA)) return "granted"
    return if (wasAsked(ctx)) "denied" else "undetermined"
  }

  @JvmStatic
  fun requestAccess(): String {
    val ctx = requireContext()
    if (!permissionBusy.compareAndSet(false, true)) {
      throw IllegalStateException("카메라 권한 요청이 이미 진행 중이에요.")
    }
    try {
      val current = getAccess()
      if (current == "none" || current == "granted") return current

      val activity = HeituzPhotoLibrary.requireActivity("카메라 권한을 요청할 화면이 없어요.")
      HeituzPhotoPermissions.launchForResult(
        activity = activity,
        prefix = "req_camera",
        contract = ActivityResultContracts.RequestPermission(),
        input = Manifest.permission.CAMERA,
        noScreenMessage = "카메라 권한을 요청할 화면이 없어요.",
      )
      markAsked(ctx)
      val updated = getAccess()
      if (updated == "granted") {
        activePreviewRef.get()?.get()?.postReconcile()
      }
      return updated
    } finally {
      permissionBusy.set(false)
    }
  }

  @JvmStatic
  fun takePhoto(): String {
    val ctx = requireContext()
    if (!takePhotoBusy.compareAndSet(false, true)) {
      throw IllegalStateException("카메라가 이미 열려 있어요.")
    }
    try {
      if (!ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
        throw IllegalStateException("사용할 수 있는 카메라가 없어요.")
      }
      val activity = HeituzPhotoLibrary.requireActivity("카메라를 열 화면이 없어요.")

      if (isCameraPermissionDeclared(ctx) &&
        !HeituzPhotoPermissions.isGranted(ctx, Manifest.permission.CAMERA)
      ) {
        HeituzPhotoPermissions.launchForResult(
          activity = activity,
          prefix = "take_photo_perm",
          contract = ActivityResultContracts.RequestPermission(),
          input = Manifest.permission.CAMERA,
          noScreenMessage = "카메라를 열 화면이 없어요.",
        )
        markAsked(ctx)
        if (!HeituzPhotoPermissions.isGranted(ctx, Manifest.permission.CAMERA)) {
          throw SecurityException("카메라 권한이 필요해요.")
        }
      }

      val destFile = HeituzPhotoFiles.makeOwnedImportFile(ctx, "jpg")
      try {
        val authority = "${ctx.packageName}.heituz.fileprovider"
        val uri = FileProvider.getUriForFile(ctx, authority, destFile)
        val taken = HeituzPhotoPermissions.launchForResult(
          activity = activity,
          prefix = "take_photo",
          contract = ActivityResultContracts.TakePicture(),
          input = uri,
          noScreenMessage = "카메라를 열 화면이 없어요.",
        )
        if (!taken) {
          runCatching { destFile.delete() }
          return ""
        }
        if (!destFile.exists() || destFile.length() <= 0L) {
          runCatching { destFile.delete() }
          throw IllegalStateException("촬영한 사진을 저장하지 못했어요.")
        }
        return "file://${destFile.absolutePath}"
      } catch (error: ActivityNotFoundException) {
        runCatching { destFile.delete() }
        throw IllegalStateException("카메라 앱을 열지 못했어요.", error)
      } catch (error: Throwable) {
        runCatching { destFile.delete() }
        throw error
      }
    } finally {
      takePhotoBusy.set(false)
    }
  }

  @JvmStatic
  fun pollFrame(cut: Int): String {
    val normalized = HeituzCameraAnalyzer.normalizeCut(cut)
    targetCut.set(normalized)
    val snapshot = latestFrame.get() ?: return HeituzCameraAnalyzer.unreadyJson(normalized)
    return HeituzCameraAnalyzer.toJson(snapshot, normalized)
  }

  @JvmStatic
  fun captureStill(): String {
    val ctx = requireContext()
    if (!captureBusy.compareAndSet(false, true)) {
      throw IllegalStateException("사진을 촬영하는 중이에요.")
    }
    try {
      val imageCapture = activeCaptureRef.get()?.imageCapture
        ?: throw IllegalStateException("카메라가 준비되지 않았어요.")
      val destFile = HeituzPhotoFiles.makeOwnedImportFile(ctx, "jpg")
      val outputOptions = ImageCapture.OutputFileOptions.Builder(destFile).build()
      val latch = CountDownLatch(1)
      val errorRef = AtomicReference<Throwable?>(null)

      try {
        imageCapture.takePicture(
          outputOptions,
          captureExecutor,
          object : ImageCapture.OnImageSavedCallback {
            override fun onImageSaved(outputFileResults: ImageCapture.OutputFileResults) {
              latch.countDown()
            }

            override fun onError(exception: ImageCaptureException) {
              errorRef.set(
                IllegalStateException(exception.message ?: "사진을 찍지 못했어요.", exception),
              )
              latch.countDown()
            }
          },
        )
        val completed = latch.await(CAPTURE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        if (!completed) {
          runCatching { destFile.delete() }
          throw IllegalStateException("사진 촬영 시간이 초과되었어요.")
        }
        errorRef.get()?.let { error ->
          runCatching { destFile.delete() }
          throw error
        }
        if (!destFile.exists() || destFile.length() <= 0L) {
          runCatching { destFile.delete() }
          throw IllegalStateException("촬영한 사진을 저장하지 못했어요.")
        }
        return "file://${destFile.absolutePath}"
      } catch (error: Throwable) {
        runCatching { destFile.delete() }
        throw error
      }
    } finally {
      captureBusy.set(false)
    }
  }

  internal fun setTargetCut(cut: Int) {
    targetCut.set(HeituzCameraAnalyzer.normalizeCut(cut))
  }

  internal fun attachPreview(view: HeituzCameraPreviewView) {
    activePreviewRef.set(WeakReference(view))
  }

  internal fun detachPreview(view: HeituzCameraPreviewView) {
    val current = activePreviewRef.get()
    if (current != null && current.get() === view) {
      activePreviewRef.compareAndSet(current, null)
    }
  }

  internal fun setActiveCapture(owner: HeituzCameraPreviewView, capture: ImageCapture) {
    activeCaptureRef.set(BoundCapture(WeakReference(owner), capture))
  }

  internal fun clearActiveCapture(owner: HeituzCameraPreviewView) {
    val current = activeCaptureRef.get()
    if (current != null && current.ownerRef.get() === owner) {
      activeCaptureRef.compareAndSet(current, null)
      latestFrame.set(null)
    }
  }

  internal fun publishFrame(
    owner: HeituzCameraPreviewView,
    snapshot: HeituzCameraAnalyzer.FrameSnapshot,
  ) {
    if (activeCaptureRef.get()?.ownerRef?.get() !== owner) return
    latestFrame.set(snapshot)
  }

  private fun requireContext(): Context =
    appContext ?: throw IllegalStateException("HeituzCamera가 초기화되지 않았어요.")

  private fun wasAsked(ctx: Context): Boolean =
    ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getBoolean(KEY_ASKED, false)

  private fun markAsked(ctx: Context) {
    ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putBoolean(KEY_ASKED, true)
      .apply()
  }

  private fun isCameraPermissionDeclared(ctx: Context): Boolean =
    runCatching {
      val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ctx.packageManager.getPackageInfo(
          ctx.packageName,
          PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()),
        )
      } else {
        @Suppress("DEPRECATION")
        ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_PERMISSIONS)
      }
      info.requestedPermissions?.contains(Manifest.permission.CAMERA) == true
    }.getOrDefault(true)
}
