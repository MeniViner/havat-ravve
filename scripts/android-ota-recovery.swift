// macOS owner tool. The RSA private key remains a non-exportable Keychain item.
// init/public return PKCS#1 public DER. sign reads bytes from stdin and returns a signature.
import Foundation
import Security

let label = "Havat Ravve Android OTA recovery v1"
let tag = Data("com.menis10tec.havatravve.ota.recovery.v1".utf8)
func stop(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}
let mode = CommandLine.arguments.dropFirst().first ?? ""
guard ["init", "public", "sign"].contains(mode) else { stop("Expected init, public or sign") }
let query: [CFString: Any] = [
    kSecClass: kSecClassKey, kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPrivate,
    kSecAttrApplicationTag: tag, kSecReturnRef: true, kSecMatchLimit: kSecMatchLimitOne,
]
var found: CFTypeRef?
let status = SecItemCopyMatching(query as CFDictionary, &found)
let key: SecKey
if status == errSecSuccess, let found = found {
    key = (found as! SecKey)
} else if status == errSecItemNotFound && mode == "init" {
    var error: Unmanaged<CFError>?
    let attrs: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits: 3072,
        kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag,
                              kSecAttrLabel: label, kSecAttrIsExtractable: false] as [CFString: Any]]
    guard let created = SecKeyCreateRandomKey(attrs as CFDictionary, &error) else { stop("Could not create recovery key: " + String(describing: error?.takeRetainedValue())) }
    key = created
} else { stop("Recovery key lookup failed (" + String(status) + ")") }
var error: Unmanaged<CFError>?
let output: Data
if mode == "sign" {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let signature = SecKeyCreateSignature(key, .rsaSignatureMessagePKCS1v15SHA256, input as CFData, &error)
        else { stop("Keychain signing failed") }
    output = signature as Data
} else {
    guard let pub = SecKeyCopyPublicKey(key), let der = SecKeyCopyExternalRepresentation(pub, &error)
        else { stop("Could not read public part") }
    output = der as Data
}
FileHandle.standardOutput.write(output)
