package com.heituz.photo

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException

internal object HeituzPhotoSave {
  private const val COPY_BUFFER_BYTES = 64 * 1024

  fun saveToGallery(ctx: Context, source: File): Boolean {
    val (ext, mimeType) = HeituzPhotoFiles.saveExtensionAndMime(source)
    val displayName = "HeiTuz_${System.currentTimeMillis()}.$ext"
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      savePhotoScoped(ctx, source, displayName, mimeType)
    } else {
      savePhotoLegacy(ctx, source, displayName, mimeType)
    }
  }

  private fun savePhotoScoped(
    ctx: Context,
    source: File,
    displayName: String,
    mimeType: String,
  ): Boolean {
    val resolver = ctx.contentResolver
    val isVideo = mimeType.startsWith("video/")
    val collection = if (isVideo) {
      MediaStore.Video.Media.EXTERNAL_CONTENT_URI
    } else {
      MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    }
    val folder = if (isVideo) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
      put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
      put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/HeiTuz")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(collection, values)
      ?: throw IllegalStateException("HeiTuzPhotoLibrary.savePhoto(): 사진을 사진첩에 저장하지 못했어요.")
    try {
      val output = resolver.openOutputStream(uri)
        ?: throw IOException("사진첩 저장 스트림을 열지 못했어요.")
      output.use { out ->
        FileInputStream(source).use { input -> input.copyTo(out, COPY_BUFFER_BYTES) }
        out.flush()
      }
      val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      resolver.update(uri, done, null, null)
      return true
    } catch (error: Throwable) {
      runCatching { resolver.delete(uri, null, null) }
      throw IllegalStateException(
        "HeiTuzPhotoLibrary.savePhoto(): ${error.message ?: "사진을 사진첩에 저장하지 못했어요."}",
        error,
      )
    }
  }

  @Suppress("DEPRECATION")
  private fun savePhotoLegacy(
    ctx: Context,
    source: File,
    displayName: String,
    mimeType: String,
  ): Boolean {
    val folder = if (mimeType.startsWith("video/")) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES
    val pictures = Environment.getExternalStoragePublicDirectory(folder)
    val albumDir = File(pictures, "HeiTuz")
    if (!albumDir.exists() && !albumDir.mkdirs() && !albumDir.exists()) {
      throw IllegalStateException("HeiTuzPhotoLibrary.savePhoto(): 저장 폴더를 만들지 못했어요.")
    }
    val dest = File(albumDir, displayName)
    try {
      FileOutputStream(dest).use { out ->
        FileInputStream(source).use { input -> input.copyTo(out, COPY_BUFFER_BYTES) }
        out.flush()
      }
      MediaScannerConnection.scanFile(ctx, arrayOf(dest.absolutePath), arrayOf(mimeType), null)
      return true
    } catch (error: Throwable) {
      runCatching { dest.delete() }
      throw IllegalStateException(
        "HeiTuzPhotoLibrary.savePhoto(): ${error.message ?: "사진을 사진첩에 저장하지 못했어요."}",
        error,
      )
    }
  }
}
