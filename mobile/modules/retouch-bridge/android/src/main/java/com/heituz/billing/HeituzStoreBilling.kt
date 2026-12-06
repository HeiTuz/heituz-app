package com.heituz.billing

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object HeituzStoreBilling {
  private const val CONNECT_TIMEOUT_SECONDS = 10L
  private const val QUERY_TIMEOUT_SECONDS = 15L
  private const val PURCHASE_TIMEOUT_SECONDS = 180L
  private const val KIND_SUBSCRIPTION = "subscription"
  private const val KIND_PACK = "pack"

  private data class BillingPurchaseOutcome(
    val store: String,
    val productId: String,
    val transactionId: String,
    val receiptData: String,
    val kind: String,
  )

  private data class PendingPurchaseRequest(
    val productId: String,
    val future: CompletableFuture<BillingPurchaseOutcome>,
  )

  private val initialized = AtomicBoolean(false)
  private val purchaseBusy = AtomicBoolean(false)
  private val clientLock = Any()
  private val connectLock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val productDetailsCache = ConcurrentHashMap<String, ProductDetails>()
  private val productKinds = ConcurrentHashMap<String, String>()
  private val pendingPurchase = AtomicReference<PendingPurchaseRequest?>(null)

  @Volatile private var appContext: Context? = null
  @Volatile private var currentActivityRef: WeakReference<Activity>? = null
  @Volatile private var billingClient: BillingClient? = null

  private val purchasesUpdatedListener = PurchasesUpdatedListener { billingResult, purchases ->
    val pending = pendingPurchase.getAndSet(null) ?: return@PurchasesUpdatedListener
    when (billingResult.responseCode) {
      BillingClient.BillingResponseCode.OK -> {
        val matched = purchases?.firstOrNull { it.products.contains(pending.productId) }
        if (matched == null) {
          pending.future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
          return@PurchasesUpdatedListener
        }
        when (matched.purchaseState) {
          Purchase.PurchaseState.PENDING -> {
            pending.future.completeExceptionally(IllegalStateException("STORE_PURCHASE_PENDING"))
          }
          Purchase.PurchaseState.PURCHASED -> {
            val transactionId = matched.orderId?.takeIf { it.isNotEmpty() } ?: matched.purchaseToken
            pending.future.complete(
              BillingPurchaseOutcome(
                store = "play",
                productId = pending.productId,
                transactionId = transactionId,
                receiptData = matched.purchaseToken,
                kind = kindForId(pending.productId),
              ),
            )
          }
          else -> {
            pending.future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
          }
        }
      }
      BillingClient.BillingResponseCode.USER_CANCELED -> {
        pending.future.completeExceptionally(IllegalStateException("STORE_PURCHASE_CANCELLED"))
      }
      else -> {
        pending.future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
      }
    }
  }

  private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
      currentActivityRef = WeakReference(activity)
    }

    override fun onActivityStarted(activity: Activity) = Unit

    override fun onActivityResumed(activity: Activity) {
      currentActivityRef = WeakReference(activity)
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

  @JvmStatic
  fun init(app: Application) {
    if (!initialized.compareAndSet(false, true)) return
    appContext = app.applicationContext
    app.registerActivityLifecycleCallbacks(lifecycleCallbacks)
  }

  @JvmStatic
  fun fetchProducts(productIdsJson: String): String {
    val ctx = requireContext()
    val requestedIds = parseProductIds(productIdsJson)
    if (requestedIds.isEmpty()) return "[]"

    val subIds = requestedIds.filter { isSubscriptionId(it) }
    val inappIds = requestedIds.filter { !isSubscriptionId(it) }

    val client = ensureConnected(ctx)
    val byId = LinkedHashMap<String, ProductDetails>(requestedIds.size)
    if (subIds.isNotEmpty()) {
      for (details in queryProductDetailsByType(client, subIds, BillingClient.ProductType.SUBS)) {
        byId[details.productId] = details
      }
    }
    if (inappIds.isNotEmpty()) {
      for (details in queryProductDetailsByType(client, inappIds, BillingClient.ProductType.INAPP)) {
        byId[details.productId] = details
      }
    }

    val result = JSONArray()
    for (id in requestedIds) {
      val details = byId[id] ?: continue
      result.put(productToJson(details))
    }
    return result.toString()
  }

  @JvmStatic
  fun purchase(productId: String): String {
    val ctx = requireContext()
    val trimmedId = productId.trim()
    if (trimmedId.isEmpty()) {
      throw IllegalArgumentException("STORE_PRODUCT_NOT_FOUND")
    }
    if (!purchaseBusy.compareAndSet(false, true)) {
      throw IllegalStateException("STORE_PURCHASE_BUSY")
    }
    try {
      val client = ensureConnected(ctx)
      val details = productDetailsCache[trimmedId] ?: fetchSingleProduct(client, trimmedId)
      val activity = currentActivity() ?: throw IllegalStateException("STORE_BILLING_UNAVAILABLE")

      val productParamsBuilder = BillingFlowParams.ProductDetailsParams.newBuilder()
        .setProductDetails(details)
      if (details.productType == BillingClient.ProductType.SUBS) {
        val offerToken = details.subscriptionOfferDetails?.firstOrNull()?.offerToken
        if (offerToken.isNullOrEmpty()) {
          throw IllegalStateException("STORE_PRODUCT_NOT_FOUND")
        }
        productParamsBuilder.setOfferToken(offerToken)
      }
      val flowParams = BillingFlowParams.newBuilder()
        .setProductDetailsParamsList(listOf(productParamsBuilder.build()))
        .build()

      val future = CompletableFuture<BillingPurchaseOutcome>()
      pendingPurchase.set(PendingPurchaseRequest(productId = trimmedId, future = future))

      mainHandler.post {
        if (activity.isFinishing || activity.isDestroyed) {
          future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
          return@post
        }
        val launchResult = runCatching { client.launchBillingFlow(activity, flowParams) }
          .getOrElse { error ->
            future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE", error))
            return@post
          }
        if (launchResult.responseCode != BillingClient.BillingResponseCode.OK) {
          val code = if (launchResult.responseCode == BillingClient.BillingResponseCode.USER_CANCELED) {
            "STORE_PURCHASE_CANCELLED"
          } else {
            "STORE_BILLING_UNAVAILABLE"
          }
          future.completeExceptionally(IllegalStateException(code))
        }
      }

      val outcome = awaitFuture(future, PURCHASE_TIMEOUT_SECONDS, "STORE_BILLING_UNAVAILABLE")
      return JSONObject()
        .put("store", outcome.store)
        .put("productId", outcome.productId)
        .put("transactionId", outcome.transactionId)
        .put("receiptData", outcome.receiptData)
        .put("kind", outcome.kind)
        .toString()
    } finally {
      pendingPurchase.set(null)
      purchaseBusy.set(false)
    }
  }

  @JvmStatic
  fun restorePurchases(): String {
    val ctx = requireContext()
    val client = ensureConnected(ctx)
    val subs = queryPurchasesByType(client, BillingClient.ProductType.SUBS)
    val inapp = queryPurchasesByType(client, BillingClient.ProductType.INAPP)

    val receipts = JSONArray()
    val seen = HashSet<String>()
    for (purchase in subs + inapp) {
      if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED) continue
      val token = purchase.purchaseToken
      if (token.isEmpty()) continue
      val transactionId = purchase.orderId?.takeIf { it.isNotEmpty() } ?: token
      for (productId in purchase.products) {
        if (productId.isEmpty()) continue
        if (!seen.add("$productId\u0000$token")) continue
        receipts.put(
          JSONObject()
            .put("productId", productId)
            .put("transactionId", transactionId)
            .put("receiptData", token),
        )
      }
    }
    return JSONObject()
      .put("store", "play")
      .put("receipts", receipts)
      .toString()
  }

  @JvmStatic
  fun finishTransaction(payloadJson: String): String {
    val ctx = requireContext()
    val payload = runCatching { JSONObject(payloadJson) }
      .getOrElse { throw IllegalArgumentException("STORE_FINISH_PAYLOAD_INVALID") }
    val receiptData = payload.optString("receiptData", "").trim()
    val kind = payload.optString("kind", "").trim()
    if (receiptData.isEmpty()) {
      throw IllegalArgumentException("STORE_FINISH_PAYLOAD_INVALID")
    }

    val client = ensureConnected(ctx)
    val future = CompletableFuture<BillingResult>()
    if (kind == KIND_PACK) {
      val params = ConsumeParams.newBuilder()
        .setPurchaseToken(receiptData)
        .build()
      client.consumeAsync(params) { billingResult, _ ->
        future.complete(billingResult)
      }
    } else {
      val params = AcknowledgePurchaseParams.newBuilder()
        .setPurchaseToken(receiptData)
        .build()
      client.acknowledgePurchase(params) { billingResult ->
        future.complete(billingResult)
      }
    }

    val result = awaitFuture(future, QUERY_TIMEOUT_SECONDS, "STORE_BILLING_UNAVAILABLE")
    if (result.responseCode != BillingClient.BillingResponseCode.OK) {
      throw IllegalStateException("STORE_BILLING_FINISH_FAILED (${result.responseCode})")
    }
    return "{\"finished\":true}"
  }

  private fun requireContext(): Context =
    appContext ?: throw IllegalStateException("STORE_BILLING_UNAVAILABLE")

  private fun currentActivity(): Activity? {
    val activity = currentActivityRef?.get() ?: return null
    return if (activity.isFinishing || activity.isDestroyed) null else activity
  }

  private fun isSubscriptionId(productId: String): Boolean = productId.contains(".sub.")

  private fun kindForId(productId: String): String =
    productKinds[productId] ?: if (isSubscriptionId(productId)) KIND_SUBSCRIPTION else KIND_PACK

  private fun getOrCreateClient(ctx: Context): BillingClient {
    billingClient?.let { return it }
    synchronized(clientLock) {
      billingClient?.let { return it }
      val pendingParams = PendingPurchasesParams.newBuilder()
        .enableOneTimeProducts()
        .enablePrepaidPlans()
        .build()
      val created = BillingClient.newBuilder(ctx)
        .setListener(purchasesUpdatedListener)
        .enablePendingPurchases(pendingParams)
        .build()
      billingClient = created
      return created
    }
  }

  private fun ensureConnected(ctx: Context): BillingClient {
    val client = getOrCreateClient(ctx)
    if (client.isReady) return client
    synchronized(connectLock) {
      if (client.isReady) return client
      val future = CompletableFuture<Unit>()
      client.startConnection(object : BillingClientStateListener {
        override fun onBillingSetupFinished(billingResult: BillingResult) {
          if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
            future.complete(Unit)
          } else {
            future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
          }
        }

        override fun onBillingServiceDisconnected() {
          if (!future.isDone) {
            future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
          }
        }
      })
      awaitFuture(future, CONNECT_TIMEOUT_SECONDS, "STORE_BILLING_UNAVAILABLE")
      if (!client.isReady) {
        throw IllegalStateException("STORE_BILLING_UNAVAILABLE")
      }
      return client
    }
  }

  private fun parseProductIds(productIdsJson: String): List<String> {
    val array = runCatching { JSONArray(productIdsJson) }
      .getOrElse { throw IllegalArgumentException("STORE_PRODUCT_IDS_INVALID") }
    val seen = LinkedHashSet<String>(array.length())
    for (i in 0 until array.length()) {
      val id = array.optString(i, "").trim()
      if (id.isNotEmpty()) {
        seen.add(id)
      }
    }
    return seen.toList()
  }

  private fun queryProductDetailsByType(
    client: BillingClient,
    productIds: List<String>,
    productType: String,
  ): List<ProductDetails> {
    val products = productIds.map { id ->
      QueryProductDetailsParams.Product.newBuilder()
        .setProductId(id)
        .setProductType(productType)
        .build()
    }
    val params = QueryProductDetailsParams.newBuilder()
      .setProductList(products)
      .build()

    val future = CompletableFuture<List<ProductDetails>>()
    client.queryProductDetailsAsync(params) { billingResult, productDetailsList ->
      if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
        future.complete(productDetailsList)
      } else {
        future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
      }
    }

    val list = awaitFuture(future, QUERY_TIMEOUT_SECONDS, "STORE_BILLING_UNAVAILABLE")
    val kind = if (productType == BillingClient.ProductType.SUBS) KIND_SUBSCRIPTION else KIND_PACK
    for (details in list) {
      productDetailsCache[details.productId] = details
      productKinds[details.productId] = kind
    }
    return list
  }

  private fun fetchSingleProduct(client: BillingClient, productId: String): ProductDetails {
    val productType = if (isSubscriptionId(productId)) {
      BillingClient.ProductType.SUBS
    } else {
      BillingClient.ProductType.INAPP
    }
    val list = queryProductDetailsByType(client, listOf(productId), productType)
    return list.firstOrNull { it.productId == productId }
      ?: throw IllegalStateException("STORE_PRODUCT_NOT_FOUND")
  }

  private fun queryPurchasesByType(client: BillingClient, productType: String): List<Purchase> {
    val params = QueryPurchasesParams.newBuilder()
      .setProductType(productType)
      .build()
    val future = CompletableFuture<List<Purchase>>()
    client.queryPurchasesAsync(params) { billingResult, purchases ->
      if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
        future.complete(purchases)
      } else {
        future.completeExceptionally(IllegalStateException("STORE_BILLING_UNAVAILABLE"))
      }
    }
    return awaitFuture(future, QUERY_TIMEOUT_SECONDS, "STORE_BILLING_UNAVAILABLE")
  }

  private fun productToJson(details: ProductDetails): JSONObject {
    val isSub = details.productType == BillingClient.ProductType.SUBS
    val kind = if (isSub) KIND_SUBSCRIPTION else KIND_PACK
    var displayPrice = ""
    var currencyCode = ""
    if (isSub) {
      val phase = details.subscriptionOfferDetails
        ?.firstOrNull()
        ?.pricingPhases
        ?.pricingPhaseList
        ?.firstOrNull()
      if (phase != null) {
        displayPrice = phase.formattedPrice
        currencyCode = phase.priceCurrencyCode
      }
    } else {
      val offer = details.oneTimePurchaseOfferDetails
      if (offer != null) {
        displayPrice = offer.formattedPrice
        currencyCode = offer.priceCurrencyCode
      }
    }
    return JSONObject()
      .put("id", details.productId)
      .put("displayName", details.name.ifBlank { details.title })
      .put("displayPrice", displayPrice)
      .put("currencyCode", currencyCode)
      .put("kind", kind)
  }

  private fun <T> awaitFuture(
    future: CompletableFuture<T>,
    timeoutSeconds: Long,
    timeoutErrorCode: String,
  ): T {
    try {
      return future.get(timeoutSeconds, TimeUnit.SECONDS)
    } catch (error: ExecutionException) {
      val cause = error.cause
      if (cause is RuntimeException) throw cause
      throw IllegalStateException(timeoutErrorCode, cause ?: error)
    } catch (error: TimeoutException) {
      throw IllegalStateException(timeoutErrorCode, error)
    } catch (error: InterruptedException) {
      Thread.currentThread().interrupt()
      throw IllegalStateException(timeoutErrorCode, error)
    }
  }
}
