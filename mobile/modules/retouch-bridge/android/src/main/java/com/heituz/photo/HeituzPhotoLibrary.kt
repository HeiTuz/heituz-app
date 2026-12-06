package com.heituz.photo

import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

object HeituzPhotoLibrary {
  private const val THUMB_EDGE = 256
  private const val SECOND_PRECISION_LIMIT = 100_000_000_000L

  private val initialized = AtomicBoolean(false)
  private val observerRegistered = AtomicBoolean(false)
  private val observerLock = Any()
  private val permissionBusy = AtomicBoolean(false)
  private val manageLimitedBusy = AtomicBoolean(false)
  private val pickerBusy = AtomicBoolean(false)
  private val revision = AtomicLong(0L)

  @Volatile private var appContext: Context? = null
  @Volatile private var currentActivityRef: WeakReference<ComponentActivity>? = null

  private data class PhotoRow(val id: Long, val createdAt: Long)

  @JvmStatic
  fun init(app: Application) {
    if (!initialized.compareAndSet(false, true)) return
    val ctx = app.applicationContext
    appContext = ctx
    app.registerActivityLifecycleCallbacks(lifecycleCallbacks)
    HeituzPhotoFiles.sweepColdStart(ctx)
    if (HeituzPhotoPermissions.hasReadAccess(HeituzPhotoPermissions.getAccess(ctx))) {
      ensureMediaObserver(ctx)
    }
  }

  @JvmStatic
  fun getAccess(): String {
    val ctx = requireContext()
    val access = HeituzPhotoPermissions.getAccess(ctx)
    if (HeituzPhotoPermissions.hasReadAccess(access)) {
      ensureMediaObserver(ctx)
    }
    return access
  }

  @JvmStatic
  fun requestAccess(): String {
    val ctx = requireContext()
    if (!permissionBusy.compareAndSet(false, true)) {
      throw IllegalStateException("사진첩 권한 요청이 이미 진행 중이에요.")
    }
    try {
      val current = HeituzPhotoPermissions.getAccess(ctx)
      if (current == "full") {
        ensureMediaObserver(ctx)
        return "full"
      }
      val activity = requireActivity("사진첩 권한을 요청할 화면이 없어요.")
      HeituzPhotoPermissions.launchForResult(
        activity = activity,
        prefix = "req_access",
        contract = ActivityResultContracts.RequestMultiplePermissions(),
        input = HeituzPhotoPermissions.readPermissionsForApi(),
        noScreenMessage = "사진첩 권한을 요청할 화면이 없어요.",
      )
      HeituzPhotoPermissions.markAsked(ctx)
      val updated = HeituzPhotoPermissions.getAccess(ctx)
      if (HeituzPhotoPermissions.hasReadAccess(updated)) {
        ensureMediaObserver(ctx)
        revision.incrementAndGet()
      }
      return updated
    } finally {
      permissionBusy.set(false)
    }
  }

  @JvmStatic
  fun manageLimited() {
    val ctx = requireContext()
    if (!manageLimitedBusy.compareAndSet(false, true)) {
      throw IllegalStateException("선택한 사진 관리 화면이 이미 열려 있어요.")
    }
    try {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE ||
        HeituzPhotoPermissions.getAccess(ctx) != "limited"
      ) {
        throw IllegalStateException("선택한 사진 관리는 제한된 접근에서만 열 수 있어요.")
      }
      val activity = requireActivity("선택한 사진을 관리할 화면이 없어요.")
      HeituzPhotoPermissions.launchForResult(
        activity = activity,
        prefix = "manage_limited",
        contract = ActivityResultContracts.RequestMultiplePermissions(),
        input = HeituzPhotoPermissions.readPermissionsForApi(),
        noScreenMessage = "선택한 사진을 관리할 화면이 없어요.",
      )
      if (HeituzPhotoPermissions.hasReadAccess(HeituzPhotoPermissions.getAccess(ctx))) {
        ensureMediaObserver(ctx)
      }
      revision.incrementAndGet()
    } finally {
      manageLimitedBusy.set(false)
    }
  }

  @JvmStatic
  fun pickPhoto(): String {
    val ctx = requireContext()
    if (!pickerBusy.compareAndSet(false, true)) {
      throw IllegalStateException("HeiTuzPhotoLibrary.pickPhoto(): 사진 선택기가 이미 열려 있어요.")
    }
    try {
      val activity = requireActivity("HeiTuzPhotoLibrary.pickPhoto(): 사진을 열 화면이 없어요.")
      val request = PickVisualMediaRequest.Builder()
        .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly)
        .build()
      val uri = HeituzPhotoPermissions.launchForResult(
        activity = activity,
        prefix = "pick_photo",
        contract = ActivityResultContracts.PickVisualMedia(),
        input = request,
        noScreenMessage = "HeiTuzPhotoLibrary.pickPhoto(): 사진을 열 화면이 없어요.",
      ) ?: return ""

      val mimeType = ctx.contentResolver.getType(uri)
      val displayName = if (HeituzPhotoFiles.extensionFromMime(mimeType) == null) {
        queryDisplayName(ctx, uri)
      } else {
        null
      }
      val extension = HeituzPhotoFiles.resolveImportExtension(mimeType, displayName, "jpg")
      val input = try {
        ctx.contentResolver.openInputStream(uri)
      } catch (error: Exception) {
        throw IllegalStateException("HeiTuzPhotoLibrary.pickPhoto(): 고른 사진의 원본 파일을 열지 못했어요.", error)
      } ?: throw IllegalStateException("HeiTuzPhotoLibrary.pickPhoto(): 고른 사진의 원본 파일을 가져오지 못했어요.")
      return input.use { stream ->
        HeituzPhotoFiles.copyStreamToOwnedImport(ctx, stream, extension)
      }
    } finally {
      pickerBusy.set(false)
    }
  }

  @JvmStatic
  fun listPhotos(): String {
    val ctx = requireReadAccess()
    val projection = arrayOf(
      MediaStore.Images.Media._ID,
      MediaStore.Images.Media.DATE_TAKEN,
      MediaStore.Images.Media.DATE_ADDED,
      MediaStore.Images.Media.DATE_MODIFIED,
    )
    val sortOrder = "${MediaStore.Images.Media.DATE_ADDED} DESC, ${MediaStore.Images.Media._ID} DESC"
    val selection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      "(${MediaStore.MediaColumns.IS_PENDING} = 0 OR ${MediaStore.MediaColumns.IS_PENDING} IS NULL)"
    } else {
      null
    }
    val rows = ArrayList<PhotoRow>()
    ctx.contentResolver.query(
      MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
      projection,
      selection,
      null,
      sortOrder,
    )?.use { cursor ->
      val idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
      val takenCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN)
      val addedCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_ADDED)
      val modifiedCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_MODIFIED)
      rows.ensureCapacity(cursor.count)
      while (cursor.moveToNext()) {
        val id = cursor.getLong(idCol)
        val dateTaken = if (takenCol >= 0 && !cursor.isNull(takenCol)) cursor.getLong(takenCol) else 0L
        val dateAdded = if (addedCol >= 0 && !cursor.isNull(addedCol)) cursor.getLong(addedCol) else 0L
        val dateModified = if (modifiedCol >= 0 && !cursor.isNull(modifiedCol)) cursor.getLong(modifiedCol) else 0L
        val createdAtMs = when {
          dateTaken > 0L -> if (dateTaken < SECOND_PRECISION_LIMIT) dateTaken * 1000L else dateTaken
          dateAdded > 0L -> dateAdded * 1000L
          dateModified > 0L -> dateModified * 1000L
          else -> 0L
        }
        rows.add(PhotoRow(id, createdAtMs))
      }
    }
    rows.sortWith(compareByDescending<PhotoRow> { it.createdAt }.thenBy { it.id.toString() })
    val sb = StringBuilder(rows.size * 44 + 2)
    sb.append('[')
    for (index in rows.indices) {
      if (index > 0) sb.append(',')
      val row = rows[index]
      sb.append("{\"id\":\"").append(row.id).append("\",\"createdAt\":").append(row.createdAt).append('}')
    }
    sb.append(']')
    return sb.toString()
  }

  @JvmStatic
  fun thumbnail(assetId: String): String {
    val ctx = requireReadAccess()
    val idLong = assetId.toLongOrNull() ?: throw IllegalArgumentException("사진을 찾지 못했어요.")
    val uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, idLong)
    val projection = arrayOf(
      MediaStore.Images.Media.DATE_ADDED,
      MediaStore.Images.Media.DATE_MODIFIED,
      MediaStore.Images.Media.WIDTH,
      MediaStore.Images.Media.HEIGHT,
    )
    var dateAdded = 0L
    var dateModified = 0L
    var width = 0
    var height = 0
    var found = false
    ctx.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        found = true
        val addedCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_ADDED)
        val modCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_MODIFIED)
        val wCol = cursor.getColumnIndex(MediaStore.Images.Media.WIDTH)
        val hCol = cursor.getColumnIndex(MediaStore.Images.Media.HEIGHT)
        if (addedCol >= 0 && !cursor.isNull(addedCol)) dateAdded = cursor.getLong(addedCol)
        if (modCol >= 0 && !cursor.isNull(modCol)) dateModified = cursor.getLong(modCol)
        if (wCol >= 0 && !cursor.isNull(wCol)) width = cursor.getInt(wCol)
        if (hCol >= 0 && !cursor.isNull(hCol)) height = cursor.getInt(hCol)
      }
    }
    if (!found) throw IllegalArgumentException("사진을 찾지 못했어요.")

    val (idHash, fileName) = HeituzPhotoFiles.albumThumbKey(assetId, dateAdded, dateModified, width, height)
    HeituzPhotoFiles.lookupCachedThumb(ctx, fileName)?.let { return it }

    val bitmap = HeituzPhotoFiles.loadThumbnailBitmap(ctx, uri, THUMB_EDGE)
      ?: throw IllegalStateException("미리보기를 만들지 못했어요.")
    return try {
      HeituzPhotoFiles.writeAlbumThumb(ctx, bitmap, idHash, fileName)
    } finally {
      bitmap.recycle()
    }
  }

  @JvmStatic
  fun openAsset(assetId: String): String {
    val ctx = requireReadAccess()
    val idLong = assetId.toLongOrNull() ?: throw IllegalArgumentException("사진을 찾지 못했어요.")
    val uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, idLong)

    var mimeType = ctx.contentResolver.getType(uri)
    var displayName: String? = null
    val projection = arrayOf(
      MediaStore.Images.Media.MIME_TYPE,
      MediaStore.Images.Media.DISPLAY_NAME,
    )
    ctx.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val mimeCol = cursor.getColumnIndex(MediaStore.Images.Media.MIME_TYPE)
        val nameCol = cursor.getColumnIndex(MediaStore.Images.Media.DISPLAY_NAME)
        if (mimeType.isNullOrEmpty() && mimeCol >= 0 && !cursor.isNull(mimeCol)) {
          mimeType = cursor.getString(mimeCol)
        }
        if (nameCol >= 0 && !cursor.isNull(nameCol)) {
          displayName = cursor.getString(nameCol)
        }
      }
    }

    val extension = HeituzPhotoFiles.resolveImportExtension(mimeType, displayName, "jpg")
    val input = ctx.contentResolver.openInputStream(uri)
      ?: throw IllegalStateException("사진 원본을 찾지 못했어요.")
    return input.use { stream ->
      HeituzPhotoFiles.copyStreamToOwnedImport(ctx, stream, extension)
    }
  }

  @JvmStatic
  fun savePhoto(path: String): Boolean {
    val ctx = requireContext()
    val cleanPath = HeituzPhotoFiles.stripFileScheme(path)
    if (cleanPath.isEmpty()) return false
    val source = File(cleanPath)
    if (!source.exists() || !source.isFile) return false

    if (!HeituzPhotoPermissions.canSavePhoto(ctx)) {
      throw SecurityException(
        "HeiTuzPhotoLibrary.savePhoto(): HEITUZ_PHOTOS_ADD_DENIED 사진첩에 저장할 권한이 없어요.",
      )
    }

    val saved = HeituzPhotoSave.saveToGallery(ctx, source)
    if (saved) revision.incrementAndGet()
    return saved
  }

  @JvmStatic
  fun sharePhoto(path: String): Boolean {
    val ctx = requireContext()
    val cleanPath = HeituzPhotoFiles.stripFileScheme(path)
    if (cleanPath.isEmpty()) return false
    val file = File(cleanPath)
    if (!file.exists() || !file.isFile) return false

    val staged = HeituzPhotoFiles.stageShareCopy(ctx, file)
    try {
      val authority = "${ctx.packageName}.heituz.fileprovider"
      val contentUri = FileProvider.getUriForFile(ctx, authority, staged)
      val mimeType = HeituzPhotoFiles.mimeTypeFromFile(staged)
      val sendIntent = Intent(Intent.ACTION_SEND).apply {
        type = mimeType
        putExtra(Intent.EXTRA_STREAM, contentUri)
        clipData = ClipData.newRawUri(null, contentUri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(sendIntent, null).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }

      HeituzPhotoPermissions.runOnMainSync {
        val activity = currentActivity()
        if (activity != null) {
          activity.startActivity(chooser)
        } else {
          chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          ctx.startActivity(chooser)
        }
      }
      return true
    } catch (error: Throwable) {
      runCatching { staged.delete() }
      throw error
    }
  }

  @JvmStatic
  fun getRevision(): Long = revision.get()

  @JvmStatic
  fun releaseInput(path: String) {
    val ctx = appContext ?: return
    runCatching { HeituzPhotoFiles.releaseInput(ctx, path) }
  }

  private fun queryDisplayName(ctx: Context, uri: Uri): String? =
    runCatching {
      ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        val col = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (col >= 0 && c.moveToFirst() && !c.isNull(col)) c.getString(col) else null
      }
    }.getOrNull()

  private fun ensureMediaObserver(ctx: Context) {
    if (!HeituzPhotoPermissions.hasReadAccess(HeituzPhotoPermissions.getAccess(ctx))) return
    if (observerRegistered.get()) return
    synchronized(observerLock) {
      if (observerRegistered.get()) return
      val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
          if (HeituzPhotoPermissions.hasReadAccess(HeituzPhotoPermissions.getAccess(ctx))) {
            revision.incrementAndGet()
          }
        }
      }
      ctx.contentResolver.registerContentObserver(
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        true,
        observer,
      )
      observerRegistered.set(true)
    }
  }

  private fun requireContext(): Context =
    appContext ?: throw IllegalStateException("HeituzPhotoLibrary가 초기화되지 않았어요.")

  private fun requireReadAccess(): Context {
    val ctx = requireContext()
    val access = HeituzPhotoPermissions.getAccess(ctx)
    if (!HeituzPhotoPermissions.hasReadAccess(access)) {
      throw SecurityException("사진첩에 접근할 권한이 없어요.")
    }
    ensureMediaObserver(ctx)
    return ctx
  }

  internal fun currentActivity(): ComponentActivity? {
    val activity = currentActivityRef?.get() ?: return null
    return if (activity.isFinishing || activity.isDestroyed) null else activity
  }

  internal fun requireActivity(message: String): ComponentActivity =
    currentActivity() ?: throw IllegalStateException(message)

  private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
      if (activity is ComponentActivity) currentActivityRef = WeakReference(activity)
    }

    override fun onActivityStarted(activity: Activity) {
      if (activity is ComponentActivity) currentActivityRef = WeakReference(activity)
    }

    override fun onActivityResumed(activity: Activity) {
      if (activity is ComponentActivity) currentActivityRef = WeakReference(activity)
    }

    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) {
      if (currentActivityRef?.get() === activity) {
        currentActivityRef = null
      }
    }
  }
}
