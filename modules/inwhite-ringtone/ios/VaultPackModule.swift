import Foundation
import ImageIO
import MobileCoreServices
import UIKit
import React

@objc(VaultPackModule)
class VaultPackModule: NSObject {
  private static let packMaxBytes: UInt64 = 67_108_864 // 64 MB exact
  private static let packLock = NSLock()

  @objc static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private static func deskVaultDirectory() throws -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let deskDir = docs.appendingPathComponent("vaults/desk", isDirectory: true)
    if !FileManager.default.fileExists(atPath: deskDir.path) {
      try FileManager.default.createDirectory(at: deskDir, withIntermediateDirectories: true)
    }
    return deskDir
  }

  private static func parsePackIndex(_ name: String) -> Int? {
    guard name.hasPrefix("desk_pack_"), name.hasSuffix(".bin") else { return nil }
    let start = name.index(name.startIndex, offsetBy: 10)
    let end = name.index(name.endIndex, offsetBy: -4)
    return Int(name[start..<end])
  }

  private static func formatPackName(_ index: Int) -> String {
    if index < 1000 {
      return String(format: "desk_pack_%03d.bin", index)
    }
    return "desk_pack_\(index).bin"
  }

  @objc(sealDeskKey:isPrivilegedMonitor:resolver:rejecter:)
  func sealDeskKey(
    _ deskKeyHex: String,
    isPrivilegedMonitor: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(true)
  }

  @objc(appendToPack:resolver:rejecter:)
  func appendToPack(
    _ cipherBase64: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let cipherData = Data(base64Encoded: cipherBase64, options: .ignoreUnknownCharacters) else {
      reject("PACK_APPEND_ERR", "Invalid base64 payload", nil)
      return
    }
    VaultPackModule.packLock.lock()
    defer { VaultPackModule.packLock.unlock() }
    do {
      let deskDir = try VaultPackModule.deskVaultDirectory()
      let contents = (try? FileManager.default.contentsOfDirectory(atPath: deskDir.path)) ?? []
      let indices = contents.compactMap { VaultPackModule.parsePackIndex($0) }.sorted()
      var activeIdx = indices.last ?? 1
      var packURL = deskDir.appendingPathComponent(VaultPackModule.formatPackName(activeIdx))

      if FileManager.default.fileExists(atPath: packURL.path) {
        let attrs = try FileManager.default.attributesOfItem(atPath: packURL.path)
        let currentSize = (attrs[.size] as? UInt64) ?? 0
        if currentSize > 0 && (currentSize + UInt64(cipherData.count)) > VaultPackModule.packMaxBytes {
          activeIdx += 1
          packURL = deskDir.appendingPathComponent(VaultPackModule.formatPackName(activeIdx))
        }
      }

      if !FileManager.default.fileExists(atPath: packURL.path) {
        FileManager.default.createFile(atPath: packURL.path, contents: nil)
      }

      let fh = try FileHandle(forUpdating: packURL)
      defer { try? fh.close() }
      let offset = try fh.seekToEnd()
      try fh.write(contentsOf: cipherData)
      try? fh.synchronize()

      resolve([
        "packId": packURL.lastPathComponent,
        "byteOffset": Double(offset),
        "byteLength": cipherData.count
      ])
    } catch {
      reject("PACK_APPEND_ERR", error.localizedDescription, error)
    }
  }

  @objc(readPackSlice:byteOffset:byteLength:resolver:rejecter:)
  func readPackSlice(
    _ packId: String,
    byteOffset: Double,
    byteLength: Int,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    VaultPackModule.packLock.lock()
    defer { VaultPackModule.packLock.unlock() }
    do {
      let deskDir = try VaultPackModule.deskVaultDirectory()
      let safeName = (packId as NSString).lastPathComponent
      let packURL = deskDir.appendingPathComponent(safeName)
      let fh = try FileHandle(forReadingFrom: packURL)
      defer { try? fh.close() }
      try fh.seek(toOffset: UInt64(max(0, Int64(byteOffset))))
      let data = try fh.read(upToCount: byteLength) ?? Data()
      resolve(data.base64EncodedString())
    } catch {
      reject("PACK_READ_ERR", error.localizedDescription, error)
    }
  }

  @objc(appendSegmentsToPack:maxSegmentBytes:resolver:rejecter:)
  func appendSegmentsToPack(
    _ cipherBase64: String,
    maxSegmentBytes: Double,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let cipherData = Data(base64Encoded: cipherBase64, options: .ignoreUnknownCharacters) else {
      reject("PACK_SEG_APPEND_ERR", "Invalid base64 payload", nil)
      return
    }
    let effectiveMax = max(1024, min(Int(maxSegmentBytes > 0 ? maxSegmentBytes : Double(VaultPackModule.packMaxBytes)), Int(VaultPackModule.packMaxBytes)))
    VaultPackModule.packLock.lock()
    defer { VaultPackModule.packLock.unlock() }
    do {
      let deskDir = try VaultPackModule.deskVaultDirectory()
      var results: [[String: Any]] = []
      var cursor = 0
      var segIdx = 0

      while cursor < cipherData.count {
        let end = min(cursor + effectiveMax, cipherData.count)
        let slice = cipherData.subdata(in: cursor..<end)

        let contents = (try? FileManager.default.contentsOfDirectory(atPath: deskDir.path)) ?? []
        let indices = contents.compactMap { VaultPackModule.parsePackIndex($0) }.sorted()
        var activeIdx = indices.last ?? 1
        var packURL = deskDir.appendingPathComponent(VaultPackModule.formatPackName(activeIdx))

        if FileManager.default.fileExists(atPath: packURL.path) {
          let attrs = try FileManager.default.attributesOfItem(atPath: packURL.path)
          let currentSize = (attrs[.size] as? UInt64) ?? 0
          if currentSize > 0 && (currentSize + UInt64(slice.count)) > VaultPackModule.packMaxBytes {
            activeIdx += 1
            packURL = deskDir.appendingPathComponent(VaultPackModule.formatPackName(activeIdx))
          }
        }
        if !FileManager.default.fileExists(atPath: packURL.path) {
          FileManager.default.createFile(atPath: packURL.path, contents: nil)
        }

        let fh = try FileHandle(forUpdating: packURL)
        let offset = try fh.seekToEnd()
        try fh.write(contentsOf: slice)
        try? fh.synchronize()
        try? fh.close()

        results.append([
          "segmentIndex": segIdx,
          "packId": packURL.lastPathComponent,
          "byteOffset": Double(offset),
          "byteLength": slice.count
        ])
        cursor = end
        segIdx += 1
      }
      resolve(results)
    } catch {
      reject("PACK_SEG_APPEND_ERR", error.localizedDescription, error)
    }
  }

  @objc(readPackSegments:resolver:rejecter:)
  func readPackSegments(
    _ segmentsJson: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    VaultPackModule.packLock.lock()
    defer { VaultPackModule.packLock.unlock() }
    do {
      guard let jsonData = segmentsJson.data(using: .utf8),
            let segments = try JSONSerialization.jsonObject(with: jsonData) as? [[String: Any]] else {
        resolve("")
        return
      }
      let deskDir = try VaultPackModule.deskVaultDirectory()
      var combined = Data()
      for seg in segments {
        guard let packId = seg["packId"] as? String,
              let offsetNum = seg["byteOffset"] as? NSNumber,
              let lenNum = seg["byteLength"] as? NSNumber else { continue }
        let byteLen = lenNum.intValue
        if packId.isEmpty || byteLen <= 0 { continue }
        let safeName = (packId as NSString).lastPathComponent
        let packURL = deskDir.appendingPathComponent(safeName)
        let fh = try FileHandle(forReadingFrom: packURL)
        defer { try? fh.close() }
        try fh.seek(toOffset: offsetNum.uint64Value)
        if let chunk = try fh.read(upToCount: byteLen) {
          combined.append(chunk)
        }
      }
      resolve(combined.base64EncodedString())
    } catch {
      reject("PACK_SEG_READ_ERR", error.localizedDescription, error)
    }
  }

  @objc(generateThumb240:resolver:rejecter:)
  func generateThumb240(
    _ inputBase64OrPath: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let rawData: Data?
    if inputBase64OrPath.hasPrefix("file://") || inputBase64OrPath.hasPrefix("/") {
      let cleanPath = inputBase64OrPath.replacingOccurrences(of: "file://", with: "")
      rawData = try? Data(contentsOf: URL(fileURLWithPath: cleanPath))
    } else {
      let stripped = inputBase64OrPath.replacingOccurrences(
        of: "^data:[^;]+;base64,",
        with: "",
        options: .regularExpression
      )
      rawData = Data(base64Encoded: stripped, options: .ignoreUnknownCharacters)
    }
    guard let imgData = rawData,
          let source = CGImageSourceCreateWithData(imgData as CFData, nil) else {
      resolve(nil)
      return
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 240
    ]
    guard let cgThumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      resolve(nil)
      return
    }
    let uiImage = UIImage(cgImage: cgThumb)
    guard let jpegData = uiImage.jpegData(compressionQuality: 0.74) else {
      resolve(nil)
      return
    }
    resolve(jpegData.base64EncodedString())
  }

  @objc(getPackFileSize:resolver:rejecter:)
  func getPackFileSize(
    _ packId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      let deskDir = try VaultPackModule.deskVaultDirectory()
      let safeName = (packId as NSString).lastPathComponent
      let packURL = deskDir.appendingPathComponent(safeName)
      let attrs = try FileManager.default.attributesOfItem(atPath: packURL.path)
      let size = (attrs[.size] as? UInt64) ?? 0
      resolve(Double(size))
    } catch {
      resolve(0.0)
    }
  }

  @objc(compactPack:liveBlocksJson:resolver:rejecter:)
  func compactPack(
    _ packId: String,
    liveBlocksJson: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    VaultPackModule.packLock.lock()
    defer { VaultPackModule.packLock.unlock() }
    do {
      let deskDir = try VaultPackModule.deskVaultDirectory()
      let safeName = (packId as NSString).lastPathComponent
      let srcURL = deskDir.appendingPathComponent(safeName)
      guard FileManager.default.fileExists(atPath: srcURL.path),
            let jsonData = liveBlocksJson.data(using: .utf8),
            let blocks = try JSONSerialization.jsonObject(with: jsonData) as? [[String: Any]] else {
        resolve("[]")
        return
      }
      if blocks.isEmpty {
        try? FileManager.default.removeItem(at: srcURL)
        resolve("[]")
        return
      }
      let tmpURL = deskDir.appendingPathComponent("\(safeName).compact.tmp")
      try? FileManager.default.removeItem(at: tmpURL)
      FileManager.default.createFile(atPath: tmpURL.path, contents: nil)

      let srcHandle = try FileHandle(forReadingFrom: srcURL)
      let dstHandle = try FileHandle(forWritingTo: tmpURL)
      var remapped: [[String: Any]] = []
      var writeCursor: UInt64 = 0

      for blk in blocks {
        guard let id = blk["id"] as? String,
              let oldOffsetNum = blk["byteOffset"] as? NSNumber,
              let byteLenNum = blk["byteLength"] as? NSNumber else { continue }
        let kind = (blk["kind"] as? String) ?? "attachment"
        let oldOffset = oldOffsetNum.uint64Value
        let byteLen = byteLenNum.intValue
        if id.isEmpty || byteLen <= 0 { continue }
        try srcHandle.seek(toOffset: oldOffset)
        if let chunk = try srcHandle.read(upToCount: byteLen), chunk.count == byteLen {
          try dstHandle.seek(toOffset: writeCursor)
          try dstHandle.write(contentsOf: chunk)
          remapped.append([
            "id": id,
            "kind": kind,
            "newOffset": writeCursor,
            "byteLength": byteLen
          ])
          writeCursor += UInt64(byteLen)
        }
      }
      try? dstHandle.synchronize()
      try? srcHandle.close()
      try? dstHandle.close()

      _ = try FileManager.default.replaceItemAt(srcURL, withItemAt: tmpURL)
      let outData = try JSONSerialization.data(withJSONObject: remapped)
      resolve(String(data: outData, encoding: .utf8) ?? "[]")
    } catch {
      reject("PACK_COMPACT_ERR", error.localizedDescription, error)
    }
  }
}
