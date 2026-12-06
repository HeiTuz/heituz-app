package com.heituz.vision

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest

object HeituzVision {
  private const val TAG = "HeituzVision"

  @Volatile
  private var appContext: Context? = null

  @JvmStatic
  fun init(context: Context) {
    appContext = context.applicationContext
  }

  internal fun requireContext(): Context {
    return appContext ?: throw VisionError.Model("HeituzVision.init(context) must be called before detection")
  }

  @JvmStatic
  fun detectImage(path: String): ByteBuffer {
    return VisionImageSource.open(path).use { source ->
      val detection = VisionDetectionPipeline.detect(source)
      DetectBinEncoder.encode(detection)
    }
  }

  @JvmStatic
  fun prepareImage(path: String, outputPath: String): IntArray {
    val outFile = File(normalizeFilePath(outputPath))
    outFile.parentFile?.mkdirs()
    val tmpFile = File(outFile.parentFile, "${outFile.name}.tmp")
    return VisionImageSource.open(path).use { source ->
      try {
        FileOutputStream(tmpFile).use { stream ->
          if (!source.bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) {
            throw VisionError.Decode("cannot encode the working image")
          }
          stream.fd.sync()
        }
        replaceAtomically(tmpFile, outFile)
        intArrayOf(
          source.original.width,
          source.original.height,
          source.input.width,
          source.input.height,
        )
      } catch (t: Throwable) {
        tmpFile.delete()
        throw t
      }
    }
  }

  @JvmStatic
  fun runFixtures(): Int {
    val context = requireContext()
    val root = File(context.cacheDir, "retouch-d1")
    val inputsDir = File(root, "inputs")
    val resultsDir = File(root, "results")
    val files = inputsDir.listFiles { file -> file.isFile && !file.name.startsWith(".") }
      ?.sortedBy { it.name }
      .orEmpty()
    if (files.isEmpty()) {
      throw VisionError.Decode("G3 입력이 없습니다")
    }
    if (!resultsDir.exists() && !resultsDir.mkdirs()) {
      throw VisionError.Decode("cannot create ${resultsDir.path}")
    }
    writeModelManifest(context, resultsDir)
    Log.i(TAG, "HTR_D1_BEGIN")
    for (file in files) {
      val encoded = detectImage(file.absolutePath)
      val stem = file.name.substringBeforeLast('.')
      val outFile = File(resultsDir, "$stem.detect.bin")
      writeBufferAtomically(encoded, outFile)
    }
    Log.i(TAG, "HTR_D1_END")
    return files.size
  }

  private fun writeModelManifest(context: Context, resultsDir: File) {
    val models = JSONArray()
    for (assetPath in VisionDetectors.MODEL_ASSETS) {
      val digest = sha256Asset(context, assetPath)
      models.put(
        JSONObject()
          .put("path", assetPath)
          .put("sha256", digest),
      )
    }
    val manifest = JSONObject()
      .put("header", JSONObject().put("models", models))
      .toString()
      .toByteArray(Charsets.UTF_8)
    writeBufferAtomically(ByteBuffer.wrap(manifest), File(resultsDir, "detect-manifest.json"))
  }

  private fun sha256Asset(context: Context, assetPath: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val chunk = ByteArray(16 * 1024)
    try {
      context.assets.open(assetPath).use { input ->
        while (true) {
          val read = input.read(chunk)
          if (read <= 0) break
          digest.update(chunk, 0, read)
        }
      }
    } catch (error: Throwable) {
      throw VisionError.Model("검출 모델이 앱에 없습니다: $assetPath", error)
    }
    return toHex(digest.digest())
  }

  private fun toHex(bytes: ByteArray): String {
    val digits = "0123456789abcdef"
    val out = CharArray(bytes.size * 2)
    for (i in bytes.indices) {
      val value = bytes[i].toInt() and 0xFF
      out[i * 2] = digits[value ushr 4]
      out[i * 2 + 1] = digits[value and 0x0F]
    }
    return String(out)
  }

  private fun writeBufferAtomically(buffer: ByteBuffer, target: File) {
    val tmp = File(target.parentFile, "${target.name}.tmp")
    val view = buffer.duplicate()
    try {
      FileOutputStream(tmp).use { output ->
        output.channel.use { channel ->
          while (view.hasRemaining()) {
            channel.write(view)
          }
          channel.force(false)
        }
      }
      replaceAtomically(tmp, target)
    } catch (t: Throwable) {
      tmp.delete()
      throw t
    }
  }

  private fun replaceAtomically(tmp: File, target: File) {
    if (!tmp.renameTo(target)) {
      throw VisionError.Decode("cannot write ${target.path}")
    }
  }
}
