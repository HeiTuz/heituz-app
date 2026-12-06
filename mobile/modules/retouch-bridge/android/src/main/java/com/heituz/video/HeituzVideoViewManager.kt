package com.heituz.video

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class HeituzVideoViewManager : SimpleViewManager<HeituzVideoView>() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(reactContext: ThemedReactContext): HeituzVideoView =
    HeituzVideoView(reactContext)

  @ReactProp(name = "uri")
  fun setUri(view: HeituzVideoView, uri: String?) {
    view.setSource(uri)
  }

  @ReactProp(name = "muted", defaultBoolean = true)
  fun setMuted(view: HeituzVideoView, muted: Boolean) {
    view.setMuted(muted)
  }

  override fun onDropViewInstance(view: HeituzVideoView) {
    view.release()
    super.onDropViewInstance(view)
  }

  companion object {
    const val REACT_CLASS = "HeituzVideoView"
  }
}
