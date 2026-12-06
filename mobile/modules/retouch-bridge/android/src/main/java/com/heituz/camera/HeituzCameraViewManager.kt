package com.heituz.camera

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class HeituzCameraViewManager : SimpleViewManager<HeituzCameraPreviewView>() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(reactContext: ThemedReactContext): HeituzCameraPreviewView =
    HeituzCameraPreviewView(reactContext)

  @ReactProp(name = "active", defaultBoolean = false)
  fun setActive(view: HeituzCameraPreviewView, active: Boolean) {
    view.setActive(active)
  }

  @ReactProp(name = "cut", defaultInt = 0)
  fun setCut(view: HeituzCameraPreviewView, cut: Int) {
    view.setCut(cut)
  }

  override fun onDropViewInstance(view: HeituzCameraPreviewView) {
    view.release()
    super.onDropViewInstance(view)
  }

  companion object {
    const val REACT_CLASS = "HeituzCameraPreview"
  }
}
