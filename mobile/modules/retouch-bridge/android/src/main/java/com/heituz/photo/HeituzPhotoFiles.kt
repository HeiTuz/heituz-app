package com.heituz.photo

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Size
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

internal object HeituzPhotoFiles {
  private const val IMPORT_TMP_DIR = "import-tmp"
  private const val ALBUM_THUMB_DIR = "album-thumb"
  private const val PREVIEW_DIR = "preview"
  private const val PHOTO_JPEG_DIR = "photo-jpeg"
  private const val SHARE_TMP_DIR = "share-tmp"
  private const val CLOUD_INPUT_DIR = "cloud-input"
  private const val SHARE_TMP_MAX_FILES = 10
  private const val ALBUM_THUMB_SOFT_CAP = 600
  private const val ALBUM_THUMB_PRUNE_TARGET = 500
  private const val COPY_BUFFER_BYTES = 64 * 1024

  private val OWNED_IMPORT_REGEX = Regex(
    "^HeiTuzPhotoLibrary-[a-f0-9-]{36}\\.(jpg|jpeg|png|heic|heif|tif|tiff|gif|webp|bmp|avif|mp4|dat)$",
    RegexOption.IGNORE_CASE,
  )
  private val ALBUM_THUMB_REGEX = Regex("^[0-9a-f]{32}-[0-9a-f]{16}\\.jpg$")
  private val ALLOWED_EXTENSIONS = setOf(
    "jpg", "jpeg", "png", "heic", "heif", "tif", "tiff", "gif", "webp", "bmp", "avif", "mp4",
  )

  private val thumbLock = Any()
  private val shareLock = Any()

  fun importTmpDir(context: Context): File = File(context.cacheDir, IMPORT_TMP_DIR)

  fun albumThumbDir(context: Context): File = File(context.cacheDir, ALBUM_THUMB_DIR)

  fun shareTmpDir(context: Context): File = File(context.cacheDir, SHARE_TMP_DIR)

  fun stripFileScheme(path: String): String {
    if (path.isEmpty()) return ""
    if (!path.startsWith("file://")) return path
    val parsed = Uri.parse(path).path
    return if (!parsed.isNullOrEmpty()) parsed else path.removePrefix("file://")
  }

  fun extensionFromMime(mimeType: String?): String? =
    when (mimeType?.lowercase(Locale.ROOT)?.substringBefore(';')?.trim()) {
      "image/jpeg", "image/jpg" -> "jpg"
      "image/png" -> "png"
      "image/webp" -> "webp"
      "image/heic" -> "heic"
      "image/heif" -> "heif"
      "image/gif" -> "gif"
      "image/tiff" -> "tif"
      "image/bmp", "image/x-ms-bmp" -> "bmp"
      "image/avif" -> "avif"
      "video/mp4" -> "mp4"
      else -> null
    }

  fun extensionFromName(name: String?): String? {
    if (name.isNullOrEmpty()) return null
    val dot = name.lastIndexOf('.')
    if (dot < 0 || dot == name.length - 1) return null
    val ext = name.substring(dot + 1).lowercase(Locale.ROOT)
    return if (ext in ALLOWED_EXTENSIONS) ext else null
  }

  fun resolveImportExtension(
    mimeType: String?,
    displayName: String? = null,
    fallback: String = "jpg",
  ): String {
    val candidate = extensionFromMime(mimeType) ?: extensionFromName(displayName) ?: fallback
    val lower = candidate.lowercase(Locale.ROOT)
    return if (lower in ALLOWED_EXTENSIONS || lower == "dat") lower else fallback
  }

  fun mimeTypeFromFile(file: File): String =
    when (file.extension.lowercase(Locale.ROOT)) {
      "png" -> "image/png"
      "webp" -> "image/webp"
      "heic" -> "image/heic"
      "heif" -> "image/heif"
      "gif" -> "image/gif"
      "avif" -> "image/avif"
      "tif", "tiff" -> "image/tiff"
      "bmp" -> "image/bmp"
      "mp4" -> "video/mp4"
      else -> "image/jpeg"
    }

  fun saveExtensionAndMime(file: File): Pair<String, String> =
    when (file.extension.lowercase(Locale.ROOT)) {
      "mp4" -> "mp4" to "video/mp4"
      "png" -> "png" to "image/png"
      "webp" -> "webp" to "image/webp"
      else -> "jpg" to "image/jpeg"
    }

  fun isSymlink(file: File): Boolean =
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Files.isSymbolicLink(file.toPath())
      } else {
        val parent = file.parentFile?.canonicalFile ?: return true
        val probe = File(parent, file.name)
        probe.canonicalFile != probe.absoluteFile
      }
    } catch (_: Exception) {
      true
    }

  fun sweepColdStart(context: Context) {
    runCatching {
      sweepMatching(importTmpDir(context)) { name -> OWNED_IMPORT_REGEX.matches(name) }
    }
    runCatching {
      sweepMatching(File(context.cacheDir, PREVIEW_DIR)) { name -> name.endsWith(".png") || name.endsWith(".tmp") }
    }
    runCatching {
      sweepMatching(File(context.cacheDir, PHOTO_JPEG_DIR)) { name -> name.endsWith(".jpg") }
    }
    runCatching {
      sweepMatching(shareTmpDir(context)) { true }
    }
    runCatching {
      sweepMatching(albumThumbDir(context)) { name -> name.endsWith(".tmp") }
    }
    runCatching {
      sweepMatching(File(context.cacheDir, CLOUD_INPUT_DIR)) { name ->
        name.endsWith(".png", ignoreCase = true) ||
          name.endsWith(".jpg", ignoreCase = true) ||
          name.endsWith(".tmp", ignoreCase = true)
      }
    }
  }

  fun stageShareCopy(context: Context, source: File): File {
    val dir = shareTmpDir(context)
    if (!dir.exists() && !dir.mkdirs() && !dir.exists()) {
      throw IllegalStateException("공유 임시 폴더를 만들지 못했어요.")
    }
    val safeExt = resolveImportExtension(null, source.name, "jpg")
    val destination = File(dir, "HeiTuzShare-${UUID.randomUUID()}.$safeExt")
    try {
      FileInputStream(source).use { input ->
        FileOutputStream(destination).use { output ->
          input.copyTo(output, COPY_BUFFER_BYTES)
          output.flush()
        }
      }
      synchronized(shareLock) {
        pruneShareTmpLocked(dir, destination.name)
      }
      return destination
    } catch (error: Throwable) {
      runCatching { destination.delete() }
      throw error
    }
  }

  private fun pruneShareTmpLocked(dir: File, keepName: String) {
    val items = dir.listFiles() ?: return
    val valid = items.filter { !isSymlink(it) && it.isFile }
    if (valid.size <= SHARE_TMP_MAX_FILES) return
    val sorted = valid.sortedBy { it.lastModified() }
    var toRemove = sorted.size - SHARE_TMP_MAX_FILES
    for (item in sorted) {
      if (toRemove <= 0) break
      if (item.name == keepName) continue
      if (item.delete()) toRemove--
    }
  }

  private fun sweepMatching(directory: File, matches: (String) -> Boolean) {
    if (!directory.exists() || !directory.isDirectory || isSymlink(directory)) return
    val files = directory.listFiles() ?: return
    for (item in files) {
      if (!matches(item.name)) continue
      if (isSymlink(item) || !item.isFile) continue
      item.delete()
    }
  }

  fun makeOwnedImportFile(context: Context, extension: String = "jpg"): File {
    val dir = importTmpDir(context)
    if (!dir.exists() && !dir.mkdirs() && !dir.exists()) {
      throw IllegalStateException("임시 폴더를 만들지 못했어요.")
    }
    val safeExt = resolveImportExtension(null, "file.$extension", "jpg")
    return File(dir, "HeiTuzPhotoLibrary-${UUID.randomUUID()}.$safeExt")
  }

  fun copyStreamToOwnedImport(context: Context, input: InputStream, extension: String): String {
    val destination = makeOwnedImportFile(context, extension)
    try {
      FileOutputStream(destination).use { output ->
        val buffer = ByteArray(COPY_BUFFER_BYTES)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          if (read > 0) output.write(buffer, 0, read)
        }
        output.flush()
      }
      return "file://${destination.absolutePath}"
    } catch (error: Throwable) {
      runCatching { destination.delete() }
      throw error
    }
  }

  fun releaseInput(context: Context, path: String) {
    val clean = stripFileScheme(path)
    if (clean.isEmpty()) return
    val file = File(clean)
    val canonicalDir = runCatching { importTmpDir(context).canonicalFile }.getOrNull() ?: return
    val canonicalFile = runCatching { file.canonicalFile }.getOrNull() ?: return
    if (canonicalFile.parentFile != canonicalDir) return
    if (!OWNED_IMPORT_REGEX.matches(file.name)) return
    if (file.name != canonicalFile.name) return
    if (isSymlink(file) || !file.isFile) return
    file.delete()
  }

  fun albumThumbKey(
    assetId: String,
    dateAddedSec: Long,
    dateModifiedSec: Long,
    width: Int,
    height: Int,
  ): Pair<String, String> {
    val idHash = sha256HexPrefix(assetId, 16)
    val versionHash = sha256HexPrefix("$dateAddedSec|$dateModifiedSec|${width}x$height", 8)
    return idHash to "$idHash-$versionHash.jpg"
  }

  fun lookupCachedThumb(context: Context, fileName: String): String? =
    synchronized(thumbLock) {
      val dir = albumThumbDir(context)
      if (!dir.exists() || !dir.isDirectory || isSymlink(dir)) return null
      val target = File(dir, fileName)
      if (isSymlink(target) || !target.isFile || target.length() <= 0L) return null
      target.setLastModified(System.currentTimeMillis())
      "file://${target.absolutePath}"
    }

  fun writeAlbumThumb(
    context: Context,
    bitmap: Bitmap,
    idHash: String,
    fileName: String,
  ): String {
    val dir = albumThumbDir(context)
    if (!dir.exists() && !dir.mkdirs() && !dir.exists()) {
      throw IllegalStateException("미리보기를 만들지 못했어요.")
    }
    val tempFile = File(dir, "$fileName.${UUID.randomUUID()}.tmp")
    val target = File(dir, fileName)
    val software = toSoftwareBitmap(bitmap)
    try {
      FileOutputStream(tempFile).use { output ->
        if (!software.compress(Bitmap.CompressFormat.JPEG, 70, output)) {
          throw IllegalStateException("미리보기를 만들지 못했어요.")
        }
        output.flush()
      }
      synchronized(thumbLock) {
        if (!tempFile.renameTo(target)) {
          if (target.exists()) target.delete()
          if (!tempFile.renameTo(target)) {
            throw IllegalStateException("미리보기를 만들지 못했어요.")
          }
        }
        pruneAlbumThumbCacheLocked(dir, fileName, "$idHash-")
      }
      return "file://${target.absolutePath}"
    } catch (error: Throwable) {
      runCatching { tempFile.delete() }
      throw error
    } finally {
      if (software !== bitmap) software.recycle()
    }
  }

  private fun toSoftwareBitmap(bitmap: Bitmap): Bitmap {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || bitmap.config != Bitmap.Config.HARDWARE) return bitmap
    return bitmap.copy(Bitmap.Config.ARGB_8888, false)
      ?: throw IllegalStateException("미리보기를 만들지 못했어요.")
  }

  private fun pruneAlbumThumbCacheLocked(dir: File, keepName: String, idPrefix: String) {
    val items = dir.listFiles() ?: return
    val valid = ArrayList<File>(items.size)
    for (item in items) {
      val name = item.name
      if (!ALBUM_THUMB_REGEX.matches(name)) continue
      if (isSymlink(item) || !item.isFile) continue
      if (name != keepName && name.startsWith(idPrefix)) {
        item.delete()
        continue
      }
      valid.add(item)
    }
    if (valid.size <= ALBUM_THUMB_SOFT_CAP) return
    valid.sortBy { it.lastModified() }
    var toRemove = valid.size - ALBUM_THUMB_PRUNE_TARGET
    for (item in valid) {
      if (toRemove <= 0) break
      if (item.name == keepName) continue
      if (item.delete()) toRemove--
    }
  }

  fun loadThumbnailBitmap(ctx: Context, uri: Uri, maxEdge: Int): Bitmap? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val loaded = runCatching {
        ctx.contentResolver.loadThumbnail(uri, Size(maxEdge, maxEdge), null)
      }.getOrNull()
      if (loaded != null) return loaded
    }
    return decodeDownsampledBitmap(ctx, uri, maxEdge)
  }

  private fun readExifOrientation(ctx: Context, uri: Uri): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return ExifInterface.ORIENTATION_NORMAL
    return runCatching {
      ctx.contentResolver.openInputStream(uri)?.use { stream ->
        ExifInterface(stream).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } ?: ExifInterface.ORIENTATION_NORMAL
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
  }

  private fun exifMatrix(orientation: Int, scale: Float): Matrix? {
    val matrix = Matrix()
    val rotated = when (orientation) {
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> { matrix.postScale(-1f, 1f); true }
      ExifInterface.ORIENTATION_ROTATE_180 -> { matrix.postRotate(180f); true }
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> { matrix.postScale(1f, -1f); true }
      ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f); true }
      ExifInterface.ORIENTATION_ROTATE_90 -> { matrix.postRotate(90f); true }
      ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f); true }
      ExifInterface.ORIENTATION_ROTATE_270 -> { matrix.postRotate(270f); true }
      else -> false
    }
    if (!rotated) return null
    if (scale < 1f) matrix.postScale(scale, scale)
    return matrix
  }

  private fun decodeDownsampledBitmap(ctx: Context, uri: Uri, maxEdge: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    runCatching {
      ctx.contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, bounds)
      }
    }.getOrNull() ?: return null
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxEdge || bounds.outHeight / (sample * 2) >= maxEdge) {
      sample *= 2
    }
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    val decoded = runCatching {
      ctx.contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, options)
      }
    }.getOrNull() ?: return null

    val maxDim = maxOf(decoded.width, decoded.height)
    val scale = if (maxDim > maxEdge) maxEdge.toFloat() / maxDim.toFloat() else 1f
    val matrix = exifMatrix(readExifOrientation(ctx, uri), scale)
    if (matrix == null && maxDim <= maxEdge) return decoded

    var scaled: Bitmap? = null
    return try {
      scaled = if (matrix != null) {
        Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
      } else {
        val scaledW = maxOf(1, (decoded.width * scale).toInt())
        val scaledH = maxOf(1, (decoded.height * scale).toInt())
        Bitmap.createScaledBitmap(decoded, scaledW, scaledH, true)
      }
      scaled
    } finally {
      if (scaled !== decoded) decoded.recycle()
    }
  }

  private fun sha256HexPrefix(input: String, byteCount: Int): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
    val count = minOf(byteCount, digest.size)
    val sb = StringBuilder(count * 2)
    for (i in 0 until count) {
      val value = digest[i].toInt() and 0xFF
      sb.append(HEX_CHARS[value ushr 4])
      sb.append(HEX_CHARS[value and 0x0F])
    }
    return sb.toString()
  }

  private const val HEX_CHARS = "0123456789abcdef"
}
