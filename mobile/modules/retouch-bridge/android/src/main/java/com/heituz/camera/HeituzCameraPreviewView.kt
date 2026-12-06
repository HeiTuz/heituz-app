package com.heituz.camera

import android.Manifest
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.Size
import android.view.Display
import android.view.Surface
import android.widget.FrameLayout
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.uimanager.ThemedReactContext
import com.heituz.photo.HeituzPhotoLibrary
import com.heituz.photo.HeituzPhotoPermissions

class HeituzCameraPreviewView(context: Context) : FrameLayout(context) {
  private val previewView = PreviewView(context).apply {
    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
  }

  private val analyzer = HeituzCameraAnalyzer { snapshot ->
    HeituzCamera.publishFrame(this, snapshot)
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val displayManager: DisplayManager? =
    context.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager

  private var active = false
  private var attached = false
  private var released = false
  private var bound = false
  private var bindGeneration = 0
  private var layoutPosted = false
  private var rebindPosted = false
  private var displayListenerRegistered = false

  private var cameraProvider: ProcessCameraProvider? = null
  private var boundAnalysis: ImageAnalysis? = null
  private var boundImageCapture: ImageCapture? = null
  private var boundUseCases: Array<UseCase> = emptyArray()
  private var boundDisplayId: Int = Display.INVALID_DISPLAY
  private var boundSmallestScreenWidthDp: Int = Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED
  private var boundScreenLayoutSize: Int = Configuration.SCREENLAYOUT_SIZE_UNDEFINED

  private val measureAndLayout = Runnable {
    layoutPosted = false
    if (width <= 0 || height <= 0) return@Runnable
    measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    layout(left, top, right, bottom)
  }

  private val rebindCamera = Runnable {
    rebindPosted = false
    if (!shouldBeBound()) return@Runnable
    stopCamera()
    startCamera()
  }

  private val displayListener = object : DisplayManager.DisplayListener {
    override fun onDisplayAdded(displayId: Int) = Unit

    override fun onDisplayRemoved(displayId: Int) {
      if (bound && displayId == boundDisplayId) {
        scheduleRebindCamera()
      }
    }

    override fun onDisplayChanged(displayId: Int) {
      if (!attached || released) return
      val activeDisplayId = currentDisplayId()
      if (
        activeDisplayId != Display.INVALID_DISPLAY &&
          displayId != activeDisplayId &&
          displayId != boundDisplayId
      ) {
        return
      }
      handleDisplayOrConfigChange()
    }
  }

  init {
    addView(previewView)
  }

  override fun requestLayout() {
    super.requestLayout()
    scheduleMeasureAndLayout()
  }

  override fun onConfigurationChanged(newConfig: Configuration?) {
    super.onConfigurationChanged(newConfig)
    handleDisplayOrConfigChange(newConfig ?: resources.configuration)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w > 0 && h > 0) {
      scheduleMeasureAndLayout()
      handleDisplayOrConfigChange()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    HeituzCamera.attachPreview(this)
    reconcileBinding()
  }

  override fun onDetachedFromWindow() {
    attached = false
    removeCallbacks(measureAndLayout)
    layoutPosted = false
    stopCamera()
    unregisterDisplayListener()
    HeituzCamera.detachPreview(this)
    super.onDetachedFromWindow()
  }

  fun setActive(value: Boolean) {
    if (active == value) return
    active = value
    reconcileBinding()
  }

  fun setCut(value: Int) {
    HeituzCamera.setTargetCut(value)
  }

  fun release() {
    released = true
    active = false
    removeCallbacks(measureAndLayout)
    layoutPosted = false
    stopCamera()
    unregisterDisplayListener()
    HeituzCamera.detachPreview(this)
  }

  internal fun postReconcile() {
    post { reconcileBinding() }
  }

  private fun scheduleMeasureAndLayout() {
    if (!layoutPosted && width > 0 && height > 0) {
      layoutPosted = true
      post(measureAndLayout)
    }
  }

  private fun scheduleRebindCamera() {
    if (!rebindPosted && shouldBeBound()) {
      rebindPosted = true
      post(rebindCamera)
    }
  }

  private fun registerDisplayListener() {
    if (displayListenerRegistered || !attached || released) return
    val manager = displayManager ?: return
    runCatching {
      manager.registerDisplayListener(displayListener, mainHandler)
      displayListenerRegistered = true
    }
  }

  private fun unregisterDisplayListener() {
    if (!displayListenerRegistered) return
    displayListenerRegistered = false
    runCatching { displayManager?.unregisterDisplayListener(displayListener) }
  }

  private fun currentDisplayId(): Int = display?.displayId ?: Display.INVALID_DISPLAY

  private fun currentRotation(): Int = display?.rotation ?: Surface.ROTATION_0

  private fun currentSmallestScreenWidthDp(config: Configuration = resources.configuration): Int =
    config.smallestScreenWidthDp

  private fun currentScreenLayoutSize(config: Configuration = resources.configuration): Int =
    config.screenLayout and Configuration.SCREENLAYOUT_SIZE_MASK

  private fun updateTargetRotations() {
    val rotation = display?.rotation ?: return
    boundAnalysis?.targetRotation = rotation
    boundImageCapture?.targetRotation = rotation
  }

  private fun hasDisplayOrFoldChanged(config: Configuration = resources.configuration): Boolean {
    if (!bound) return false
    val displayId = currentDisplayId()
    val displayChanged =
      boundDisplayId != Display.INVALID_DISPLAY &&
        displayId != Display.INVALID_DISPLAY &&
        displayId != boundDisplayId
    val smallestWidth = currentSmallestScreenWidthDp(config)
    val smallestWidthChanged =
      boundSmallestScreenWidthDp != Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED &&
        smallestWidth != Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED &&
        smallestWidth != boundSmallestScreenWidthDp
    val layoutSize = currentScreenLayoutSize(config)
    val layoutSizeChanged =
      boundScreenLayoutSize != Configuration.SCREENLAYOUT_SIZE_UNDEFINED &&
        layoutSize != Configuration.SCREENLAYOUT_SIZE_UNDEFINED &&
        layoutSize != boundScreenLayoutSize
    return displayChanged || smallestWidthChanged || layoutSizeChanged
  }

  private fun handleDisplayOrConfigChange(config: Configuration = resources.configuration) {
    if (!bound || !attached || released) return
    if (hasDisplayOrFoldChanged(config)) {
      scheduleRebindCamera()
    } else {
      updateTargetRotations()
    }
  }

  private fun shouldBeBound(): Boolean =
    !released &&
      active &&
      attached &&
      HeituzPhotoPermissions.isGranted(context, Manifest.permission.CAMERA)

  private fun reconcileBinding() {
    if (shouldBeBound()) {
      if (!bound) startCamera()
    } else {
      stopCamera()
    }
  }

  private fun startCamera() {
    val generation = ++bindGeneration
    val providerFuture = ProcessCameraProvider.getInstance(context)
    providerFuture.addListener(
      {
        if (generation != bindGeneration || !shouldBeBound()) return@addListener
        val provider = try {
          providerFuture.get()
        } catch (error: Throwable) {
          Log.w(TAG, "Failed to obtain CameraX provider: ${error.message}")
          return@addListener
        }
        bindUseCases(provider, generation)
      },
      ContextCompat.getMainExecutor(context),
    )
  }

  private fun bindUseCases(provider: ProcessCameraProvider, generation: Int) {
    if (generation != bindGeneration || !shouldBeBound()) return
    val lifecycleOwner = findLifecycleOwner() ?: return
    if (lifecycleOwner.lifecycle.currentState == Lifecycle.State.DESTROYED) return
    if (!runCatching { provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(false)) {
      return
    }

    val targetRotation = currentRotation()
    val preview = Preview.Builder().build().apply {
      setSurfaceProvider(previewView.surfaceProvider)
    }
    val resolutionSelector = ResolutionSelector.Builder()
      .setResolutionStrategy(
        ResolutionStrategy(
          Size(640, 480),
          ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
        ),
      )
      .build()
    val analysis = ImageAnalysis.Builder()
      .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
      .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
      .setResolutionSelector(resolutionSelector)
      .setTargetRotation(targetRotation)
      .build()
    analyzer.reset()
    analysis.setAnalyzer(HeituzCamera.analysisExecutor, analyzer)

    val imageCapture = ImageCapture.Builder()
      .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
      .setTargetRotation(targetRotation)
      .build()

    try {
      provider.unbindAll()
      provider.bindToLifecycle(
        lifecycleOwner,
        CameraSelector.DEFAULT_FRONT_CAMERA,
        preview,
        analysis,
        imageCapture,
      )
      cameraProvider = provider
      boundAnalysis = analysis
      boundImageCapture = imageCapture
      boundUseCases = arrayOf(preview, analysis, imageCapture)
      boundDisplayId = currentDisplayId()
      boundSmallestScreenWidthDp = currentSmallestScreenWidthDp()
      boundScreenLayoutSize = currentScreenLayoutSize()
      bound = true
      registerDisplayListener()
      HeituzCamera.setActiveCapture(this, imageCapture)
      scheduleMeasureAndLayout()
    } catch (error: Throwable) {
      Log.w(TAG, "Failed to bind CameraX use cases: ${error.message}")
      runCatching { analysis.clearAnalyzer() }
      boundAnalysis = null
      boundImageCapture = null
      boundDisplayId = Display.INVALID_DISPLAY
      boundSmallestScreenWidthDp = Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED
      boundScreenLayoutSize = Configuration.SCREENLAYOUT_SIZE_UNDEFINED
      bound = false
      HeituzCamera.clearActiveCapture(this)
    }
  }

  private fun stopCamera() {
    bindGeneration++
    removeCallbacks(rebindCamera)
    rebindPosted = false
    unregisterDisplayListener()
    boundAnalysis?.let { analysis ->
      runCatching { analysis.clearAnalyzer() }
    }
    boundAnalysis = null
    boundImageCapture = null
    boundDisplayId = Display.INVALID_DISPLAY
    boundSmallestScreenWidthDp = Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED
    boundScreenLayoutSize = Configuration.SCREENLAYOUT_SIZE_UNDEFINED
    val provider = cameraProvider
    val useCases = boundUseCases
    boundUseCases = emptyArray()
    cameraProvider = null
    if (provider != null && useCases.isNotEmpty()) {
      runCatching { provider.unbind(*useCases) }
    }
    bound = false
    analyzer.reset()
    HeituzCamera.clearActiveCapture(this)
  }

  private fun findLifecycleOwner(): LifecycleOwner? {
    val reactActivity = (context as? ThemedReactContext)?.currentActivity
    if (reactActivity is LifecycleOwner) return reactActivity
    var current: Context? = context
    while (current is ContextWrapper) {
      if (current is LifecycleOwner) return current
      current = current.baseContext
    }
    return HeituzPhotoLibrary.currentActivity()
  }

  companion object {
    private const val TAG = "HeituzCameraPreviewView"
  }
}
