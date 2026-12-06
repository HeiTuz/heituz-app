package com.heituz.video

import android.content.Context
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.view.Surface
import android.view.TextureView

class HeituzVideoView(context: Context) : TextureView(context), TextureView.SurfaceTextureListener {
  private var player: MediaPlayer? = null
  private var surface: Surface? = null
  private var source: String? = null
  private var muted = true

  init {
    surfaceTextureListener = this
  }

  fun setSource(uri: String?) {
    if (uri == source) return
    source = uri
    restart()
  }

  fun setMuted(value: Boolean) {
    muted = value
    applyVolume()
  }

  fun release() {
    runCatching { player?.release() }
    player = null
    surface?.release()
    surface = null
  }

  private fun applyVolume() {
    val level = if (muted) 0f else 1f
    runCatching { player?.setVolume(level, level) }
  }

  private fun restart() {
    runCatching { player?.release() }
    player = null
    val target = surface ?: return
    val uri = source?.takeIf { it.isNotEmpty() } ?: return
    val next = MediaPlayer()
    player = next
    try {
      next.setSurface(target)
      next.setDataSource(context, Uri.parse(uri))
      next.isLooping = true
      next.setOnPreparedListener { prepared ->
        if (player !== prepared) return@setOnPreparedListener
        applyVolume()
        prepared.start()
      }
      next.setOnErrorListener { failed, _, _ ->
        runCatching { failed.release() }
        if (player === failed) player = null
        true
      }
      next.prepareAsync()
    } catch (_: Exception) {
      runCatching { next.release() }
      player = null
    }
  }

  override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
    surface?.release()
    surface = Surface(texture)
    restart()
  }

  override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit

  override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
    release()
    return true
  }

  override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
}
