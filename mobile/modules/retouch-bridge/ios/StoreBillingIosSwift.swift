import Foundation
import StoreKit

@objc(HeituzStoreBillingSwift)
public final class HeituzStoreBillingSwift: NSObject {
  @objc(fetchProducts:completion:)
  public static func fetchProducts(
    _ productIdsJson: String,
    completion: @escaping @Sendable (String?, String?) -> Void
  ) {
    guard let data = productIdsJson.data(using: .utf8),
          let ids = try? JSONDecoder().decode([String].self, from: data) else {
      completion(nil, "STORE_INVALID_PRODUCT_IDS")
      return
    }

    Task {
      do {
        let products = try await Product.products(for: ids)
        var order: [String: Int] = [:]
        for (idx, id) in ids.enumerated() where order[id] == nil {
          order[id] = idx
        }
        let sorted = products.sorted { (order[$0.id] ?? Int.max) < (order[$1.id] ?? Int.max) }
        let items: [[String: Any]] = sorted.map { product in
          [
            "id": product.id,
            "displayName": product.displayName,
            "displayPrice": product.displayPrice,
            "currencyCode": product.priceFormatStyle.currencyCode,
            "kind": productKind(product),
          ]
        }
        completion(try encodeJson(items), nil)
      } catch {
        completion(nil, mapStoreError(error))
      }
    }
  }

  @objc(purchase:completion:)
  public static func purchase(
    _ productId: String,
    completion: @escaping @Sendable (String?, String?) -> Void
  ) {
    Task {
      do {
        guard let product = try await Product.products(for: [productId]).first else {
          completion(nil, "STORE_PRODUCT_NOT_FOUND")
          return
        }
        let result = try await product.purchase()
        switch result {
        case .success(let verification):
          switch verification {
          case .verified(let tx):
            // Leave the transaction unfinished until the cloud server verifies and grants credits.
            let payload: [String: Any] = [
              "store": "app_store",
              "productId": tx.productID,
              "transactionId": String(tx.id),
              "receiptData": verification.jwsRepresentation,
              "kind": productKind(product),
            ]
            completion(try encodeJson(payload), nil)
          case .unverified(_, _):
            completion(nil, "STORE_RECEIPT_INVALID")
          }
        case .userCancelled:
          completion(nil, "STORE_PURCHASE_CANCELLED")
        case .pending:
          completion(nil, "STORE_PURCHASE_PENDING")
        @unknown default:
          completion(nil, "STORE_BILLING_FAILED")
        }
      } catch {
        completion(nil, mapStoreError(error))
      }
    }
  }

  @objc(restorePurchases:)
  public static func restorePurchases(
    completion: @escaping @Sendable (String?, String?) -> Void
  ) {
    Task {
      do {
        try? await AppStore.sync()
        var seen = Set<String>()
        var receipts: [[String: String]] = []

        for await verification in Transaction.currentEntitlements {
          appendVerifiedReceipt(verification, seen: &seen, receipts: &receipts)
        }
        for await verification in Transaction.unfinished {
          appendVerifiedReceipt(verification, seen: &seen, receipts: &receipts)
        }

        let payload: [String: Any] = [
          "store": "app_store",
          "receipts": receipts,
        ]
        completion(try encodeJson(payload), nil)
      } catch {
        completion(nil, mapStoreError(error))
      }
    }
  }

  @objc(finishTransaction:completion:)
  public static func finishTransaction(
    _ payloadJson: String,
    completion: @escaping @Sendable (String?, String?) -> Void
  ) {
    guard let data = payloadJson.data(using: .utf8),
          let dict = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
          let targetId = dict["transactionId"] as? String,
          !targetId.isEmpty else {
      completion(nil, "STORE_INVALID_TRANSACTION_ID")
      return
    }

    Task {
      for await verification in Transaction.unfinished {
        if case .verified(let tx) = verification, String(tx.id) == targetId {
          await tx.finish()
          break
        }
      }
      completion("{\"finished\":true}", nil)
    }
  }

  private static func productKind(_ product: Product) -> String {
    product.type == .autoRenewable ? "subscription" : "pack"
  }

  private static func appendVerifiedReceipt(
    _ verification: VerificationResult<Transaction>,
    seen: inout Set<String>,
    receipts: inout [[String: String]]
  ) {
    guard case .verified(let tx) = verification else {
      return
    }
    let txId = String(tx.id)
    guard seen.insert(txId).inserted else {
      return
    }
    receipts.append([
      "productId": tx.productID,
      "transactionId": txId,
      "receiptData": verification.jwsRepresentation,
    ])
  }

  private static func encodeJson(_ object: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: object, options: [])
    guard let text = String(data: data, encoding: .utf8) else {
      throw NSError(domain: "HeituzStoreBilling", code: -1)
    }
    return text
  }

  private static func mapStoreError(_ error: Error) -> String {
    if let storeError = error as? StoreKitError {
      switch storeError {
      case .userCancelled:
        return "STORE_PURCHASE_CANCELLED"
      case .networkError:
        return "STORE_NETWORK_ERROR"
      case .systemError:
        return "STORE_SYSTEM_ERROR"
      case .notAvailableInStorefront:
        return "STORE_NOT_AVAILABLE"
      case .notEntitled:
        return "STORE_NOT_ENTITLED"
      default:
        return "STORE_BILLING_FAILED"
      }
    }
    return "STORE_BILLING_FAILED"
  }
}
