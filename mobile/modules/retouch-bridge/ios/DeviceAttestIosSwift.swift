import CryptoKit
import DeviceCheck
import Foundation
import Security

@objc(HeituzDeviceAttestSwift)
public final class HeituzDeviceAttestSwift: NSObject {
  private static let keychainService = "com.heituz.deviceattest"
  private static let keyIdAccount = "appattest_key_id"
  private static let registeredAccount = "appattest_registered"

  @objc(attest:forceNewKey:completion:)
  public static func attest(
    _ nonce: String,
    forceNewKey: Bool,
    completion: @escaping @Sendable (String?, String?) -> Void
  ) {
    guard DCAppAttestService.shared.isSupported else {
      completion(nil, "DEVICE_ATTEST_UNSUPPORTED")
      return
    }

    let clientDataHash = Data(SHA256.hash(data: Data(nonce.utf8)))
    Task {
      do {
        let savedKeyId = readKeychainValue(account: keyIdAccount)
        let isAttested = readKeychainValue(account: registeredAccount) == "1"
        let deviceCheckToken = await fetchDeviceCheckToken()
        let payload: [String: Any]

        if forceNewKey || savedKeyId == nil {
          let newKeyId = try await DCAppAttestService.shared.generateKey()
          saveKeychainValue(newKeyId, account: keyIdAccount)
          saveKeychainValue("0", account: registeredAccount)
          payload = try await attestKeyPayload(
            keyId: newKeyId,
            clientDataHash: clientDataHash,
            deviceCheckToken: deviceCheckToken
          )
        } else if let existingKeyId = savedKeyId, isAttested {
          let assertData = try await DCAppAttestService.shared.generateAssertion(
            existingKeyId,
            clientDataHash: clientDataHash
          )
          var dict: [String: Any] = [
            "platform": "ios",
            "keyId": existingKeyId,
            "assertion": assertData.base64EncodedString(),
            "clientData": nonce,
          ]
          if let deviceCheckToken {
            dict["deviceCheckToken"] = deviceCheckToken
          }
          payload = dict
        } else if let existingKeyId = savedKeyId {
          payload = try await attestKeyPayload(
            keyId: existingKeyId,
            clientDataHash: clientDataHash,
            deviceCheckToken: deviceCheckToken
          )
        } else {
          completion(nil, "DEVICE_ATTEST_FAILED")
          return
        }

        let json = try encodeJsonObject(payload)
        completion(json, nil)
      } catch let dcError as DCError {
        completion(nil, mapDeviceCheckError(dcError))
      } catch {
        completion(nil, "DEVICE_ATTEST_FAILED")
      }
    }
  }

  @objc(resetKey)
  public static func resetKey() -> Bool {
    deleteKeychainValue(account: keyIdAccount)
    deleteKeychainValue(account: registeredAccount)
    return true
  }

  private static func attestKeyPayload(
    keyId: String,
    clientDataHash: Data,
    deviceCheckToken: String?
  ) async throws -> [String: Any] {
    let attData = try await DCAppAttestService.shared.attestKey(
      keyId,
      clientDataHash: clientDataHash
    )
    saveKeychainValue("1", account: registeredAccount)
    var dict: [String: Any] = [
      "platform": "ios",
      "keyId": keyId,
      "attestationObject": attData.base64EncodedString(),
    ]
    if let deviceCheckToken {
      dict["deviceCheckToken"] = deviceCheckToken
    }
    return dict
  }

  private static func fetchDeviceCheckToken() async -> String? {
    guard DCDevice.current.isSupported else {
      return nil
    }
    guard let tokenData = try? await DCDevice.current.generateToken(), !tokenData.isEmpty else {
      return nil
    }
    return tokenData.base64EncodedString()
  }

  private static func mapDeviceCheckError(_ error: DCError) -> String {
    switch error.code {
    case .featureUnsupported:
      return "DEVICE_ATTEST_UNSUPPORTED"
    case .invalidKey:
      _ = resetKey()
      return "DEVICE_ATTEST_INVALID_KEY"
    case .serverUnavailable:
      return "DEVICE_ATTEST_UNAVAILABLE"
    case .invalidInput:
      return "DEVICE_ATTEST_INVALID_INPUT"
    default:
      return "DEVICE_ATTEST_FAILED"
    }
  }

  private static func encodeJsonObject(_ object: [String: Any]) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: object, options: [])
    guard let text = String(data: data, encoding: .utf8) else {
      throw NSError(domain: "HeituzDeviceAttest", code: -1)
    }
    return text
  }

  private static func readKeychainValue(account: String) -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return String(data: data, encoding: .utf8)
  }

  private static func saveKeychainValue(_ value: String, account: String) {
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: account,
    ]
    let data = Data(value.utf8)
    let updateAttributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = SecItemUpdate(baseQuery as CFDictionary, updateAttributes as CFDictionary)
    if status == errSecItemNotFound {
      var addQuery = baseQuery
      addQuery[kSecValueData as String] = data
      addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      SecItemAdd(addQuery as CFDictionary, nil)
    }
  }

  private static func deleteKeychainValue(account: String) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: account,
    ]
    SecItemDelete(query as CFDictionary)
  }
}
