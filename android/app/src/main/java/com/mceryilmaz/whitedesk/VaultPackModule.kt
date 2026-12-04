package com.mceryilmaz.whitedesk

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.math.max
import kotlin.math.roundToInt

class VaultPackModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val TAG = "VaultPackModule"
        const val PACK_MAX_BYTES: Long = 67_108_864L // 64 MB exact
        private const val GCM_IV_LENGTH = 12
        private const val GCM_TAG_BITS = 128
        private const val VAULT_V3_PREFIX = "WDV3_GCM:"
        private const val E2EE_V1_PREFIX = "E2EE_GCM_V1:"
        private const val DEFAULT_SYSTEM_SALT = "WhiteDesk_ZeroKnowledge_Salt_2026_Secure"

        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val HW_WRAP_KEY_ALIAS = "whitedesk_hw_desk_wrap_key_v1"
        private const val VAULT_KEY_PREFS = "WhiteDeskVaultKeyPrefs"
        private const val PREF_WRAPPED_DESK_KEY = "wrapped_desk_key_b64"
        private const val PREF_PRIVILEGED_MONITOR = "is_privileged_monitor"

        private val PACK_LOCK = Any()
        private val DB_LOCK = Any()
        private val secureRandom = SecureRandom()

        fun getDeskVaultDir(context: Context): File {
            val dir = File(context.filesDir, "vaults/desk")
            if (!dir.exists()) dir.mkdirs()
            return dir
        }

        fun getConfigVaultDir(context: Context): File {
            val dir = File(context.filesDir, "vaults/config")
            if (!dir.exists()) dir.mkdirs()
            return dir
        }

        private fun getOrCreateHardwareWrapKey(): SecretKey {
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            val existing = ks.getEntry(HW_WRAP_KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
            if (existing != null) return existing.secretKey

            val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            val spec = KeyGenParameterSpec.Builder(
                HW_WRAP_KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            keyGen.init(spec)
            return keyGen.generateKey()
        }

        fun sealDeskKeyBytes(context: Context, deskKeyBytes: ByteArray): Boolean {
            if (deskKeyBytes.size != 32) return false
            return try {
                val hwKey = getOrCreateHardwareWrapKey()
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, hwKey)
                val iv = cipher.iv
                val ct = cipher.doFinal(deskKeyBytes)
                val combined = ByteArray(1 + iv.size + ct.size)
                combined[0] = iv.size.toByte()
                System.arraycopy(iv, 0, combined, 1, iv.size)
                System.arraycopy(ct, 0, combined, 1 + iv.size, ct.size)
                val b64 = Base64.encodeToString(combined, Base64.NO_WRAP)
                context.getSharedPreferences(VAULT_KEY_PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putString(PREF_WRAPPED_DESK_KEY, b64)
                    .apply()
                true
            } catch (e: Exception) {
                Log.w(TAG, "sealDeskKeyBytes failed: ${e.message}")
                false
            }
        }

        fun getUnsealedDeskKeyBytes(context: Context): ByteArray? {
            return try {
                val b64 = context.getSharedPreferences(VAULT_KEY_PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_WRAPPED_DESK_KEY, null) ?: return null
                val combined = Base64.decode(b64, Base64.NO_WRAP)
                if (combined.size < 16) return null
                val ivLen = combined[0].toInt() and 0xFF
                if (ivLen <= 0 || combined.size <= 1 + ivLen) return null
                val iv = combined.copyOfRange(1, 1 + ivLen)
                val ct = combined.copyOfRange(1 + ivLen, combined.size)
                val hwKey = getOrCreateHardwareWrapKey()
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, hwKey, GCMParameterSpec(GCM_TAG_BITS, iv))
                val plain = cipher.doFinal(ct)
                if (plain.size == 32) plain else null
            } catch (e: Exception) {
                Log.w(TAG, "getUnsealedDeskKeyBytes failed: ${e.message}")
                null
            }
        }

        fun savePrivilegedMonitorFlag(context: Context, isPrivileged: Boolean) {
            context.getSharedPreferences(VAULT_KEY_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(PREF_PRIVILEGED_MONITOR, isPrivileged)
                .apply()
        }

        fun isPrivilegedMonitor(context: Context): Boolean {
            return context.getSharedPreferences(VAULT_KEY_PREFS, Context.MODE_PRIVATE)
                .getBoolean(PREF_PRIVILEGED_MONITOR, false)
        }

        data class PackWriteResult(
            val packId: String,
            val byteOffset: Long,
            val byteLength: Int
        )

        private fun parsePackIndex(name: String): Int? {
            if (!name.startsWith("desk_pack_") || !name.endsWith(".bin")) return null
            val numPart = name.removePrefix("desk_pack_").removeSuffix(".bin")
            return numPart.toIntOrNull()
        }

        private fun formatPackName(index: Int): String {
            return if (index < 1000) {
                String.format("desk_pack_%03d.bin", index)
            } else {
                "desk_pack_$index.bin"
            }
        }

        fun appendCipherBytesToPack(context: Context, cipherBytes: ByteArray): PackWriteResult {
            synchronized(PACK_LOCK) {
                val deskDir = getDeskVaultDir(context)
                val existingIndices = (deskDir.listFiles() ?: emptyArray())
                    .mapNotNull { parsePackIndex(it.name) }
                    .sorted()

                var activeIdx = existingIndices.lastOrNull() ?: 1
                var packFile = File(deskDir, formatPackName(activeIdx))
                if (packFile.exists() && packFile.length() > 0L && (packFile.length() + cipherBytes.size) > PACK_MAX_BYTES) {
                    activeIdx += 1
                    packFile = File(deskDir, formatPackName(activeIdx))
                }

                RandomAccessFile(packFile, "rw").use { raf ->
                    val offset = raf.length()
                    raf.seek(offset)
                    raf.write(cipherBytes)
                    try {
                        raf.fd.sync()
                    } catch (_: Exception) {
                    }
                    return PackWriteResult(
                        packId = packFile.name,
                        byteOffset = offset,
                        byteLength = cipherBytes.size
                    )
                }
            }
        }

        fun readCipherSliceFromPack(
            context: Context,
            packId: String,
            byteOffset: Long,
            byteLength: Int
        ): ByteArray {
            if (byteLength <= 0 || byteOffset < 0L) return ByteArray(0)
            val safeName = File(packId).name
            synchronized(PACK_LOCK) {
                val packFile = File(getDeskVaultDir(context), safeName)
                if (!packFile.exists()) {
                    throw IllegalStateException("Packfile missing: $safeName")
                }
                RandomAccessFile(packFile, "r").use { raf ->
                    if (byteOffset + byteLength > raf.length()) {
                        throw IllegalStateException("Packfile slice out of bounds: $safeName@$byteOffset+$byteLength")
                    }
                    raf.seek(byteOffset)
                    val out = ByteArray(byteLength)
                    raf.readFully(out, 0, byteLength)
                    return out
                }
            }
        }

        fun generateThumb240Bytes(rawImageBytes: ByteArray): ByteArray? {
            if (rawImageBytes.isEmpty()) return null
            return try {
                val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(rawImageBytes, 0, rawImageBytes.size, boundsOpts)
                val srcW = boundsOpts.outWidth
                val srcH = boundsOpts.outHeight
                if (srcW <= 0 || srcH <= 0) return null

                var sampleSize = 1
                val longest = max(srcW, srcH)
                while ((longest / (sampleSize * 2)) >= 240) {
                    sampleSize *= 2
                }

                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = sampleSize
                    inPreferredConfig = Bitmap.Config.RGB_565
                }
                val decoded = BitmapFactory.decodeByteArray(rawImageBytes, 0, rawImageBytes.size, decodeOpts)
                    ?: return null

                val maxEdge = max(decoded.width, decoded.height)
                val scaled: Bitmap = if (maxEdge > 240) {
                    val ratio = 240f / maxEdge.toFloat()
                    val dstW = (decoded.width * ratio).roundToInt().coerceAtLeast(1)
                    val dstH = (decoded.height * ratio).roundToInt().coerceAtLeast(1)
                    val bmp = Bitmap.createScaledBitmap(decoded, dstW, dstH, true)
                    if (bmp !== decoded) decoded.recycle()
                    bmp
                } else {
                    decoded
                }

                val baos = ByteArrayOutputStream()
                val format = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Bitmap.CompressFormat.WEBP_LOSSY
                } else {
                    @Suppress("DEPRECATION")
                    Bitmap.CompressFormat.WEBP
                }
                scaled.compress(format, 76, baos)
                scaled.recycle()
                val out = baos.toByteArray()
                if (out.isNotEmpty()) out else null
            } catch (e: Exception) {
                Log.w(TAG, "generateThumb240Bytes error: ${e.message}")
                null
            }
        }

        // --- CRYPTO HELPERS (100% Bit-Compatible with @noble/ciphers managedNonce(gcm) & WhiteDeskCrypto) ---

        private fun hexToBytes(hex: String): ByteArray {
            val clean = hex.trim()
            val len = clean.length
            val out = ByteArray(len / 2)
            var i = 0
            while (i < len) {
                val hi = Character.digit(clean[i], 16)
                val lo = Character.digit(clean[i + 1], 16)
                out[i / 2] = ((hi shl 4) + lo).toByte()
                i += 2
            }
            return out
        }

        private fun bytesToHex(bytes: ByteArray): String {
            val chars = "0123456789abcdef"
            val sb = StringBuilder(bytes.size * 2)
            for (b in bytes) {
                val v = b.toInt() and 0xFF
                sb.append(chars[v ushr 4])
                sb.append(chars[v and 0x0F])
            }
            return sb.toString()
        }

        private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(key, "HmacSHA256"))
            return mac.doFinal(data)
        }

        private fun generateBlindId(rawId: String): String {
            val clean = rawId.trim().lowercase()
            if (clean.isEmpty()) return ""
            if (clean.startsWith("blind_") || clean.startsWith("ent_")) return clean
            if (clean.length == 60 && clean.all { it in '0'..'9' || it in 'a'..'f' }) {
                return "blind_" + clean.substring(0, 32)
            }
            val digest = hmacSha256(
                DEFAULT_SYSTEM_SALT.toByteArray(Charsets.UTF_8),
                clean.toByteArray(Charsets.UTF_8)
            )
            return "blind_" + bytesToHex(digest).substring(0, 32)
        }

        private fun derivePairKey(blindIdA: String, blindIdB: String): ByteArray {
            val normA = generateBlindId(blindIdA).lowercase()
            val normB = generateBlindId(blindIdB).lowercase()
            val canonicalPair = listOf(normA, normB).sorted().joinToString(":")
            return hmacSha256(
                DEFAULT_SYSTEM_SALT.toByteArray(Charsets.UTF_8),
                canonicalPair.toByteArray(Charsets.UTF_8)
            )
        }

        private fun aesGcmEncryptBytes(plain: ByteArray, key32: ByteArray): ByteArray {
            val iv = ByteArray(GCM_IV_LENGTH)
            secureRandom.nextBytes(iv)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key32, "AES"), GCMParameterSpec(GCM_TAG_BITS, iv))
            val ctWithTag = cipher.doFinal(plain)
            val out = ByteArray(GCM_IV_LENGTH + ctWithTag.size)
            System.arraycopy(iv, 0, out, 0, GCM_IV_LENGTH)
            System.arraycopy(ctWithTag, 0, out, GCM_IV_LENGTH, ctWithTag.size)
            return out
        }

        private fun aesGcmDecryptBytes(ivAndCt: ByteArray, key32: ByteArray): ByteArray {
            if (ivAndCt.size < GCM_IV_LENGTH + 16) {
                throw IllegalArgumentException("GCM payload too short")
            }
            val iv = ivAndCt.copyOfRange(0, GCM_IV_LENGTH)
            val ct = ivAndCt.copyOfRange(GCM_IV_LENGTH, ivAndCt.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key32, "AES"), GCMParameterSpec(GCM_TAG_BITS, iv))
            return cipher.doFinal(ct)
        }

        private fun encryptDeskText(plainText: String, deskKey32: ByteArray): String {
            val enc = aesGcmEncryptBytes(plainText.toByteArray(Charsets.UTF_8), deskKey32)
            return VAULT_V3_PREFIX + bytesToHex(enc)
        }

        private fun decryptDeskText(cipherText: String, deskKey32: ByteArray): String {
            if (!cipherText.startsWith(VAULT_V3_PREFIX)) return cipherText
            val raw = hexToBytes(cipherText.substring(VAULT_V3_PREFIX.length))
            return String(aesGcmDecryptBytes(raw, deskKey32), Charsets.UTF_8)
        }

        private fun decryptPairText(cipherOrPlain: String, senderBlindId: String, recipientBlindId: String): String {
            if (!cipherOrPlain.startsWith(E2EE_V1_PREFIX)) return cipherOrPlain
            val pairKey = derivePairKey(senderBlindId, recipientBlindId)
            val raw = hexToBytes(cipherOrPlain.substring(E2EE_V1_PREFIX.length))
            return String(aesGcmDecryptBytes(raw, pairKey), Charsets.UTF_8)
        }

        private fun decryptR2Base64(rawB64: String, senderBlindId: String, recipientBlindId: String): String {
            if (rawB64.isEmpty()) return ""
            // "RTJFRV9HQ01fVjE6" is ASCII base64 prefix of "E2EE_GCM_V1:"
            if (rawB64.startsWith("RTJFRV9HQ01fVjE6")) {
                val asciiBytes = Base64.decode(rawB64, Base64.DEFAULT)
                val sealedAscii = String(asciiBytes, Charsets.ISO_8859_1)
                return decryptPairText(sealedAscii, senderBlindId, recipientBlindId)
            }
            return rawB64
        }

        private fun isImageAttachment(fileName: String?, attType: String?, mimeType: String?): Boolean {
            if (attType == "image") return true
            if (mimeType != null && mimeType.lowercase().startsWith("image/")) return true
            val lower = (fileName ?: "").lowercase()
            return lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") ||
                lower.endsWith(".webp") || lower.endsWith(".gif") || lower.endsWith(".bmp") || lower.endsWith(".heic")
        }

        private fun guessMimeType(fileName: String?, attType: String?): String {
            val lower = (fileName ?: "").lowercase()
            return when {
                lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".webp") -> "image/webp"
                lower.endsWith(".gif") -> "image/gif"
                lower.endsWith(".pdf") -> "application/pdf"
                attType == "image" -> "image/jpeg"
                else -> "application/octet-stream"
            }
        }

        data class PackSegmentWriteResult(
            val segmentIndex: Int,
            val packId: String,
            val byteOffset: Long,
            val byteLength: Int
        )

        fun appendCipherSegmentsToPack(
            context: Context,
            cipherBytes: ByteArray,
            maxSegmentBytes: Long = PACK_MAX_BYTES
        ): List<PackSegmentWriteResult> {
            val effectiveMax = maxSegmentBytes.coerceIn(1024L, PACK_MAX_BYTES).toInt()
            val results = ArrayList<PackSegmentWriteResult>()
            var cursor = 0
            var segIndex = 0
            while (cursor < cipherBytes.size) {
                val end = minOf(cursor + effectiveMax, cipherBytes.size)
                val slice = if (cursor == 0 && end == cipherBytes.size) {
                    cipherBytes
                } else {
                    cipherBytes.copyOfRange(cursor, end)
                }
                val written = appendCipherBytesToPack(context, slice)
                results.add(
                    PackSegmentWriteResult(
                        segmentIndex = segIndex,
                        packId = written.packId,
                        byteOffset = written.byteOffset,
                        byteLength = written.byteLength
                    )
                )
                cursor = end
                segIndex++
            }
            return results
        }

        private fun execPragmaSafe(db: SQLiteDatabase, pragmaSql: String) {
            try {
                db.rawQuery(pragmaSql, null).use { cursor ->
                    cursor.moveToFirst()
                }
            } catch (e: Exception) {
                Log.w(TAG, "PRAGMA execution skipped ($pragmaSql): ${e.message}")
            }
        }

        private fun ensureDeskSchema(db: SQLiteDatabase) {
            execPragmaSafe(db, "PRAGMA journal_mode = WAL;")
            execPragmaSafe(db, "PRAGMA synchronous = NORMAL;")
            execPragmaSafe(db, "PRAGMA temp_store = MEMORY;")
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS tickets (
                  id TEXT PRIMARY KEY NOT NULL,
                  enterprise_blind_id TEXT,
                  org_id TEXT,
                  app_id TEXT,
                  user_blind_id TEXT,
                  assigned_admin_blind_id TEXT,
                  subject_enc TEXT NOT NULL,
                  category TEXT,
                  status TEXT NOT NULL,
                  is_discussion INTEGER DEFAULT 0,
                  sla_limit_minutes INTEGER,
                  escalation_stage INTEGER DEFAULT 0,
                  auto_delete_at INTEGER,
                  created_at INTEGER NOT NULL,
                  updated_at INTEGER NOT NULL,
                  meta_enc TEXT NOT NULL
                );
                """.trimIndent()
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_tickets_updated ON tickets(updated_at DESC);")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_tickets_tenant_org ON tickets(enterprise_blind_id, org_id, status);")

            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS messages (
                  id TEXT PRIMARY KEY NOT NULL,
                  ticket_id TEXT NOT NULL,
                  app_id TEXT,
                  sender_blind_id TEXT,
                  sender_alias TEXT,
                  is_admin INTEGER DEFAULT 0,
                  sender_role TEXT,
                  visibility_level TEXT DEFAULT 'customer',
                  message_enc TEXT NOT NULL,
                  attachments_meta_enc TEXT,
                  thumb_blob BLOB,
                  created_at INTEGER NOT NULL,
                  fts_indexed INTEGER DEFAULT 0
                );
                """.trimIndent()
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_messages_ticket_created ON messages(ticket_id, created_at ASC);")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_messages_unindexed ON messages(fts_indexed) WHERE fts_indexed = 0;")

            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS attachments (
                  id TEXT PRIMARY KEY NOT NULL,
                  msg_id TEXT NOT NULL,
                  ticket_id TEXT NOT NULL,
                  pack_id TEXT NOT NULL,
                  byte_offset INTEGER NOT NULL,
                  byte_length INTEGER NOT NULL,
                  mime_type TEXT,
                  file_name TEXT,
                  is_deleted INTEGER DEFAULT 0
                );
                """.trimIndent()
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments(msg_id);")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_attachments_ticket ON attachments(ticket_id);")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_attachments_pack ON attachments(pack_id, is_deleted);")

            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS attachment_segments (
                  id TEXT PRIMARY KEY NOT NULL,
                  att_id TEXT NOT NULL,
                  segment_index INTEGER NOT NULL,
                  pack_id TEXT NOT NULL,
                  byte_offset INTEGER NOT NULL,
                  byte_length INTEGER NOT NULL,
                  is_deleted INTEGER DEFAULT 0
                );
                """.trimIndent()
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_att_segments_att ON attachment_segments(att_id, segment_index ASC);")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_att_segments_pack ON attachment_segments(pack_id, is_deleted);")
        }

        enum class NativeSealOutcome {
            SEALED_AND_ACK,
            SEALED_KEEP_IN_RELAY,
            DEFER_TO_FOREGROUND
        }

        private data class OffloadedAttachmentRecord(
            val id: String,
            val packId: String,
            val byteOffset: Long,
            val byteLength: Int,
            val mimeType: String,
            val fileName: String
        )

        private fun offloadBase64ToPack(
            context: Context,
            deskKey32: ByteArray,
            rawBase64OrDataUri: String,
            fileName: String,
            mimeType: String
        ): Pair<String, OffloadedAttachmentRecord>? {
            val cleanB64 = rawBase64OrDataUri.replace(Regex("^data:[^;]+;base64,"), "").trim()
            val rawBytes = try {
                Base64.decode(cleanB64, Base64.DEFAULT)
            } catch (_: Exception) {
                return null
            }
            if (rawBytes.size <= 512) return null

            val encBytes = aesGcmEncryptBytes(rawBytes, deskKey32)
            val packRes = appendCipherBytesToPack(context, encBytes)
            val attId = "att_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16)
            val safeExt = fileName.substringAfterLast('.', "bin").lowercase()
            val uriRef = "file://__wdpack__/${packRes.packId}/${packRes.byteOffset}/${packRes.byteLength}/$attId.$safeExt"
            return Pair(
                uriRef,
                OffloadedAttachmentRecord(
                    id = attId,
                    packId = packRes.packId,
                    byteOffset = packRes.byteOffset,
                    byteLength = packRes.byteLength,
                    mimeType = mimeType,
                    fileName = fileName
                )
            )
        }

        private fun insertMessageIntoDb(
            context: Context,
            db: SQLiteDatabase,
            deskKey32: ByteArray,
            ticketId: String,
            msgObj: JSONObject
        ) {
            val msgId = msgObj.optString("id", "").trim().ifEmpty {
                "msg_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12)
            }

            // Skip duplicate message
            db.rawQuery("SELECT id FROM messages WHERE id = ? LIMIT 1", arrayOf(msgId)).use { c ->
                if (c.moveToFirst()) return
            }

            val attRecords = mutableListOf<OffloadedAttachmentRecord>()
            var firstImageRawBytes: ByteArray? = null

            val singleType = msgObj.optString("attachment_type", "")
            val singleName = msgObj.optString("attachment_name", "")
            val singleData = msgObj.optString("attachment_data", "")

            val isDiagOrJson = singleType == "diagnostic" || singleType == "multi" ||
                singleName.contains("diagnostics.whitedesk") ||
                singleData.trimStart().startsWith("{") || singleData.trimStart().startsWith("[")

            if (singleData.length > 512 && !singleData.startsWith("file://") && !isDiagOrJson) {
                val effName = singleName.ifEmpty { if (singleType == "image") "photo.jpg" else "attachment.bin" }
                val effMime = guessMimeType(effName, singleType)
                if (firstImageRawBytes == null && isImageAttachment(effName, singleType, effMime)) {
                    try {
                        val clean = singleData.replace(Regex("^data:[^;]+;base64,"), "").trim()
                        firstImageRawBytes = Base64.decode(clean, Base64.DEFAULT)
                    } catch (_: Exception) {}
                }
                val offloaded = offloadBase64ToPack(context, deskKey32, singleData, effName, effMime)
                if (offloaded != null) {
                    msgObj.put("attachment_data", offloaded.first)
                    attRecords.add(offloaded.second)
                }
            }

            val attArray = msgObj.optJSONArray("attachments")
            if (attArray != null && attArray.length() > 0) {
                val updatedArr = JSONArray()
                for (idx in 0 until attArray.length()) {
                    val aObj = attArray.optJSONObject(idx)
                    if (aObj == null) continue
                    val copyObj = JSONObject(aObj.toString())
                    val aName = copyObj.optString("name", "attachment_$idx.bin")
                    val aType = copyObj.optString("type", "document")
                    val aMime = copyObj.optString("mimeType", "").ifEmpty { guessMimeType(aName, aType) }
                    val aData = copyObj.optString("data", "")
                    val itemDiag = aType == "diagnostic" || aName.contains("diagnostics.whitedesk") ||
                        aData.trimStart().startsWith("{") || aData.trimStart().startsWith("[")
                    if (aData.length > 512 && !aData.startsWith("file://") && !itemDiag) {
                        if (firstImageRawBytes == null && isImageAttachment(aName, aType, aMime)) {
                            try {
                                val clean = aData.replace(Regex("^data:[^;]+;base64,"), "").trim()
                                firstImageRawBytes = Base64.decode(clean, Base64.DEFAULT)
                            } catch (_: Exception) {}
                        }
                        // Reuse already-offloaded single attachment URI if identical payload
                        if (attRecords.size == 1 && idx == 0 && msgObj.optString("attachment_data", "").startsWith("file://__wdpack__/")) {
                            copyObj.put("data", msgObj.optString("attachment_data"))
                        } else {
                            val offloaded = offloadBase64ToPack(context, deskKey32, aData, aName, aMime)
                            if (offloaded != null) {
                                copyObj.put("data", offloaded.first)
                                attRecords.add(offloaded.second)
                            }
                        }
                    }
                    updatedArr.put(copyObj)
                }
                msgObj.put("attachments", updatedArr)
            }

            val thumbBlob: ByteArray? = firstImageRawBytes?.let { generateThumb240Bytes(it) }
            val plainBody = msgObj.optString("message", "")
            val messageEnc = encryptDeskText(plainBody, deskKey32)

            val metaCopy = JSONObject(msgObj.toString()).apply {
                remove("message")
            }
            val attachmentsMetaEnc = encryptDeskText(metaCopy.toString(), deskKey32)

            val appId = msgObj.optString("app_id", "whitedesk")
            val senderBlind = generateBlindId(
                msgObj.optString("sender_blind_id", "").ifEmpty { msgObj.optString("sender_white_id", "") }
            )
            val senderAlias = if (msgObj.isNull("sender_alias")) null else msgObj.optString("sender_alias", "").ifEmpty { null }
            val isAdmin = if (msgObj.optBoolean("is_admin", false)) 1 else 0
            val senderRole = if (msgObj.isNull("sender_role")) null else msgObj.optString("sender_role", "").ifEmpty { null }
            val visibility = msgObj.optString("visibility_level", "customer").ifEmpty { "customer" }
            val createdAt = msgObj.optLong("created_at", System.currentTimeMillis())

            val insertMsgStmt = db.compileStatement(
                """
                INSERT OR REPLACE INTO messages (
                  id, ticket_id, app_id, sender_blind_id, sender_alias,
                  is_admin, sender_role, visibility_level, message_enc,
                  attachments_meta_enc, thumb_blob, created_at, fts_indexed
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                """.trimIndent()
            )
            insertMsgStmt.bindString(1, msgId)
            insertMsgStmt.bindString(2, ticketId)
            insertMsgStmt.bindString(3, appId)
            insertMsgStmt.bindString(4, senderBlind)
            if (senderAlias != null) insertMsgStmt.bindString(5, senderAlias) else insertMsgStmt.bindNull(5)
            insertMsgStmt.bindLong(6, isAdmin.toLong())
            if (senderRole != null) insertMsgStmt.bindString(7, senderRole) else insertMsgStmt.bindNull(7)
            insertMsgStmt.bindString(8, visibility)
            insertMsgStmt.bindString(9, messageEnc)
            insertMsgStmt.bindString(10, attachmentsMetaEnc)
            if (thumbBlob != null) insertMsgStmt.bindBlob(11, thumbBlob) else insertMsgStmt.bindNull(11)
            insertMsgStmt.bindLong(12, createdAt)
            insertMsgStmt.executeInsert()

            for (att in attRecords) {
                val attStmt = db.compileStatement(
                    """
                    INSERT OR REPLACE INTO attachments (
                      id, msg_id, ticket_id, pack_id, byte_offset, byte_length,
                      mime_type, file_name, is_deleted
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
                    """.trimIndent()
                )
                attStmt.bindString(1, att.id)
                attStmt.bindString(2, msgId)
                attStmt.bindString(3, ticketId)
                attStmt.bindString(4, att.packId)
                attStmt.bindLong(5, att.byteOffset)
                attStmt.bindLong(6, att.byteLength.toLong())
                attStmt.bindString(7, att.mimeType)
                attStmt.bindString(8, att.fileName)
                attStmt.executeInsert()
            }
        }

        private fun upsertTicketIntoDb(
            db: SQLiteDatabase,
            deskKey32: ByteArray,
            ticketObj: JSONObject
        ) {
            val ticketId = ticketObj.optString("id", "").trim()
            if (ticketId.isEmpty()) return

            // Merge with existing ticket JSON if present so no fields are lost
            var mergedObj = JSONObject(ticketObj.toString())
            db.rawQuery("SELECT subject_enc, meta_enc, updated_at FROM tickets WHERE id = ? LIMIT 1", arrayOf(ticketId)).use { c ->
                if (c.moveToFirst()) {
                    val oldSubjectEnc = c.getString(0) ?: ""
                    val oldMetaEnc = c.getString(1) ?: ""
                    val oldUpdated = c.getLong(2)
                    try {
                        val oldJson = JSONObject(decryptDeskText(oldMetaEnc, deskKey32))
                        if (oldSubjectEnc.isNotEmpty() && !oldJson.has("subject")) {
                            oldJson.put("subject", decryptDeskText(oldSubjectEnc, deskKey32))
                        }
                        val keys = mergedObj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            oldJson.put(k, mergedObj.get(k))
                        }
                        oldJson.put("updated_at", max(oldUpdated, mergedObj.optLong("updated_at", System.currentTimeMillis())))
                        mergedObj = oldJson
                    } catch (_: Exception) {
                    }
                }
            }

            // Sanitize heavy inline base64 from ticket header summary
            mergedObj.put("attachment_data", JSONObject.NULL)
            val headerAtts = mergedObj.optJSONArray("attachments")
            if (headerAtts != null) {
                val sanitizedArr = JSONArray()
                for (i in 0 until headerAtts.length()) {
                    val a = headerAtts.optJSONObject(i) ?: continue
                    val ac = JSONObject(a.toString())
                    ac.put("data", "")
                    sanitizedArr.put(ac)
                }
                mergedObj.put("attachments", sanitizedArr)
            }

            val subjectPlain = mergedObj.optString("subject", "")
            val subjectEnc = encryptDeskText(subjectPlain, deskKey32)
            val metaCopy = JSONObject(mergedObj.toString()).apply {
                remove("subject")
            }
            val metaEnc = encryptDeskText(metaCopy.toString(), deskKey32)

            val entBlind = mergedObj.optString("enterprise_blind_id", "").ifEmpty { null }
            val orgId = mergedObj.optString("org_id", "").ifEmpty { null }
            val appId = mergedObj.optString("app_id", "whitedesk")
            val userBlind = generateBlindId(
                mergedObj.optString("user_blind_id", "").ifEmpty { mergedObj.optString("user_white_id", "") }
            ).ifEmpty { null }
            val assignedBlind = mergedObj.optString("assigned_admin_blind_id", "").let {
                if (it.isEmpty() || it == "unassigned") it.ifEmpty { null } else generateBlindId(it)
            }
            val category = mergedObj.optString("category", "").ifEmpty { null }
            val status = mergedObj.optString("status", "open").ifEmpty { "open" }
            val isDiscussion = if (mergedObj.optBoolean("is_discussion", false)) 1L else 0L
            val hasSla = !mergedObj.isNull("sla_limit_minutes") && mergedObj.has("sla_limit_minutes")
            val slaMinutes = mergedObj.optLong("sla_limit_minutes", 0L)
            val escalationStage = mergedObj.optLong("escalation_stage", 0L)
            val hasAutoDel = !mergedObj.isNull("auto_delete_at") && mergedObj.has("auto_delete_at")
            val autoDeleteAt = mergedObj.optLong("auto_delete_at", 0L)
            val now = System.currentTimeMillis()
            val createdAt = mergedObj.optLong("created_at", now)
            val updatedAt = mergedObj.optLong("updated_at", createdAt)

            val stmt = db.compileStatement(
                """
                INSERT OR REPLACE INTO tickets (
                  id, enterprise_blind_id, org_id, app_id, user_blind_id,
                  assigned_admin_blind_id, subject_enc, category, status,
                  is_discussion, sla_limit_minutes, escalation_stage,
                  auto_delete_at, created_at, updated_at, meta_enc
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent()
            )
            stmt.bindString(1, ticketId)
            if (entBlind != null) stmt.bindString(2, entBlind) else stmt.bindNull(2)
            if (orgId != null) stmt.bindString(3, orgId) else stmt.bindNull(3)
            stmt.bindString(4, appId)
            if (userBlind != null) stmt.bindString(5, userBlind) else stmt.bindNull(5)
            if (assignedBlind != null) stmt.bindString(6, assignedBlind) else stmt.bindNull(6)
            stmt.bindString(7, subjectEnc)
            if (category != null) stmt.bindString(8, category) else stmt.bindNull(8)
            stmt.bindString(9, status)
            stmt.bindLong(10, isDiscussion)
            if (hasSla && slaMinutes > 0L) stmt.bindLong(11, slaMinutes) else stmt.bindNull(11)
            stmt.bindLong(12, escalationStage)
            if (hasAutoDel && autoDeleteAt > 0L) stmt.bindLong(13, autoDeleteAt) else stmt.bindNull(13)
            stmt.bindLong(14, createdAt)
            stmt.bindLong(15, updatedAt)
            stmt.bindString(16, metaEnc)
            stmt.executeInsert()
        }

        /**
         * Killed-state / Background Direct Vault Sealer:
         * Decrypts E2EE_GCM_V1 relay item + R2 .enc attachment and seals directly into
         * <filesDir>/vaults/desk/desk.db (WAL) + desk_pack_XXX.bin without intermediate JSON spool.
         */
        fun sealRelayItemDirectToDeskVault(
            context: Context,
            myBlindId: String,
            relayItem: JSONObject,
            rawR2Base64: String?
        ): NativeSealOutcome {
            val deskKey32 = getUnsealedDeskKeyBytes(context) ?: return NativeSealOutcome.DEFER_TO_FOREGROUND
            val senderBlindId = relayItem.optString("sender_blind_id", "").trim()
            val recipientBlindId = relayItem.optString("recipient_blind_id", "").trim()
            val rawEncryptedPayload = relayItem.optString("encrypted_payload", "")
            if (rawEncryptedPayload.isEmpty()) return NativeSealOutcome.DEFER_TO_FOREGROUND

            val decryptedPayloadStr = try {
                decryptPairText(rawEncryptedPayload, senderBlindId, recipientBlindId)
            } catch (e: Exception) {
                Log.w(TAG, "Background E2EE payload decrypt failed: ${e.message}")
                return NativeSealOutcome.DEFER_TO_FOREGROUND
            }

            val payloadData = try {
                JSONObject(decryptedPayloadStr)
            } catch (_: Exception) {
                JSONObject().apply { put("message", decryptedPayloadStr) }
            }

            val pType = payloadData.optString("type", "")
            // Leave foreground-only interactive / localized control signals in D1 for foreground sync
            if (pType == "rd_invite_signal" || pType == "rd_cancel_signal" ||
                pType == "ticket_transfer_accepted" || pType == "ticket_transfer_rejected" ||
                pType == "ticket_transfer_canceled" || pType == "ticket_diagnostic_delete"
            ) {
                return NativeSealOutcome.DEFER_TO_FOREGROUND
            }

            val decryptedR2B64: String? = if (!rawR2Base64.isNullOrEmpty()) {
                try {
                    val res = decryptR2Base64(rawR2Base64, senderBlindId, recipientBlindId)
                    if (res.isEmpty()) return NativeSealOutcome.DEFER_TO_FOREGROUND else res
                } catch (e: Exception) {
                    Log.w(TAG, "Background R2 attachment decrypt failed: ${e.message}")
                    return NativeSealOutcome.DEFER_TO_FOREGROUND
                }
            } else {
                null
            }

            val ownBlindNorm = generateBlindId(myBlindId)
            val isPrivMonitor = isPrivilegedMonitor(context)
            var keepInRelay = false

            synchronized(DB_LOCK) {
                val dbFile = File(getDeskVaultDir(context), "desk.db")
                val flags = SQLiteDatabase.OPEN_READWRITE or
                    SQLiteDatabase.CREATE_IF_NECESSARY or
                    SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING
                val db = SQLiteDatabase.openDatabase(dbFile.absolutePath, null, flags)
                try {
                    ensureDeskSchema(db)
                    db.beginTransactionNonExclusive()
                    try {
                        when (pType) {
                            "ticket_header" -> {
                                val ticketObj = payloadData.optJSONObject("ticket")
                                    ?: return NativeSealOutcome.DEFER_TO_FOREGROUND
                                val initMsgObj = payloadData.optJSONObject("initial_message")
                                val attData = decryptedR2B64
                                    ?: initMsgObj?.optString("attachment_data", "")?.ifEmpty { null }
                                    ?: ticketObj.optString("attachment_data", "").ifEmpty { null }
                                val attName = initMsgObj?.optString("attachment_name", "")?.ifEmpty { null }
                                    ?: ticketObj.optString("attachment_name", "").ifEmpty { null }
                                val attType = initMsgObj?.optString("attachment_type", "")?.ifEmpty { null }
                                    ?: ticketObj.optString("attachment_type", "").ifEmpty { null }

                                if (attData != null) {
                                    var attList: JSONArray? = initMsgObj?.optJSONArray("attachments")
                                        ?: ticketObj.optJSONArray("attachments")
                                    if (attType == "multi" || attData.trimStart().startsWith("[")) {
                                        attList = try {
                                            JSONArray(attData)
                                        } catch (_: Exception) {
                                            JSONArray().put(JSONObject().apply {
                                                put("name", attName ?: "attachment.dat")
                                                put("data", attData)
                                                put("type", attType ?: "document")
                                                put("mimeType", "application/octet-stream")
                                            })
                                        }
                                    } else if (attList != null && attList.length() > 0) {
                                        attList.optJSONObject(0)?.apply {
                                            put("data", attData)
                                            if (attName != null) put("name", attName)
                                            if (attType != null) put("type", attType)
                                        }
                                    } else {
                                        attList = JSONArray().put(JSONObject().apply {
                                            put("name", attName ?: if (attType == "image") "photo.jpg" else "document.pdf")
                                            put("data", attData)
                                            put("type", if (attType == "image") "image" else "document")
                                            put("mimeType", if (attType == "image") "image/jpeg" else "application/octet-stream")
                                        })
                                    }
                                    ticketObj.put("has_attachments", true)
                                    ticketObj.put("attachments", attList)
                                    initMsgObj?.apply {
                                        put("attachment_data", attData)
                                        if (attName != null) put("attachment_name", attName)
                                        if (attType != null) put("attachment_type", attType)
                                        put("attachments", attList)
                                    }
                                }

                                val assignedNorm = generateBlindId(ticketObj.optString("assigned_admin_blind_id", ""))
                                val isAssignedToMe = assignedNorm.isNotEmpty() && assignedNorm == ownBlindNorm
                                if (isPrivMonitor && !isAssignedToMe) {
                                    ticketObj.put("is_relay_pending", true)
                                    ticketObj.put("relay_item_id", relayItem.optString("id", ""))
                                    ticketObj.put("relay_attachment_r2_key", relayItem.optString("attachment_r2_key", ""))
                                    keepInRelay = true
                                } else {
                                    ticketObj.put("is_relay_pending", false)
                                }

                                val tId = ticketObj.optString("id", "")
                                if (initMsgObj != null && tId.isNotEmpty()) {
                                    insertMessageIntoDb(context, db, deskKey32, tId, initMsgObj)
                                }
                                upsertTicketIntoDb(db, deskKey32, ticketObj)
                            }

                            "ticket_reply" -> {
                                val tId = payloadData.optString("ticket_id", "").ifEmpty {
                                    relayItem.optString("ticket_id", "")
                                }
                                if (tId.isEmpty()) return NativeSealOutcome.DEFER_TO_FOREGROUND
                                val msgObj = payloadData.optJSONObject("message")
                                if (msgObj != null) {
                                    val attData = decryptedR2B64 ?: msgObj.optString("attachment_data", "").ifEmpty { null }
                                    val attName = msgObj.optString("attachment_name", "").ifEmpty { null }
                                    val attType = msgObj.optString("attachment_type", "").ifEmpty { null }
                                    if (attData != null) {
                                        var attList = msgObj.optJSONArray("attachments")
                                        if (attType == "multi" || attData.trimStart().startsWith("[")) {
                                            attList = try {
                                                JSONArray(attData)
                                            } catch (_: Exception) {
                                                JSONArray().put(JSONObject().apply {
                                                    put("name", attName ?: "attachment.dat")
                                                    put("data", attData)
                                                    put("type", attType ?: "document")
                                                    put("mimeType", "application/octet-stream")
                                                })
                                            }
                                        } else if (attList != null && attList.length() > 0) {
                                            attList.optJSONObject(0)?.apply {
                                                put("data", attData)
                                                if (attName != null) put("name", attName)
                                                if (attType != null) put("type", attType)
                                            }
                                        } else {
                                            attList = JSONArray().put(JSONObject().apply {
                                                put("name", attName ?: if (attType == "image") "photo.jpg" else "document.pdf")
                                                put("data", attData)
                                                put("type", if (attType == "image") "image" else "document")
                                                put("mimeType", if (attType == "image") "image/jpeg" else "application/octet-stream")
                                            })
                                        }
                                        msgObj.put("attachment_data", attData)
                                        if (attName != null) msgObj.put("attachment_name", attName)
                                        if (attType != null) msgObj.put("attachment_type", attType)
                                        msgObj.put("attachments", attList)
                                    }
                                    insertMessageIntoDb(context, db, deskKey32, tId, msgObj)
                                }

                                // Update ticket status & updated_at if ticket exists locally
                                db.rawQuery("SELECT id FROM tickets WHERE id = ? LIMIT 1", arrayOf(tId)).use { c ->
                                    if (c.moveToFirst()) {
                                        val patch = JSONObject().apply {
                                            put("id", tId)
                                            val newSt = payloadData.optString("status", "")
                                            if (newSt.isNotEmpty()) put("status", newSt)
                                            val upd = payloadData.optLong("updated_at", System.currentTimeMillis())
                                            put("updated_at", upd)
                                            if (msgObj?.optBoolean("is_admin", false) == true) {
                                                put("last_admin_reply_at", upd)
                                            }
                                            if (decryptedR2B64 != null || !msgObj?.optString("attachment_data", "").isNullOrEmpty()) {
                                                put("has_attachments", true)
                                            }
                                        }
                                        upsertTicketIntoDb(db, deskKey32, patch)
                                    }
                                }
                            }

                            "ticket_status_update" -> {
                                val tId = payloadData.optString("ticket_id", "").ifEmpty {
                                    relayItem.optString("ticket_id", "")
                                }
                                if (tId.isNotEmpty()) {
                                    db.rawQuery("SELECT id FROM tickets WHERE id = ? LIMIT 1", arrayOf(tId)).use { c ->
                                        if (c.moveToFirst()) {
                                            val patch = JSONObject().apply {
                                                put("id", tId)
                                                val newSt = payloadData.optString("status", "")
                                                if (newSt.isNotEmpty()) put("status", newSt)
                                                val resNote = payloadData.optString("resolution_note", "")
                                                if (resNote.isNotEmpty()) put("resolution_note", resNote)
                                                put("updated_at", System.currentTimeMillis())
                                            }
                                            upsertTicketIntoDb(db, deskKey32, patch)
                                        }
                                    }
                                }
                            }

                            "ticket_delete" -> {
                                val tId = payloadData.optString("ticket_id", "").ifEmpty {
                                    relayItem.optString("ticket_id", "")
                                }
                                if (tId.isNotEmpty()) {
                                    db.execSQL("DELETE FROM tickets WHERE id = ?", arrayOf<Any>(tId))
                                    db.execSQL("DELETE FROM messages WHERE ticket_id = ?", arrayOf<Any>(tId))
                                    db.execSQL("UPDATE attachments SET is_deleted = 1 WHERE ticket_id = ?", arrayOf<Any>(tId))
                                }
                            }

                            "ticket_transfer_request" -> {
                                val tId = payloadData.optString("ticket_id", "").ifEmpty {
                                    relayItem.optString("ticket_id", "")
                                }
                                val tObj = payloadData.optJSONObject("ticket")
                                if (tId.isNotEmpty() && tObj != null) {
                                    tObj.put("transfer_status", "pending")
                                    tObj.put("transfer_sender_blind_id", payloadData.optString("sender_blind_id", ""))
                                    val sAlias = payloadData.optString("sender_alias", "")
                                    if (sAlias.isNotEmpty()) tObj.put("transfer_sender_alias", sAlias)
                                    tObj.put("transfer_target_blind_id", ownBlindNorm)
                                    tObj.put("transfer_note", payloadData.optString("transfer_note", ""))
                                    upsertTicketIntoDb(db, deskKey32, tObj)
                                    val msgsArr = payloadData.optJSONArray("messages")
                                    if (msgsArr != null) {
                                        for (mi in 0 until msgsArr.length()) {
                                            val mItem = msgsArr.optJSONObject(mi) ?: continue
                                            insertMessageIntoDb(context, db, deskKey32, tId, mItem)
                                        }
                                    }
                                } else {
                                    return NativeSealOutcome.DEFER_TO_FOREGROUND
                                }
                            }

                            else -> {
                                val tId = relayItem.optString("ticket_id", "")
                                if (tId.isEmpty()) return NativeSealOutcome.DEFER_TO_FOREGROUND
                                val fallbackMsg = JSONObject().apply {
                                    put("id", relayItem.optString("id", ""))
                                    put("ticket_id", tId)
                                    put("app_id", payloadData.optString("app_id", "whitedesk"))
                                    put("sender_white_id", payloadData.optString("sender_white_id", ""))
                                    put("sender_alias", payloadData.optString("sender_alias", ""))
                                    put("sender_blind_id", senderBlindId)
                                    put("is_admin", payloadData.optBoolean("is_admin", false))
                                    put("sender_role", payloadData.optString("sender_role", ""))
                                    put("message", payloadData.optString("message", ""))
                                    if (!payloadData.isNull("attachment_data")) put("attachment_data", payloadData.optString("attachment_data", ""))
                                    if (!payloadData.isNull("attachment_name")) put("attachment_name", payloadData.optString("attachment_name", ""))
                                    if (!payloadData.isNull("attachment_type")) put("attachment_type", payloadData.optString("attachment_type", ""))
                                    payloadData.optJSONArray("attachments")?.let { put("attachments", it) }
                                    put("created_at", relayItem.optLong("created_at", System.currentTimeMillis()))
                                }
                                insertMessageIntoDb(context, db, deskKey32, tId, fallbackMsg)
                            }
                        }
                        db.setTransactionSuccessful()
                    } finally {
                        db.endTransaction()
                    }
                } finally {
                    db.close()
                }
            }

            return if (keepInRelay) NativeSealOutcome.SEALED_KEEP_IN_RELAY else NativeSealOutcome.SEALED_AND_ACK
        }
    }

    override fun getName(): String = "VaultPackModule"

    @ReactMethod
    fun sealDeskKey(deskKeyHex: String, isPrivilegedMonitor: Boolean, promise: Promise) {
        try {
            val clean = deskKeyHex.trim()
            if (clean.length != 64) {
                promise.resolve(false)
                return
            }
            val keyBytes = ByteArray(32)
            for (i in 0 until 32) {
                val hi = Character.digit(clean[i * 2], 16)
                val lo = Character.digit(clean[i * 2 + 1], 16)
                keyBytes[i] = ((hi shl 4) + lo).toByte()
            }
            savePrivilegedMonitorFlag(reactContext, isPrivilegedMonitor)
            val ok = sealDeskKeyBytes(reactContext, keyBytes)
            promise.resolve(ok)
        } catch (e: Exception) {
            promise.reject("SEAL_KEY_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun appendToPack(cipherBase64: String, promise: Promise) {
        try {
            val cipherBytes = Base64.decode(cipherBase64, Base64.DEFAULT)
            val res = appendCipherBytesToPack(reactContext, cipherBytes)
            val map = Arguments.createMap().apply {
                putString("packId", res.packId)
                putDouble("byteOffset", res.byteOffset.toDouble())
                putInt("byteLength", res.byteLength)
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("PACK_APPEND_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun readPackSlice(packId: String, byteOffset: Double, byteLength: Int, promise: Promise) {
        try {
            val slice = readCipherSliceFromPack(reactContext, packId, byteOffset.toLong(), byteLength)
            val b64 = Base64.encodeToString(slice, Base64.NO_WRAP)
            promise.resolve(b64)
        } catch (e: Exception) {
            promise.reject("PACK_READ_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun appendSegmentsToPack(cipherBase64: String, maxSegmentBytes: Double, promise: Promise) {
        try {
            val cipherBytes = Base64.decode(cipherBase64, Base64.DEFAULT)
            val limit = if (maxSegmentBytes > 0) maxSegmentBytes.toLong() else PACK_MAX_BYTES
            val segments = appendCipherSegmentsToPack(reactContext, cipherBytes, limit)
            val arr = Arguments.createArray()
            for (seg in segments) {
                val map = Arguments.createMap().apply {
                    putInt("segmentIndex", seg.segmentIndex)
                    putString("packId", seg.packId)
                    putDouble("byteOffset", seg.byteOffset.toDouble())
                    putInt("byteLength", seg.byteLength)
                }
                arr.pushMap(map)
            }
            promise.resolve(arr)
        } catch (e: Exception) {
            promise.reject("PACK_SEG_APPEND_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun readPackSegments(segmentsJson: String, promise: Promise) {
        try {
            val arr = JSONArray(segmentsJson)
            val out = ByteArrayOutputStream()
            for (i in 0 until arr.length()) {
                val seg = arr.optJSONObject(i) ?: continue
                val packId = seg.optString("packId", "")
                val byteOffset = seg.optLong("byteOffset", -1L)
                val byteLength = seg.optInt("byteLength", 0)
                if (packId.isEmpty() || byteOffset < 0L || byteLength <= 0) continue
                val chunk = readCipherSliceFromPack(reactContext, packId, byteOffset, byteLength)
                out.write(chunk)
            }
            promise.resolve(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
        } catch (e: Exception) {
            promise.reject("PACK_SEG_READ_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun generateThumb240(inputBase64OrPath: String, promise: Promise) {
        try {
            val rawBytes: ByteArray = if (inputBase64OrPath.startsWith("file://") || inputBase64OrPath.startsWith("/")) {
                val f = File(inputBase64OrPath.removePrefix("file://"))
                if (!f.exists()) {
                    promise.resolve(null)
                    return
                }
                f.readBytes()
            } else {
                val cleanB64 = inputBase64OrPath.replace(Regex("^data:[^;]+;base64,"), "").trim()
                Base64.decode(cleanB64, Base64.DEFAULT)
            }
            val thumbBytes = generateThumb240Bytes(rawBytes)
            if (thumbBytes == null || thumbBytes.isEmpty()) {
                promise.resolve(null)
                return
            }
            promise.resolve(Base64.encodeToString(thumbBytes, Base64.NO_WRAP))
        } catch (e: Exception) {
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun getPackFileSize(packId: String, promise: Promise) {
        try {
            val safeName = File(packId).name
            val packFile = File(getDeskVaultDir(reactContext), safeName)
            promise.resolve(if (packFile.exists()) packFile.length().toDouble() else 0.0)
        } catch (e: Exception) {
            promise.resolve(0.0)
        }
    }

    @ReactMethod
    fun compactPack(packId: String, liveBlocksJson: String, promise: Promise) {
        try {
            val safeName = File(packId).name
            synchronized(PACK_LOCK) {
                val deskDir = getDeskVaultDir(reactContext)
                val srcFile = File(deskDir, safeName)
                if (!srcFile.exists()) {
                    promise.resolve("[]")
                    return
                }
                val blocks = JSONArray(liveBlocksJson)
                if (blocks.length() == 0) {
                    srcFile.delete()
                    promise.resolve("[]")
                    return
                }

                val tmpFile = File(deskDir, "$safeName.compact.tmp")
                if (tmpFile.exists()) tmpFile.delete()

                val remapped = JSONArray()
                RandomAccessFile(srcFile, "r").use { srcRaf ->
                    RandomAccessFile(tmpFile, "rw").use { dstRaf ->
                        var writeCursor = 0L
                        val buf = ByteArray(65_536)
                        for (i in 0 until blocks.length()) {
                            val blk = blocks.optJSONObject(i) ?: continue
                            val id = blk.optString("id", "")
                            val kind = blk.optString("kind", "attachment")
                            val oldOffset = blk.optLong("byteOffset", -1L)
                            val byteLen = blk.optInt("byteLength", 0)
                            if (id.isEmpty() || oldOffset < 0L || byteLen <= 0) continue
                            if (oldOffset + byteLen > srcRaf.length()) continue

                            srcRaf.seek(oldOffset)
                            dstRaf.seek(writeCursor)
                            var remaining = byteLen
                            while (remaining > 0) {
                                val toRead = minOf(remaining, buf.size)
                                val readCount = srcRaf.read(buf, 0, toRead)
                                if (readCount <= 0) break
                                dstRaf.write(buf, 0, readCount)
                                remaining -= readCount
                            }
                            remapped.put(JSONObject().apply {
                                put("id", id)
                                put("kind", kind)
                                put("newOffset", writeCursor)
                                put("byteLength", byteLen)
                            })
                            writeCursor += byteLen
                        }
                        try {
                            dstRaf.fd.sync()
                        } catch (_: Exception) {
                        }
                    }
                }

                if (!tmpFile.renameTo(srcFile)) {
                    tmpFile.copyTo(srcFile, overwrite = true)
                    tmpFile.delete()
                }
                promise.resolve(remapped.toString())
            }
        } catch (e: Exception) {
            promise.reject("PACK_COMPACT_ERR", e.message, e)
        }
    }
}
